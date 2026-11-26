/** Phase 5: read-only, conservative leftover and diagnostic discovery. */
"use strict";
const fs = require("fs").promises;
const path = require("path");
const os = require("os");
const evidence = require("./leftoverHistory");
const manual = require("./manualCache");
const {walkBatched}=require("./boundedWalk");

const DAY = 86400000;
const MAX_ITEMS = 300;
const CACHE_NAMES = new Set(["cache", "caches", "gpucache", "code cache", "dawncache",
    "shadercache", "deriveddatacache", "crashpad", "crashreports", "logs", "webcache"]);
const DEPENDENCIES = new Set(["228980", "1826330", "1391110", "1070560"]);
const SENSITIVE = /^(?:sav(?:e|ed)?(?:[ _-]?games?)?s?|settings?|config(?:uration)?s?|preferences?|profiles?|mods?|addons?|plugins?|workshop|userdata|user data|documents|screenshots|recordings)$/i;
const SENSITIVE_FILE = /\.(?:sav|save|savdat|gamedata|autosave|ini|cfg|conf|yaml|yml|profile|docx?|xlsx?|pdf|png|jpe?g|mp4|zip)$/i;
const GPU = /(?:^|[\\/])(?:nvidia|amd|intel|d3dscache|dxcache|glcache)(?:[\\/]|$)/i;
const SYSTEM = /(?:^|[\\/])(?:windowsapps|system32|microsoft\.net|windows|package cache|packages)(?:[\\/]|$)/i;
function norm(value) {
    if (typeof value !== "string" || !value.trim()) return "";
    const clean = value.trim().replace(/^["']+|["']+$/g, "");
    return path.win32.isAbsolute(clean)
        ? path.win32.normalize(clean).replace(/\\+$/, "").toLowerCase() : "";
}
function pathsOverlap(a,b) {
    a = norm(a); b = norm(b);
    return !!a && !!b && (a === b || a.startsWith(b + "\\") || b.startsWith(a + "\\"));
}
function isReparsePointOrSymlink(stat) { return !!stat?.isSymbolicLink(); }
function report(context, message) { context.reportIssue?.(message); }
async function safeStat(target) {
    const st = await fs.lstat(target);
    if (isReparsePointOrSymlink(st)) return null;
    // Reject paths redirected by a symlink/junction in any ancestor.
    const real = await fs.realpath(target);
    const comparable=p=>process.platform==="win32"?path.resolve(p).toLowerCase():path.resolve(p);
    if (comparable(real) !== comparable(target)) return null;
    return st;
}
async function list(target, context = {}, optional = true) {
    try {
        const st = await safeStat(target);
        if (!st || !st.isDirectory()) {
            report(context, "Skipped redirected or non-directory path: " + target);
            return [];
        }
        return await fs.readdir(target, { withFileTypes: true });
    } catch (err) {
        if (!optional || err.code !== "ENOENT")
            report(context, "Could not read " + target + ": " + (err.code || err.message));
        return [];
    }
}
async function measureSafePath(target, maxDepth = 8, budget = null, cacheFormat = "", manualFormat = "") {
    const result = {size:0, mtimeMs:0, accessible:true, complete:true, isReparse:false,
        cacheFormatValid:true, manualFormatValid:true, hasSaveGames:false, hasConfigs:false, hasMods:false, hasPersonalData:false};
    const traversal=await walkBatched(target,async (p,depth)=>{
        try {
            const st = await safeStat(p);
            if (!st) { result.isReparse = true; result.complete = false; return; }
            result.mtimeMs = Math.max(result.mtimeMs, st.mtimeMs || 0);
            const name = path.basename(p);
            if(manualFormat&&!manual.manualCachePathAllowed(manualFormat,path.relative(target,p),st.isDirectory()))result.manualFormatValid=false;
            if (SENSITIVE.test(name) || SENSITIVE_FILE.test(name)) result.hasPersonalData = true;
            if (st.isFile()) {
                if(cacheFormat&&!evidence.cacheFileAllowed(cacheFormat,path.relative(target,p)))result.cacheFormatValid=false;
                result.size += st.size; return;
            }
            if (!st.isDirectory()) { result.complete = false; return; }
            return (await fs.readdir(p,{withFileTypes:true})).map(child=>path.join(p,child.name));
        } catch {
            result.complete = false;
            if (depth === 0) result.accessible = false;
        }
    },{maxEntries:12000,maxDepth,budget,budgetLimit:80000});
    result.complete=result.complete&&traversal.complete;
    return result;
}
function classifyLeftoverItem(item) {
    const protectedReason = item.isProtectedApp ? "Owner is manually protected"
      : item.isRunning ? "Owner was observed running"
      : item.recentlyUsed ? "Owner was observed within the last 30 days"
      : item.isInstalled ? "Associated with an installed application or game"
      : item.isSharedGPUCache ? "Shared GPU shader cache; ownership cannot be separated safely"
      : item.isSystem ? "System or shared dependency"
      : item.hasSaveGames || item.hasConfigs || item.hasMods || item.hasPersonalData
        ? "May contain saved games, settings, mods or personal files"
      : item.isActiveDownload ? "Potentially active download or staging files" : "";
    if (protectedReason) return {category:"Protected", confidence:"high", reason:protectedReason};
    if (item.complete === false || item.isReparse)
        return {category:"Needs Review", confidence:"low", reason:"Incomplete measurement or redirected path; not a cleanup recommendation"};
    if (item.isEntireAppDataFolder)
        return {category:"Needs Review", confidence:"low", reason:"Whole application folder; may contain important data"};
    if (item.isOldCrashDump && (!item.ownerUncertain || item.isDedicatedOldDump))
        return {category:"Cleanup Candidate", confidence:"medium", reason:"Old diagnostic crash report. Optional to remove if you no longer need it for troubleshooting."};
    if(item.verifiedRemovedCache&&item.cacheFormatValid&&item.ageDays>=30&&item.complete===true)
        return {category:"Cleanup Candidate",confidence:"high",reason:"Cache matched to an app whose removal was verified; unchanged for at least 30 days. Review before moving to Recycle Bin."};
    // Absence, age and generic folder names do not establish uninstallation.
    return {category:"Needs Review", confidence:"low",
        reason:item.fallbackReason || "Ownership or current use is uncertain; no proof of uninstallation"};
}
function ownerKey(s) {
    const clean = String(s || "").toLowerCase().replace(/\s+v?\d+(?:\.\d+)+\s*$/i,"");
    return clean.replace(/[^a-z0-9]/g,"");
}
function ownerSignals(context, owner, explicitId, target) {
    const known = context.knownApps || [];
    const ids = new Set();
    if (explicitId) ids.add(explicitId.toLowerCase());
    const key = ownerKey(owner);
    const aliases = new Map([["fortnitegame","fortnite"],["epicgameslauncher","epicgameslauncher"],["valorantlive","valorant"],["riotclientux","riotclient"],["hydralauncher","hydra"],["eadesktop","eaapp"],["ealaunchhelper","eaapp"],["roblox","robloxplayer"]]);
    const ownerAlias = aliases.get(key) || key;
    const matches = known.filter(a => {
        const id = String(a.id || "").toLowerCase();
        if (explicitId && id === explicitId.toLowerCase()) return true;
        return key && [a.name, a.location && path.win32.basename(a.location),
            ...(a.executablePaths || []).map(p => path.win32.basename(p,".exe"))]
            .some(s => { const k=ownerKey(s); return (aliases.get(k)||k) === ownerAlias || (ownerAlias==="robloxplayer" && k.startsWith("robloxplayerfor")); });
    });
    for (const a of matches) if (a.id) ids.add(a.id.toLowerCase());
    const protectedIds = new Set([...(context.usageData?.protectedAppIds || [])].map(x=>String(x).toLowerCase()));
    const activeIds = new Set((context.activeIds || []).map(x=>String(x).toLowerCase()));
    const recent = new Set(Object.entries(context.usageData?.history || {})
        .filter(([,r]) => { const age = (context.now || Date.now()) - Date.parse(r?.lastSeen); return age >= 0 && age <= 30*DAY; })
        .map(([id])=>id.toLowerCase()));
    return {
        isInstalled: matches.length > 0 || key === "storagecleaner" || known.some(a=>a.location && pathsOverlap(a.location,target)),
        isProtectedApp: [...ids].some(id=>protectedIds.has(id)),
        isRunning: [...ids].some(id=>activeIds.has(id)),
        recentlyUsed: [...ids].some(id=>recent.has(id)),
        ownerUncertain: matches.length !== 1,
        ownerIds: [...new Set(matches.map(a=>a.id).filter(Boolean))]
    };
}
async function finding(target, name, owner, flags, context) {
    if (context.budget && (context.budget.count++ >= MAX_ITEMS || context.budget.files >= 80000)) return null;
    const cacheFormat=flags.cacheKind==="app-cache"?evidence.safeLocalCacheShape(target,context.localAppData||process.env.LOCALAPPDATA):"";
    const historical=flags.cacheKind?evidence.findEvidence(context.leftoverHistory,target,owner,flags.ownerId,context.now||Date.now()):null;
    const manualFormat=flags.cacheKind==="app-cache"?manual.manualCacheShape(target,context.localAppData):"";
    const measure = await measureSafePath(target,8,context.budget,cacheFormat,manualFormat);
    if (!measure.accessible || measure.size <= 0) {
        if (!measure.complete) report(context, "Skipped incomplete or inaccessible item: " + target);
        return null;
    }
    if (!measure.complete) report(context, "Partial size only: " + target);
    const ageDays = Math.floor(((context.now || Date.now())-measure.mtimeMs)/DAY);
    const signals = ownerSignals(context, owner, flags.ownerId, target);
    const verifiedRemovedCache=Boolean(cacheFormat&&historical?.verifiedCache&&context.inventoryComplete===true&&
        !context.usageData?.protectedAppIds?.includes(historical.id)&&
        !(context.activeIds||[]).includes(historical.id)&&
        !evidence.ownerStillPresent(historical,context.knownApps||[])&&
        !(Date.parse(context.usageData?.history?.[historical.id]?.lastSeen)>((context.now||Date.now())-30*DAY)));
    const classification = classifyLeftoverItem({...measure, ...flags, ageDays, verifiedRemovedCache,
        ...(flags.kind === "crash" ? {isOldCrashDump: ageDays >= 7, isDedicatedOldDump: ageDays >= 30 && flags.dedicatedDump === true} : {}),
        ...signals,
        isInstalled: flags.isInstalled || (flags.kind !== "crash" && signals.isInstalled),
        isSharedGPUCache: GPU.test(target), isSystem: flags.isSystem || SYSTEM.test(target)
    });
    const optionalCache=manualFormat&&measure.manualFormatValid&&measure.complete&&ageDays>=7&&classification.category==="Needs Review";
    return {id:"leftover:"+norm(target), name,path:target,size:measure.size,
        sizeKind:measure.complete?"verified":"partial", mtimeMs:measure.mtimeMs,
        modified:new Date(measure.mtimeMs).toLocaleString("en-GB"), possibleOwner:owner || "Unknown",
        ...classification, ageDays, ownerIds:signals.ownerIds,
        ...(flags.cacheKind?{cacheKind:flags.cacheKind,cacheFormat,historyOwnerId:historical?.id,
            evidenceLabel:signals.isInstalled?"Installed owner detected":historical?.confirmedRemovedAt?"Previously verified removal (recheck before cleanup)":historical?"Previously observed installation; current status uncertain":"Owner or installation status not confirmed",
            ...(verifiedRemovedCache&&classification.category==="Cleanup Candidate"?{cleanupKind:"removed-cache"}:{}),
            ...(optionalCache?{manualCacheFormat:manualFormat,reason:"Optional pip download cache. Installed packages are not removed; future installs may download files again.",evidenceLabel:"Recognized pip cache format"}:{})}: {})
    };
}
async function getSteamLibraries(context) {
    const candidates = new Set();
    const drives = "CDEFGHIJKLMNOPQRSTUVWXYZ";
    for (const d of drives) {
        candidates.add(d+":\\SteamLibrary\\steamapps");
        candidates.add(d+":\\Steam\\steamapps");
        candidates.add(d+":\\Program Files (x86)\\Steam\\steamapps");
        candidates.add(d+":\\Program Files\\Steam\\steamapps");
    }
    for (const a of context.knownApps || []) {
        if (a.location && /^steam$/i.test(a.name || "")) candidates.add(path.join(a.location,"steamapps"));
        if (a.source === "steam" && a.location) {
            const parent = path.dirname(a.location);
            if (path.basename(parent).toLowerCase() === "common") candidates.add(path.dirname(parent));
        }
    }
    if (context.steamLibraries) return context.steamLibraries;
    const found = new Map();
    for (const c of candidates) {
        try {
            const st = await safeStat(c);
            if (!st?.isDirectory()) continue;
            found.set(norm(c),c);
            const vdf = path.join(c,"libraryfolders.vdf");
            try {
                if (!(await safeStat(vdf))?.isFile()) continue;
                const raw = await fs.readFile(vdf, "utf8");
                for (const m of raw.matchAll(/"path"\s+"([^"]*)"/gi)) {
                    const lib = path.join(m[1].replace(/\\\\/g,"\\"),"steamapps");
                    if (norm(lib)) candidates.add(lib);
                }
            } catch(e) { if(e.code!=="ENOENT") report(context, "Could not read Steam library metadata: "+vdf); }
        } catch(e) { if(e.code!=="ENOENT") report(context,"Could not inspect Steam library: "+c); }
    }
    return [...found.values()];
}
async function scanSteamLeftovers(libraries, installedAppIds, context={}) {
    const results=[];
    const installed=new Set(installedAppIds);
    // Read filenames directly, even when another scanner couldn't parse a manifest.
    for (const lib of libraries) {
        for (const ent of await list(lib,context,false)) {
            const m=ent.name.match(/^appmanifest_(\d+)\.acf$/i);
            if(m) installed.add(m[1]);
        }
    }
    for (const lib of libraries) for(const sub of ["shadercache","downloading","temp"]) {
        for(const entry of await list(path.join(lib,sub),context)) {
            if(!/^\d+$/.test(entry.name) || entry.isSymbolicLink()) continue;
            const id=entry.name;
            const app=(context.knownApps||[]).find(a=>String(a.steamAppId||"")===id);
            const target=path.join(lib,sub,id);
            const previous=context.leftoverHistory?.["steam:"+id];
            const owner=app?.name||previous?.name||"Steam App ID "+id;
            const item=await finding(target, "Steam "+(sub==="shadercache"?"Shader Cache":"Download Staging")+" — "+owner+" (App ID "+id+")",
                owner, {cacheKind:sub==="shadercache"?"steam-shader":"steam-staging",ownerId:"steam:"+id,isInstalled:installed.has(id),
                    isSystem:DEPENDENCIES.has(id),isActiveDownload:sub!=="shadercache",
                    fallbackReason:"No matching installation manifest found; game may still be installed elsewhere. Review only."},context);
            if(item) results.push(item);
        }
    }
    return results;
}
async function scanCrashDumps(dir,context={}) {
    const results=[];
    for(const e of await list(dir,context)) {
        if(!e.isFile() || !/\.dmp$/i.test(e.name)) continue;
        const owner=e.name.replace(/(?:\.exe)?(?:\.\d+)?\.dmp$/i,"");
        const item=await finding(path.join(dir,e.name),"Crash Dump: "+e.name,owner,
            {kind:"crash",dedicatedDump:true,fallbackReason:"Diagnostic crash dump; owner or current use is uncertain"},context);
        if(item) results.push(item);
    }
    return results;
}
async function scanWindowsErrorReports(local,context={}) {
    const results=[];
    // ReportQueue can be pending upload; leave it alone.
    const dir=path.join(local,"Microsoft","Windows","WER","ReportArchive");
    for(const e of await list(dir,context)) {
        if(!e.isDirectory()) continue;
        const item=await finding(path.join(dir,e.name),"Windows Error Report: "+e.name,"Windows Error Reporting",
            {fallbackReason:"Archived diagnostic data; review only"},context);
        if(item) results.push(item);
    }
    return results;
}
async function scanAppDataLeftovers(context={}) {
    const local=context.localAppData || process.env.LOCALAPPDATA || path.join(os.homedir(),"AppData","Local");
    const roots=context.roots || [local,path.join(os.homedir(),"AppData","LocalLow"),
        process.env.APPDATA || path.join(os.homedir(),"AppData","Roaming"),
        process.env.ProgramData || "C:\\ProgramData"];
    const results=[];
    // Inspect only named cache/log subdirectories, up to two owner directory levels.
    // No broad AppData directory is suggested for removal.
    async function inspect(dir,owner,depth) {
        if(context.budget && context.budget.count>=MAX_ITEMS) return;
        for(const e of await list(dir,context)) {
            if(!e.isDirectory() || e.isSymbolicLink()) continue;
            const target=path.join(dir,e.name);
            if(GPU.test(target) || SYSTEM.test(target)) continue;
            if(e.name.toLowerCase()==="saved"){
                for(const sub of ["DerivedDataCache","ShaderCache","Logs"]){
                    const nested=path.join(target,sub);
                    try{if(!(await safeStat(nested))?.isDirectory())continue;}catch(err){if(err.code!=="ENOENT")report(context,"Could not inspect "+nested);continue;}
                    const item=await finding(nested,owner+" (Saved/"+sub+")",owner,
                        {cacheKind:"app-cache",fallbackReason:"Game-specific cache or log subfolder; no save/config folder suggested"},context);
                    if(item)results.push(item);
                }
                continue;
            }
            if(SENSITIVE.test(e.name)) continue;
            if(CACHE_NAMES.has(e.name.toLowerCase())) {
                const item=await finding(target,owner+" ("+e.name+")",owner,
                    {cacheKind:"app-cache",fallbackReason:"Named cache/log folder; owner or use uncertain"},context);
                if(item) results.push(item);
            } else if(depth>0 && !/^(?:temp|crashdumps|epicgameslauncher|steam)$/i.test(e.name)) {
                await inspect(target,ownerSignals(context,owner,null,dir).isInstalled ? owner : e.name,depth-1);
            }
        }
    }
    for(const root of roots) {
        for(const dir of await list(root,context)) {
            if(!dir.isDirectory() || dir.isSymbolicLink() || SENSITIVE.test(dir.name)) continue;
            const target=path.join(root,dir.name);
            if(GPU.test(target)||SYSTEM.test(target)||/^(?:temp|crashdumps|packages|microsoft)$/i.test(dir.name)) continue;
            await inspect(target,dir.name,1);
        }
    }
    return results;
}
function preventOverlappingPaths(items,existingPaths=new Set()) {
    const claimed=[...existingPaths];
    const results=[];
    for(const item of [...items].sort((a,b)=>(b.size||0)-(a.size||0))) {
        if(!norm(item.path)) continue;
        if(results.some(x=>pathsOverlap(x.path,item.path))) continue;
        // Keep item visible, but exclude overlapping bytes from combined totals.
        const overlap=claimed.some(p=>pathsOverlap(p,item.path));
        results.push({...item, countedSize:overlap?0:item.size,
            ...(overlap?{_doubleCountNote:"Overlaps another scanned path; excluded from category total"}:{})});
    }
    return results;
}
async function scanStaleTemp(context={}) {
    const dir=context.tempDir || os.tmpdir();
    const results=[];
    for(const e of await list(dir,context)) {
        if(!e.isFile() || !/\.(?:tmp|log|dmp)$/i.test(e.name)) continue;
        const target=path.join(dir,e.name);
        try {
            const stat=await safeStat(target);
            if(!stat || (context.now || Date.now())-stat.mtimeMs<7*DAY) continue;
        } catch { continue; }
        const item=await finding(target,"Old temporary file: "+e.name,"Unknown",
            {fallbackReason:"Temporary or diagnostic file older than 7 days; may still be needed"},context);
        if(item) results.push(item);
    }
    return results;
}
async function scanEpicStaging(context={}) {
    const results=[];
    for(const game of context.epicGames || []) {
        if(!game.location) continue;
        for(const sub of ["bps","pending"]) {
            const target=path.join(game.location,".egstore",sub);
            try { if(!(await safeStat(target))?.isDirectory()) continue; }
            catch(e) { if(e.code!=="ENOENT") report(context,"Could not inspect Epic staging: "+target); continue; }
            const item=await finding(target,"Epic staging: "+game.name+" ("+sub+")",game.name,
                {ownerId:game.id,isActiveDownload:true,isInstalled:true},context);
            if(item) results.push(item);
        }
    }
    return results;
}
async function scanLeftovers(context={}) {
    const issues=new Set();
    const local=context.localAppData || process.env.LOCALAPPDATA || path.join(os.homedir(),"AppData","Local");
    const ctx={...context, localAppData:local, budget:{count:0,files:0}, reportIssue:m=>issues.add(m)};
    const installed=new Set((context.steamGames||[]).map(g=>String(g.steamAppId || (g.id||"").replace(/^steam:/,""))).filter(Boolean));
    const all=[];
    for(const scan of [
        async()=>scanSteamLeftovers(await getSteamLibraries(ctx),installed,ctx),
        ()=>scanCrashDumps(path.join(local,"CrashDumps"),ctx),
        ()=>scanWindowsErrorReports(local,ctx),
        ()=>scanAppDataLeftovers(ctx),
        ()=>scanEpicStaging(ctx),
        ()=>scanStaleTemp(ctx)
    ]) {
        try { all.push(...await scan()); } catch(e) { issues.add(e.message); }
    }
    if(ctx.budget.count>=MAX_ITEMS || ctx.budget.files>=80000) issues.add("Leftover scan reached its candidate limit; remaining locations were not fully scanned.");
    for(const message of [...issues].slice(0,12)) context.reportIssue?.(message);
    if(issues.size>12) context.reportIssue?.((issues.size-12)+" additional partial-scan warnings.");
    const existing=new Set([...(context.existingCaches||[]).map(c=>c.path),
        ...(context.knownApps||[]).filter(a=>a.size>0).map(a=>a.location)].filter(Boolean));
    return preventOverlappingPaths(all,existing);
}
module.exports={scanLeftovers,classifyLeftoverItem,isReparsePointOrSymlink,measureSafePath,
    preventOverlappingPaths,scanSteamLeftovers,scanCrashDumps,scanWindowsErrorReports,
    scanAppDataLeftovers,pathsOverlap};
