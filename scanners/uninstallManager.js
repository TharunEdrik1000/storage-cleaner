"use strict";
const path=require("node:path").win32;
const {cleanPath,decodeXmlEntities}=require("../appScanner");
const {isSystemComponent}=require("./scanOrchestrator");
const DAY=86400000;
const GUID=/^\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}$/i;
const PROTECTED=/(?:\b(?:driver|firmware|bios|redistributable|runtime|framework|antivirus|anti-virus|antimalware|endpoint protection|parental controls?|family safety|family link|screen time|child safety|child protection|web filter|security agent|windows security|defender|bitlocker|firewall|vpn|credential|anti.?cheat|vanguard|battleye|security update|system update)\b|storage cleaner|^windows\b|^microsoft edge(?:\s|$)|\b(?:kaspersky|norton|mcafee|avast|avg antivirus|bitdefender|eset|malwarebytes|sophos|crowdstrike|sentinelone|qustodio|bark|net nanny|kaspersky safe kids|covenant eyes|circle parental|google family link)\b)/i;
const LAUNCHERS=/^(?:steam|epic games launcher|riot client|ubisoft connect|ea app|ea desktop|origin|battle\.net|blizzard battle\.net|gog galaxy|xbox|playnite|heroic games launcher)(?:\s+\d.*)?$/i;
function norm(p){
    p=cleanPath(p);
    if(!/^[a-z]:[\\/]/i.test(p)||p.includes("\0"))return "";
    return path.normalize(p).replace(/\\+$/,"").toLowerCase();
}
function inside(child,root){return !!child&&!!root&&(child===root||child.startsWith(root+"\\"));}
function specificRoot(p){
    const n=norm(p);
    return n&&n.split("\\").length>=3&&!/^[a-z]:\\(?:windows|programdata|users(?:\\[^\\]+(?:\\appdata(?:\\(?:local|locallow|roaming))?)?)?|program files(?: \(x86\))?)(?:\\)?$/i.test(n)?n:"";
}
function protectedReason(item,usage={},activeIds=[]){
    if(item.protected||item.isSteamDep||isSystemComponent(item)||PROTECTED.test(item.name||"")||PROTECTED.test(item.packageName||"")||/^Microsoft\.(?:StartExperiencesApp|WidgetsPlatformRuntime|Windows\w*|SecHealthUI|AAD\.|AccountsControl|LockApp|StorePurchaseApp|WindowsStore|GamingServices|XboxIdentityProvider|DesktopAppInstaller|Family|UI\.|VCLibs|NET\.)/i.test(item.packageName||"")||(item.records||[]).some(r=>r.noRemove||PROTECTED.test(r.name||"")))
        return "Windows, shared, security or essential component";
    if(LAUNCHERS.test(item.name||"")||item.isLauncherStub||item.isAddOnContent)return "Shared launcher or game add-on";
    if((usage.protectedAppIds||[]).includes(item.id))return "You chose to keep this app";
    if(activeIds.includes(item.id))return "Currently observed running";
    return "";
}
function activityLabel(item,usage={},now=Date.now()){
    const last=Date.parse(usage.history?.[item.id]?.lastSeen);
    const days=Math.floor((now-last)/DAY);
    if(!Number.isFinite(last)||days<0)return {key:"unknown",text:"Usage unknown"};
    if(days>=30)return {key:"older",text:"Last observed "+days+" days ago"};
    return {key:"recent",text:days===0?"Observed today":"Observed "+days+" days ago"};
}
function isRunning(item,runningPaths){
    const roots=[item.location,...(item.records||[]).map(r=>r.location)].map(specificRoot).filter(Boolean);
    const exes=new Set((item.executablePaths||[]).map(norm).filter(Boolean));
    return runningPaths.some(p=>{const n=norm(p);return exes.has(n)||roots.some(root=>inside(n,root));});
}
function matchingRegistration(item,raw){
    if((item.records||[]).length!==1||item.records[0].duplicateRegistration)return null;
    const record=item.records[0];
    if(!record.registryKey)return null;
    const matches=raw.filter(r=>typeof r.PSPath==="string"&&r.PSPath.toLowerCase()===record.registryKey.toLowerCase());
    if(matches.length!==1)return null;
    const r=matches[0];
    if(Number(r.NoRemove)===1||decodeXmlEntities(r.DisplayName)!==record.name||
        decodeXmlEntities(r.Publisher||"Unknown")!==record.publisher||
        (r.DisplayVersion||"Unknown")!==record.version||norm(r.InstallLocation)!==norm(record.location))return null;
    return r;
}
function defaultPlan(item){
    const source=item.source;
    if(source==="epic")return {kind:"settings",instructions:"Find "+item.name+" in Installed apps. If it is not listed, use Epic Games Launcher > Library > game menu > Uninstall."};
    if(source==="steam")return {kind:"settings",instructions:"Find "+item.name+" in Installed apps, or Steam Library > right-click the game > Manage > Uninstall."};
    if(source==="riot")return {kind:"settings",instructions:"Close the Riot Client, then find "+item.name+" in Installed apps. Shared Riot components are not removed."};
    return {kind:"settings",instructions:"Find "+item.name+" in Windows Installed apps and use its Uninstall option."};
}
function buildPlan(item,raw,others=[]){
    const fallback=defaultPlan(item);
    const reg=matchingRegistration(item,raw);
    if(!reg)return fallback;
    const cmd=String(reg.UninstallString||"").trim();
    if(item.source==="steam"){
        const id=String(item.steamAppId||"");
        // Only a numeric ID matching an actual Steam uninstall registration.
        const m=cmd.match(/^(?:"[^"]+\\steam\.exe"|[a-z]:\\[^"]+\\steam\.exe)\s+steam:\/\/uninstall\/(\d{1,10})$/i);
        if(/^\d{1,10}$/.test(id)&&m&&m[1]===id&&String(reg.PSChildName).toLowerCase()==="steam app "+id)
            return {kind:"steam",appId:id,instructions:"Follow Steam's uninstall confirmation."};
        return fallback;
    }
    // Launcher-managed and Store packages are never sent through another app's uninstaller.
    if(item.source!=="registry"||(item.sources||[]).some(s=>s!=="registry"))return fallback;
    const product=String(reg.PSChildName||"");
    const msi=cmd.match(/^(?:msiexec(?:\.exe)?|"[a-z]:\\Windows\\System32\\msiexec\.exe")\s+\/[ix]\s*(\{[0-9a-f-]+\})$/i);
    if(item.pathStatus==="verified"&&specificRoot(item.location)&&Number(reg.WindowsInstaller)===1&&GUID.test(product)&&msi&&msi[1].toLowerCase()===product.toLowerCase())
        return {kind:"msi",productCode:product,instructions:"Follow the Windows Installer prompts."};
    // Only a simple registered, app-local uninstaller; any arguments or ambiguous commands use Settings.
    const exe=cmd.match(/^"([a-z]:\\[^"]+\.exe)"$/i)?.[1]||(/^[a-z]:\\[^"\s]+\.exe$/i.test(cmd)?cmd:"");
    const root=specificRoot(item.location);
    const target=norm(exe);
    if(item.pathStatus==="verified"&&root&&!/^[a-z]:\\(?:windows|programdata)(?:\\|$)/i.test(root)&&target&&target!==root&&inside(target,root)&&
        /^(?:uninstall(?:er)?|unins\d{3})\.exe$/i.test(path.basename(target))&&
        !others.some(a=>a.id!==item.id&&specificRoot(a.location)&&
            (inside(target,specificRoot(a.location))||inside(specificRoot(a.location),root))))
        return {kind:"exe",file:exe,root,instructions:"Follow the application's uninstaller prompts."};
    return fallback;
}
function identityMatches(a,b){
    if(!a||!b||a.source!==b.source||a.id!==b.id||a.name!==b.name)return false;
    return norm(a.location)===norm(b.location);
}
function exactRecordKeys(item){return (item.records||[]).map(r=>r.registryKey).filter(Boolean).map(k=>k.toLowerCase());}
module.exports={norm,specificRoot,protectedReason,activityLabel,isRunning,matchingRegistration,buildPlan,defaultPlan,identityMatches,exactRecordKeys};
