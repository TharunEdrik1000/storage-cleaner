/**
 * main.js
 * Electron main process.
 * Exposes IPC handlers:
 *   - get-storage : returns filesystem size info via systeminformation
 *   - measure-folder : measures deep directory byte size on demand
 *   - scan-pc : runs full scan orchestration and returns categorised results
 *   - get-activity-data : returns current tracking history, active IDs, and settings
 *   - set-tracking-enabled : validated toggle for local activity tracking
 *   - toggle-protect-app : validated toggle to protect/unprotect an application
 *   - clear-activity-history : validated action to reset activity history
 */

"use strict";

const { app, BrowserWindow, ipcMain, shell, dialog } = require("electron");
const path = require("path");
const EventEmitter = require("events");
const si = require("systeminformation");
const { getFolderSize } = require("./scanner");
const { runFullScan } = require("./scanners/scanOrchestrator");
const { scanCrashDumps } = require("./scanners/leftoverScanner");
const { createCleanupSession, resolveSelection, recycleSelected, retireCleanupAttempts } = require("./scanners/safeCleanup");
const { pathToFileURL } = require("node:url");
const nodeFs = require("node:fs");
const fs = nodeFs.promises;
// The installer has a display name, but retain the original development app's local history folder.
if(process.platform==="win32"&&typeof app.setPath==="function"){
    const dataPath=path.join(app.getPath("appData"),"storage-cleaner");
    try{nodeFs.mkdirSync(dataPath,{recursive:true});app.setPath("userData",dataPath);}
    catch(err){console.warn("Could not keep the original storage-cleaner settings directory:",err.message);}
}
const {spawn,execFile}=require("node:child_process");
const {promisify}=require("node:util");
const {scanInstalledApps,readUninstallRegistrations}=require("./appScanner");
const {detectSteamGames,detectEpicGames,detectRiotGames,detectMicrosoftStoreGames}=require("./scanners/gameScanner");
const uninstall=require("./scanners/uninstallManager");
const leftoverEvidence=require("./scanners/leftoverHistory");
const manualCache=require("./scanners/manualCache");
const deep=require("./scanners/deepStorage");
const cleanupHistory=require("./scanners/cleanupHistory");
let journal=null;
function historySnapshot(){
    return journal?journal.snapshot():{...cleanupHistory.emptyHistory(),warning:"Cleanup history is unavailable."};
}
function publishHistory(){
    try{
        if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send("cleanup-history-updated",historySnapshot());
    }catch{} // A closed renderer cannot make a completed cleanup fail.
}
async function recordCleanupEvent(kind,moved){
    if(!journal)return;
    try{
        const entry=cleanupHistory.makeEvent(kind,moved);
        if(!entry)return;
        await journal.record(entry);
    }catch(err){console.warn("Cleanup history not saved:",err.message);}
    publishHistory();
}
let leftoverHistory=Object.create(null);
const execFileAsync=promisify(execFile);
let uninstallTargets=new Map(),pendingUninstalls=new Map(),uninstallExpiry=0;

const {
    getRunningPaths,
    updateActivity,
    loadUsageHistory,
    saveUsageHistory
} = require("./scanners/activityTracker");

let mainWindow = null;
let usageData = {
    history: {},
    protectedAppIds: [],
    trackingEnabled: false
};

let lastTrackingSnapshot = null;
let trackingTimer = null;
let isTrackingPollInProgress = false;
let knownAppsList = [];
let trackingGeneration = 0;
let quitting = false;
let allowedMeasurePaths = new Set();
let cleanupSession = null;
let cleanupInProgress = false;
let deepSession=null,deepController=null,lastScanCategories=null;
function getPersonalRoots(){
    const roots=[];
    for(const [key,label] of [["downloads","Downloads"],["documents","Documents"],["desktop","Desktop"]]){
        try{
            const folder=app.getPath(key);
            if(path.resolve(folder)!==path.parse(path.resolve(folder)).root&&path.resolve(folder).toLowerCase()!==path.resolve(app.getPath("home")).toLowerCase()&&
                !/(?:^|[\\/])AppData(?:[\\/]|$)/i.test(folder))
                roots.push({label,path:folder});
        }catch{}
    }
    return roots;
}
function deepBlockedPaths(){
    return [...blockedCleanupPaths(),...(lastScanCategories?.duplicateGroups||[]).flatMap(g=>g.copies.map(c=>c.path)),
        ...(cleanupSession?[...cleanupSession.entries.values()].filter(e=>e.kind==="duplicate").flatMap(e=>e.duplicatePeers.map(p=>p.path)):[])];
}
function markDeepStale(){
    if(deepSession&&!deepSession.stale){
        deepSession.stale=true;
        if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send("deep-storage-stale");
    }
}
function deepPersonalRoots(){
    // Don't authorize removal before app inventory has been checked.
    return cleanupSession&&Date.now()<=cleanupSession.expires&&lastScanCategories?getPersonalRoots().map(r=>r.path):[];
}
function blockedCleanupPaths() {
    return [__dirname, app.getPath("userData"), ...(app.isPackaged&&process.execPath?[path.dirname(process.execPath)]:[]), ...knownAppsList.flatMap(a =>
        [a.location, ...(a.executablePaths || []), ...(a.records || []).map(r=>r.location)]
    )].filter(p=>typeof p==="string"&&p);
}
function localCacheRoot(){return process.env.LOCALAPPDATA||path.join(app.getPath("home"),"AppData","Local");}
function crashRoot() {
    return path.join(process.env.LOCALAPPDATA || path.join(app.getPath("home"),"AppData","Local"),"CrashDumps");
}
function assertLocalSender(event) {
    if(!mainWindow || mainWindow.isDestroyed() || event.sender!==mainWindow.webContents ||
        event.senderFrame?.url!==pathToFileURL(path.join(__dirname,"index.html")).href ||
        event.senderFrame?.routingId!==event.sender.mainFrame.routingId ||
        event.senderFrame?.processId!==event.sender.mainFrame.processId)
        throw new Error("Unauthorized cleanup request");
}

function createWindow() {
    const win = new BrowserWindow({
        width: 1200,
        height: 800,
        backgroundColor: "#0c111b",
        title: "Storage Cleaner",
        icon: path.join(__dirname,"assets","app.ico"),
        minWidth: 840,
        minHeight: 600,
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, "preload.js"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true
        }
    });

    win.loadFile("index.html");
    mainWindow = win;

    win.on("closed", () => {
        mainWindow = null;
    });
}

// ── Activity Tracker Polling ─────────────────────────────────────────────────

async function pollActivity() {
    if (isTrackingPollInProgress || quitting || !usageData.trackingEnabled) return;
    const generation = trackingGeneration;
    isTrackingPollInProgress = true;

    try {
        const runningPaths = await getRunningPaths();
        if (quitting || !usageData.trackingEnabled || generation !== trackingGeneration) return;
        const { history, snapshot } = updateActivity(
            knownAppsList,
            runningPaths,
            usageData.history,
            lastTrackingSnapshot,
            Date.now()
        );

        usageData.history = history;
        lastTrackingSnapshot = snapshot;

        await saveUsageHistory(app.getPath("userData"), usageData);

        if (generation === trackingGeneration && !quitting && mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send("activity-updated", {
                history: usageData.history,
                activeIds: snapshot.activeIds,
                protectedAppIds: usageData.protectedAppIds,
                trackingEnabled: usageData.trackingEnabled
            });
        }
    } catch (err) {
        console.error("[ActivityTracker] Process poll failed:", err.message);
        // Reset continuous observation whenever a process scan fails
        lastTrackingSnapshot = null;
        if (mainWindow && !mainWindow.isDestroyed() && !quitting) {
            mainWindow.webContents.send("activity-updated", {
                history: usageData.history, activeIds: [], protectedAppIds: usageData.protectedAppIds,
                trackingEnabled: usageData.trackingEnabled, trackingError: err.message
            });
        }
    } finally {
        isTrackingPollInProgress = false;
        if (usageData.trackingEnabled && !quitting) {
            trackingTimer = setTimeout(pollActivity, 60000);
        }
    }
}

function startTracking() {
    if (trackingTimer) {
        clearTimeout(trackingTimer);
        trackingTimer = null;
    }
    pollActivity();
}

function stopTracking() {
    trackingGeneration++;
    if (trackingTimer) {
        clearTimeout(trackingTimer);
        trackingTimer = null;
    }
    // Reset continuous observation snapshot whenever tracking pauses
    lastTrackingSnapshot = null;
}

// ── IPC Handlers ─────────────────────────────────────────────────────────────

// Returns raw filesystem size data for all mounted drives.
ipcMain.handle("get-storage", async () => {
    return await si.fsSize();
});

// Provides optional deeper folder-size scanning on demand.
ipcMain.handle("measure-folder", async (_event, folderPath) => {
    if (!folderPath || typeof folderPath !== "string") return 0;
    const cleanPath = folderPath.trim().replace(/^["']+|["']+$/g, "").trim();
    if (!cleanPath || !allowedMeasurePaths.has(path.win32.normalize(cleanPath).toLowerCase())) {
        throw new Error("Folder is not in the latest scan results");
    }
    try {
        return await getFolderSize(cleanPath);
    } catch {
        return 0;
    }
});

// Guard flag for scan-pc
let scanInProgress = false;

ipcMain.handle("scan-pc", async (event) => {
    if (scanInProgress || cleanupInProgress || deepController) {
        return { busy: true };
    }

    scanInProgress = true;
    markDeepStale();
    lastScanCategories=null;
    cleanupSession = null;
    uninstallTargets.clear();pendingUninstalls.clear();uninstallExpiry=0;

    try {
        const emitter = new EventEmitter();

        emitter.on("phase-start", (payload) => {
            event.sender.send("scan-progress", { event: "phase-start", payload });
        });

        emitter.on("phase-done", (payload) => {
            event.sender.send("scan-progress", { event: "phase-done", payload });
        });

        const personalRoots = getPersonalRoots();
        const result = await runFullScan(emitter, { usageData, activeIds: lastTrackingSnapshot?.activeIds || [], personalRoots, leftoverHistory, blockedPaths:[__dirname,app.getPath("userData"),...(app.isPackaged&&process.execPath?[path.dirname(process.execPath)]:[])] });

        // Update knownAppsList for activity matching
        knownAppsList = [
            ...(result.categories.games || []),
            ...(result.categories.apps || []),
            ...(result.categories.systemComponents || [])
        ];

        allowedMeasurePaths = new Set(knownAppsList.filter(a => a.location && a.pathStatus === "verified")
            .map(a => path.win32.normalize(a.location.trim().replace(/^["']+|["']+$/g, "")).toLowerCase()));
        lastScanCategories=result.errors.some(e=>["Registry Apps","Epic Games","Steam Games","Riot Games","Microsoft Store"].includes(e.phase))?null:result.categories;
        cleanupSession = await createCleanupSession(result,{personalRoots,crashRoot:crashRoot(),localCacheRoot:localCacheRoot(),blockedPaths:blockedCleanupPaths()});
        leftoverHistory=leftoverEvidence.observeInstallations(leftoverHistory,knownAppsList,result.categories.leftovers||[],{
            canRecord:item=>!uninstall.protectedReason(item)
        });
        try{await leftoverEvidence.saveHistory(app.getPath("userData"),leftoverHistory);}
        catch(err){result.errors.push({phase:"Leftover history",message:"Installation evidence could not be saved."});}
        uninstallTargets=new Map();
        pendingUninstalls=new Map();
        const candidates=[...(result.categories.apps||[]),...(result.categories.games||[])];
        const idCounts=new Map();
        for(const item of candidates)idCounts.set(item.id,(idCounts.get(item.id)||0)+1);
        for(const item of candidates){
            const reason=uninstall.protectedReason(item);
            item.uninstallBlocked=reason||(!item.id||idCounts.get(item.id)!==1?"Ambiguous app identity":"");
            if(!item.uninstallBlocked)uninstallTargets.set(item.id,item);
        }
        uninstallExpiry=Date.now()+30*60*1000;

        if (usageData.trackingEnabled) startTracking();
        return result;
    } finally {
        scanInProgress = false;
    }
});

// ── Optional deep storage analysis ──────────────────────────────────────────
function driveRoot(mount){
    return typeof mount==="string"&&/^[a-z]:[\\/]?$/i.test(mount)?mount[0].toUpperCase()+":\\":null;
}
ipcMain.handle("deep-storage-scan",async(event,request)=>{
    assertLocalSender(event);
    if(process.platform!=="win32")throw new Error("Deep analysis is supported on Windows only");
    if(scanInProgress||cleanupInProgress||deepController)throw new Error("Please wait for the current operation");
    if(!request||!["drive","folder"].includes(request.kind))throw new Error("Invalid analysis scope");
    const controller=new AbortController();
    deepController=controller;
    try{
        let root,volume=null;
        if(request.kind==="folder"){
            const chosen=await dialog.showOpenDialog(mainWindow,{title:"Choose a folder to analyze",properties:["openDirectory"]});
            if(chosen.canceled||!chosen.filePaths[0])return {cancelled:true};
            root=chosen.filePaths[0];
            if(!/^[a-z]:[\\/]/i.test(root))throw new Error("Choose a local Windows drive or folder");
            if(driveRoot(root))root=driveRoot(root);
        }else{
            root=driveRoot(request.mount);
            if(!root)throw new Error("Invalid drive");
            const volumes=await si.fsSize();
            volume=volumes.find(v=>driveRoot(v.mount)===root);
            if(!volume)throw new Error("Drive is not available");
        }
        const appRoots=[];
        for(const [key,category] of [["games","Games & game data"],["apps","Applications"],["systemComponents","System components"]]){
            for(const item of lastScanCategories?.[key]||[])if(item.location&&item.pathStatus==="verified"&&path.isAbsolute(item.location))
                appRoots.push({path:item.location,category,name:item.name});
        }
        deepSession=await deep.scanStorageTree(root,{signal:controller.signal,personalRoots:deepPersonalRoots(),blockedPaths:deepBlockedPaths(),
            appRoots,onProgress:data=>event.sender.send("deep-storage-progress",data)});
        deepSession.volume=volume?{size:volume.size,used:volume.used}:null;
        return {view:deep.getStorageView(deepSession,deepSession.rootId),volume:deepSession.volume,
            deletionEnabled:deepPersonalRoots().length>0};
    }finally{deepController=null;}
});
ipcMain.handle("deep-storage-cancel",event=>{
    assertLocalSender(event);
    deepController?.abort();
    return {ok:true};
});
ipcMain.handle("deep-storage-view",(event,id,filters)=>{
    assertLocalSender(event);
    return deep.getStorageView(deepSession,id,filters);
});
ipcMain.handle("deep-storage-delete",async(event,id)=>{
    assertLocalSender(event);
    if(process.platform!=="win32")throw new Error("Windows only");
    if(scanInProgress||cleanupInProgress||deepController)throw new Error("Please wait for the current operation");
    cleanupInProgress=true;
    try{
        const file=await deep.verifyDeepFile(deepSession,id,{personalRoots:deepPersonalRoots(),blockedPaths:deepBlockedPaths()});
        const {response}=await dialog.showMessageBox(mainWindow,{
            type:"warning",title:"Confirm personal file cleanup",message:"Move this large file to the Recycle Bin?",
            detail:file.path+"\n\nSize: "+(file.size/1024**2).toFixed(2)+" MiB. Review this personally; a large file is not necessarily unused. Space is reclaimed only when the Recycle Bin is emptied.",
            buttons:["Cancel","Move to Recycle Bin"],defaultId:0,cancelId:0,noLink:true
        });
        if(response!==1)return {cancelled:true};
        await deep.verifyDeepFile(deepSession,id,{personalRoots:deepPersonalRoots(),blockedPaths:deepBlockedPaths()});
        await shell.trashItem(file.path);
        await recordCleanupEvent("deep",[{size:file.size}]);
        deep.removeDeepFile(deepSession,id);
        const invalidated=[];
        if(cleanupSession)for(const [oldId,entry] of cleanupSession.entries){
            if(deep.overlap(file.path,entry.path)){
                cleanupSession.entries.delete(oldId);
                invalidated.push({id:oldId,name:entry.name,message:"Related file was moved through Deep Storage Analysis."});
            }
        }
        return {moved:[{id,name:file.name,size:file.size,path:file.path}],failed:[],invalidated};
    }finally{cleanupInProgress=false;}
});

// Only opaque IDs from the latest completed scan are accepted. The renderer cannot supply paths.
ipcMain.handle("recycle-selected", async (event, ids) => {
    assertLocalSender(event);
    if (process.platform !== "win32") throw new Error("Recycle Bin cleanup is supported on Windows only");
    if (scanInProgress || cleanupInProgress || deepController) throw new Error("Please wait for the current operation");
    const entries=resolveSelection(cleanupSession,ids);
    cleanupInProgress=true;
    try {
        const personal=entries.filter(x=>x.kind==="personal").length;
        const bytes=entries.reduce((sum,x)=>sum+x.size,0);
        const names=entries.slice(0,6).map(e=>e.kind==="duplicate"?e.path:e.name).join("\n");
        const {response}=await dialog.showMessageBox(mainWindow,{
            type:"warning",title:"Confirm cleanup",message:"Move "+entries.length+" selected item(s) to the Recycle Bin?",
            detail:(personal?personal+" personal file/folder selection(s). Check these are no longer needed.\n\n":"")+
                (entries.some(e=>e.kind==="duplicate")?"Only selected duplicate paths will be moved. At least one matching copy must pass a fresh content check. Identical copies can still be needed in different locations.\n\n":"")+
                (entries.some(e=>e.kind==="manual-cache")?"Pip download cache only. Installed packages stay installed. Future package installs may need to download files again. Close Python/package installation tools before continuing.\n\n":"")+
                names+(entries.length>6?"\n…and "+(entries.length-6)+" more":"")+
                "\n\nApproximate size: "+(bytes/1024**2).toFixed(2)+" MiB. Space will not be freed until the Recycle Bin is emptied.",
            buttons:["Cancel","Move to Recycle Bin"],defaultId:0,cancelId:0,noLink:true
        });
        if(response!==1) return {cancelled:true,moved:[],failed:[]};
        if(Date.now()>cleanupSession.expires) throw new Error("Scan expired during confirmation. Scan again.");
        // Refresh diagnostic ownership/usage after the user confirms. No tracking when disabled.
        let eligible=new Set();
        if(entries.some(e=>e.kind==="diagnostic")){
            try{
                let activeIds=lastTrackingSnapshot?.activeIds||[];
                if(usageData.trackingEnabled) {
                    const running=await getRunningPaths();
                    activeIds=updateActivity(knownAppsList,running).snapshot.activeIds;
                }
                const dumps=await scanCrashDumps(crashRoot(),{knownApps:knownAppsList,activeIds,usageData});
                eligible=new Set(dumps.filter(d=>d.category==="Cleanup Candidate"&&d.sizeKind==="verified").map(d=>path.win32.normalize(d.path).toLowerCase()));
            }catch{}
        }
        let approvedCaches=new Set();
        if(entries.some(e=>e.kind==="removed-cache")){
            // Refresh installation metadata only. No full file/drive scan or history recording.
            try{
                const scans=await Promise.all([scanInstalledApps(),detectSteamGames(),detectEpicGames(),detectRiotGames(),detectMicrosoftStoreGames()]);
                if(scans.some(s=>!Array.isArray(s)))throw new Error("Incomplete inventory");
                const installed=scans.flat();
                const running=await getRunningPaths();
                for(const entry of entries.filter(e=>e.kind==="removed-cache")){
                    const record=leftoverHistory[entry.historyOwnerId];
                    if(!leftoverEvidence.eligibleRecord(record)||!record.caches.some(c=>leftoverEvidence.samePath(c.path,entry.path))||
                        leftoverEvidence.ownerStillPresent(record,installed)||
                        uninstall.protectedReason(record,usageData,lastTrackingSnapshot?.activeIds||[])||
                        Date.parse(usageData.history?.[record.id]?.lastSeen)>Date.now()-30*86400000||
                        uninstall.isRunning(record,running)||
                        uninstall.isRunning({location:path.dirname(entry.path),executablePaths:[]},running))continue;
                    const drive=await fs.stat(path.win32.parse(record.location).root).catch(()=>null);
                    if(!drive?.isDirectory())continue;
                    const gone=await fs.lstat(record.location).then(()=>false,err=>err.code==="ENOENT");
                    if(!gone)continue;
                    approvedCaches.add(entry.id);
                }
            }catch{} // No cache becomes eligible if verification fails.
        }
        let manualCacheIdle=false;
        if(entries.some(e=>e.kind==="manual-cache")){
            try{manualCacheIdle=!manualCache.pipBusy(await getRunningPaths());}catch{}
        }
        const output=await recycleSelected(entries,{
            trashItem:p=>shell.trashItem(p),
            blockedPaths:blockedCleanupPaths,
            canMove:async e=>{
                if(e.kind==="personal"||e.kind==="duplicate")return true;
                if(e.kind==="manual-cache"){
                    if(!manualCacheIdle)throw new Error("Python/package tools may be running or could not be checked. Close those tools and scan again.");
                    return e.manualFormat==="pip"&&manualCache.manualCacheShape(e.path,localCacheRoot())==="pip"&&
                        !(usageData.protectedAppIds||[]).some(id=>(e.ownerIds||[]).includes(id));
                }
                return e.kind==="removed-cache"?approvedCaches.has(e.id)&&!usageData.protectedAppIds?.includes(e.historyOwnerId):
                    eligible.has(path.win32.normalize(e.path).toLowerCase());
            }
        });
        if(output.moved.length){markDeepStale();await recordCleanupEvent("recycle",output.moved);}
        output.invalidated=retireCleanupAttempts(cleanupSession,output); // Keep unselected IDs; original expiry still applies.
        return output;
    }finally{cleanupInProgress=false;}
});

// Uninstall only a selected scanned app. No raw command, URI or path is accepted over IPC.
async function freshApp(item){
    let list;
    switch(item.source){
        case "registry":list=await scanInstalledApps();break;
        case "steam":list=await detectSteamGames();break;
        case "epic":list=await detectEpicGames();break;
        case "riot":list=await detectRiotGames();break;
        case "msstore":list=await detectMicrosoftStoreGames();break;
        default:return null;
    }
    const matches=list.filter(a=>uninstall.identityMatches(a,item));
    if(matches.length>1)throw new Error("More than one matching installation; scan again.");
    return matches[0]||null;
}
function requireUninstallTarget(id,{pending=false}={}){
    if(typeof id!=="string"||id.length>500)throw new Error("Invalid app ID");
    if(!pending&&Date.now()>uninstallExpiry)throw new Error("Scan PC again before uninstalling.");
    const item=uninstallTargets.get(id);
    if(!item)throw new Error("App not available for uninstallation");
    if(pending&&!pendingUninstalls.has(id))throw new Error("No uninstall request for this app.");
    return item;
}
async function verifiedLocalUninstaller(plan){
    try{
        const st=await fs.lstat(plan.file);
        if(!st.isFile()||st.isSymbolicLink()||
            uninstall.norm(await fs.realpath(plan.file))!==uninstall.norm(plan.file))return false;
        const {stdout}=await execFileAsync("powershell.exe",["-NoProfile","-NonInteractive","-Command",
            "$ErrorActionPreference='Stop'; (Get-AuthenticodeSignature -LiteralPath $env:SC_UNINSTALL_EXE).Status.ToString()"],
            {env:{...process.env,SC_UNINSTALL_EXE:plan.file},timeout:15000,windowsHide:true});
        return stdout.trim()==="Valid";
    }catch{return false;}
}
async function launchNativeUninstaller(plan){
    if(plan.kind==="msi"){
        // Fixed system executable and fixed arguments, not the raw registry command.
        const root=process.env.SystemRoot||"C:\\Windows";
        const exe=path.win32.join(root,"System32","msiexec.exe");
        await new Promise((resolve,reject)=>{
            const child=spawn(exe,["/x",plan.productCode,"/qf","/norestart"],{shell:false,detached:true,stdio:"ignore"});
            child.once("error",reject);child.once("spawn",()=>{child.unref();resolve();});
        });
    }else if(plan.kind==="exe"){
        const error=await shell.openPath(plan.file);
        if(error)throw new Error(error);
    }else if(plan.kind==="steam"){
        await shell.openExternal("steam://uninstall/"+plan.appId);
    }else{
        await shell.openExternal("ms-settings:appsfeatures");
    }
}
ipcMain.handle("request-uninstall",async(event,id)=>{
    assertLocalSender(event);
    if(process.platform!=="win32")throw new Error("Uninstallation is supported on Windows only.");
    if(scanInProgress||cleanupInProgress||deepController)throw new Error("Please wait for the current operation.");
    const item=requireUninstallTarget(id);
    const reason=uninstall.protectedReason(item,usageData,lastTrackingSnapshot?.activeIds||[]);
    if(reason)throw new Error(reason);
    cleanupInProgress=true;
    try{
        const {response}=await dialog.showMessageBox(mainWindow,{
            type:"warning",title:"Uninstall "+item.name,message:"Open the uninstaller for "+item.name+"?",
            detail:"This can permanently remove the app and its local data or game saves. Back up anything needed. Close the app and any previous installer first. A one-time local running-process check is performed even if activity history is off; it is not recorded. You must finish the official uninstaller yourself.",
            buttons:["Cancel","Continue"],defaultId:0,cancelId:0,noLink:true
        });
        if(response!==1)return {cancelled:true};
        requireUninstallTarget(id);
        const fresh=await freshApp(item);
        if(!fresh)throw new Error("App identity could not be confirmed. Scan PC again.");
        const freshReason=uninstall.protectedReason(fresh,usageData,lastTrackingSnapshot?.activeIds||[]);
        if(freshReason)throw new Error(freshReason);
        const raw=await readUninstallRegistrations();
        let plan=uninstall.buildPlan({...item,pathStatus:fresh.pathStatus},raw,knownAppsList);
        if(plan.kind==="exe"&&!await verifiedLocalUninstaller(plan))plan=uninstall.defaultPlan(item);
        if(uninstall.protectedReason(item,usageData,lastTrackingSnapshot?.activeIds||[]))throw new Error("App is now marked to keep.");
        const running=await getRunningPaths();
        if(uninstall.isRunning(item,running)||uninstall.isRunning(fresh,running))throw new Error("App or game is running. Close it before uninstalling.");
        requireUninstallTarget(id);
        await launchNativeUninstaller(plan);
        markDeepStale();
        pendingUninstalls.set(id,{item,kind:plan.kind});
        return {launched:true,method:plan.kind,instructions:plan.instructions};
    }finally{cleanupInProgress=false;}
});
ipcMain.handle("check-uninstall",async(event,id)=>{
    assertLocalSender(event);
    if(process.platform!=="win32")throw new Error("Windows only.");
    if(scanInProgress||cleanupInProgress||deepController)throw new Error("Please wait for the current operation.");
    const item=requireUninstallTarget(id,{pending:true});
    cleanupInProgress=true;
    try{
        const live=await freshApp(item);
        if(live)return {status:"present",message:"Still installed. If you cancelled, no further action is needed."};
        const keys=uninstall.exactRecordKeys(item);
        const records=await readUninstallRegistrations();
        if(records.some(r=>keys.includes(String(r.PSPath||"").toLowerCase())))
            return {status:"present",message:"Still registered in Windows. If you cancelled, no further action is needed."};
        // A missing scanner result by itself is not proof: require the previously verified folder to be gone.
        if(item.pathStatus!=="verified"||!uninstall.specificRoot(item.location))
            return {status:"unknown",message:"Registration is no longer detected, but removal could not be verified. Scan PC when ready."};
        try{
            const drive=await fs.stat(path.win32.parse(item.location).root);
            if(!drive.isDirectory())return {status:"unknown",message:"Installation drive is not available."};
        }catch{return {status:"unknown",message:"Installation drive is not available."};}
        try{
            await fs.lstat(item.location);
            return {status:"unknown",message:"The installation location still exists; there may be leftover files. No storage savings are assumed."};
        }catch(err){
            if(err.code!=="ENOENT")return {status:"unknown",message:"Installation location could not be checked."};
        }
        if(leftoverEvidence.recordVerifiedRemoval(leftoverHistory,item)){
            try{await leftoverEvidence.saveHistory(app.getPath("userData"),leftoverHistory);}
            catch(err){console.warn("Unable to save verified removal evidence");}
        }
        pendingUninstalls.delete(id);uninstallTargets.delete(id);
        markDeepStale();
        await recordCleanupEvent("uninstall");
        // Keep old paths blocked for the remaining file-cleanup snapshot.
        return {status:"removed",message:"Installation is no longer detected at its previous verified location."};
    }finally{cleanupInProgress=false;}
});
ipcMain.handle("dismiss-uninstall",async(event,id)=>{
    assertLocalSender(event);
    if(scanInProgress||cleanupInProgress||deepController)throw new Error("Please wait for the current operation.");
    requireUninstallTarget(id,{pending:true});
    pendingUninstalls.delete(id);
    return {dismissed:true};
});

// The cleanup log records only main-process outcomes; no renderer-supplied events or paths.
ipcMain.handle("get-cleanup-history",event=>{
    assertLocalSender(event);
    return historySnapshot();
});
ipcMain.handle("clear-cleanup-history",async event=>{
    assertLocalSender(event);
    if(!journal)throw new Error("Cleanup history unavailable.");
    if(scanInProgress||cleanupInProgress||deepController)throw new Error("Please wait for the current operation.");
    cleanupInProgress=true;
    try{
        const {response}=await dialog.showMessageBox(mainWindow,{
            type:"question",title:"Clear cleanup history?",message:"Clear the cleanup log and its totals?",
            detail:"This only removes the local cleanup log. It will not change the Recycle Bin, your files, activity tracking or protected-app settings.",
            buttons:["Cancel","Clear history"],defaultId:0,cancelId:0,noLink:true
        });
        if(response!==1)return {cancelled:true};
        const out=await journal.clear();
        publishHistory();
        return {cancelled:false,history:out};
    }finally{cleanupInProgress=false;}
});

// Returns current tracking state, history and protected app IDs
ipcMain.handle("get-activity-data", async () => {
    return {
        history: usageData.history || {},
        activeIds: lastTrackingSnapshot ? lastTrackingSnapshot.activeIds : [],
        protectedAppIds: usageData.protectedAppIds || [],
        trackingEnabled: Boolean(usageData.trackingEnabled)
    };
});

// Validated toggle for activity tracking
ipcMain.handle("set-tracking-enabled", async (_event, enabled) => {
    if (typeof enabled !== "boolean") {
        throw new Error("Invalid tracking parameter: expected boolean");
    }

    usageData.trackingEnabled = enabled;

    if (enabled) {
        startTracking();
    } else {
        stopTracking();
    }

    await saveUsageHistory(app.getPath("userData"), usageData);

    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("activity-updated", {
            history: usageData.history,
            activeIds: lastTrackingSnapshot ? lastTrackingSnapshot.activeIds : [],
            protectedAppIds: usageData.protectedAppIds,
            trackingEnabled: usageData.trackingEnabled
        });
    }

    return { success: true, trackingEnabled: usageData.trackingEnabled };
});

// Validated toggle to protect or unprotect an app
ipcMain.handle("toggle-protect-app", async (_event, appId) => {
    if (typeof appId !== "string" || !appId.trim() || appId.length > 500) {
        throw new Error("Invalid appId parameter: expected non-empty string under 500 characters");
    }

    const cleanId = appId.trim();
    if (!knownAppsList.some(item => item.id === cleanId)) throw new Error("Unknown application ID");
    const set = new Set(usageData.protectedAppIds || []);

    if (set.has(cleanId)) {
        set.delete(cleanId);
    } else {
        set.add(cleanId);
    }

    usageData.protectedAppIds = [...set];
    await saveUsageHistory(app.getPath("userData"), usageData);

    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("activity-updated", {
            history: usageData.history,
            activeIds: lastTrackingSnapshot ? lastTrackingSnapshot.activeIds : [],
            protectedAppIds: usageData.protectedAppIds,
            trackingEnabled: usageData.trackingEnabled
        });
    }

    return { success: true, protectedAppIds: usageData.protectedAppIds };
});

// Validated action to clear activity history
ipcMain.handle("clear-activity-history", async () => {
    trackingGeneration++;
    usageData.history = {};
    lastTrackingSnapshot = null;

    await saveUsageHistory(app.getPath("userData"), usageData);

    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("activity-updated", {
            history: usageData.history,
            activeIds: [],
            protectedAppIds: usageData.protectedAppIds,
            trackingEnabled: usageData.trackingEnabled
        });
    }

    return { success: true };
});

// ── App Lifecycle ─────────────────────────────────────────────────────────────

app.whenReady().then(async () => {
    try{journal=await cleanupHistory.openCleanupHistory(app.getPath("userData"));}
    catch(err){console.warn("Unable to initialize cleanup history:",err.message);}
    leftoverHistory=await leftoverEvidence.loadHistory(app.getPath("userData"));
    try {
        usageData = await loadUsageHistory(app.getPath("userData"));
        if (usageData.trackingEnabled) {
            startTracking();
        }
    } catch (err) {
        console.warn("[Main] Failed to initialize activity history:", err.message);
    }

    createWindow();
});

// Reset continuous observation snapshot when app closes
app.on("before-quit", () => {
    quitting = true;
    stopTracking();
});

app.on("window-all-closed", () => {
    app.quit();
});
