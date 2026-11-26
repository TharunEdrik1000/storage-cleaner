/** Local installation evidence, separate from opt-in process activity history. */
"use strict";
const fs=require("node:fs").promises;
const path=require("node:path");
const DAY=86400000;
const MAX_RECORDS=1000;
const OWNER_BLOCK=/security|antivirus|anti-virus|antimalware|defender|firewall|parental|family.?safety|family.?link|net.?nanny|qustodio|bark|vpn|vanguard|anti.?cheat|driver|runtime|framework|storage.?cleaner|windows|microsoft|nvidia|amd|intel|steam(?:works)?|epic.?games.?launcher|riot.?client/i;
const ownerKey=s=>String(s||"").toLowerCase().replace(/\s+v?\d+(?:\.\d+)+\s*$/i,"").replace(/[^a-z0-9]/g,"");
const keyPath=p=>typeof p==="string"&&p?path.win32.normalize(p).replace(/\\+$/,"").toLowerCase():"";
const samePath=(a,b)=>!!keyPath(a)&&keyPath(a)===keyPath(b);
function safeLocalCacheShape(target,localRoot){
    if(!target||!localRoot||!path.isAbsolute(target)||!path.isAbsolute(localRoot))return "";
    const relative=path.relative(localRoot,target);
    if(path.isAbsolute(relative))return "";
    const parts=relative.split(path.sep);
    if(parts.length<2||parts.length>3||parts.some(p=>!p||p===".."||p.startsWith(".")||OWNER_BLOCK.test(p)))return "";
    const name=parts.at(-1).toLowerCase();
    if(name==="deriveddatacache"&&(parts.length===2||parts[1].toLowerCase()==="saved"))return "ddc";
    if(name==="gpucache"&&parts.length===2)return "gpu";
    return "";
}
function cacheFileAllowed(kind,relative){
    const name=path.basename(relative);
    if(kind==="ddc")return /^[-a-z0-9_]+\.(?:udd|ddc)$/i.test(name);
    if(kind==="gpu")return /^(?:index|data_[0-9]+|f_[a-f0-9]{6}|the-real-index)$/i.test(name);
    return false;
}
function eligibleRecord(record,now=Date.now()){
    return record&&typeof record.id==="string"&&typeof record.name==="string"&&
        !OWNER_BLOCK.test(record.name)&&!OWNER_BLOCK.test(record.id.replace(/^steam:/,""))&&
        ["registry","steam","epic","riot","msstore"].includes(record.source)&&
        Number.isFinite(record.confirmedRemovedAt)&&now-record.confirmedRemovedAt>=0&&
        now-record.confirmedRemovedAt<=365*DAY&&record.location&&Array.isArray(record.caches);
}
function ownerStillPresent(record,apps){
    return apps.some(a=>a.id===record.id||ownerKey(a.name)===ownerKey(record.name)||
        (record.location&&samePath(a.location,record.location)));
}
function findEvidence(history,target,owner,explicitId,now=Date.now()){
    const records=Object.values(history||{});
    const matches=records.filter(r=>explicitId?r.id.toLowerCase()===explicitId.toLowerCase():
        r.caches.some(c=>samePath(c.path,target))||ownerKey(r.name)===ownerKey(owner));
    if(matches.length!==1)return null;
    const r=matches[0];
    return {...r,verifiedCache:eligibleRecord(r,now)&&r.caches.some(c=>samePath(c.path,target))};
}
function sanitizeHistory(raw){
    const clean=Object.create(null);
    if(!raw||typeof raw!=="object"||Array.isArray(raw))return clean;
    for(const r of Object.values(raw).slice(0,MAX_RECORDS)){
        if(!r||typeof r.id!=="string"||r.id.length>500||typeof r.name!=="string"||r.name.length>500)continue;
        const string=v=>typeof v==="string"&&v.length<=2048?v:"";
        clean[r.id]={id:r.id,name:r.name,source:string(r.source),location:string(r.location),
            lastSeenInstalled:Number.isFinite(r.lastSeenInstalled)?r.lastSeenInstalled:0,
            confirmedRemovedAt:Number.isFinite(r.confirmedRemovedAt)?r.confirmedRemovedAt:null,
            executablePaths:Array.isArray(r.executablePaths)?r.executablePaths.slice(0,30).map(string).filter(Boolean):[],
            caches:Array.isArray(r.caches)?r.caches.slice(0,30).filter(c=>c&&string(c.path)).map(c=>({path:c.path})):[]};
    }
    return clean;
}
function observeInstallations(history,apps,leftovers,{now=Date.now(),canRecord=()=>true}={}){
    const next=sanitizeHistory(history);
    for(const app of apps){
        if(!app.id||!app.name||app.pathStatus!=="verified"||!app.location)continue;
        // Detecting a reinstall invalidates old removal evidence even if it has no new cache.
        if(next[app.id])next[app.id].confirmedRemovedAt=null;
        if(!canRecord(app))continue;
        const caches=leftovers.filter(c=>c.ownerIds?.length===1&&c.ownerIds[0]===app.id&&c.sizeKind==="verified"&&c.cacheFormat&&
            ownerKey(c.possibleOwner)===ownerKey(app.name))
            .map(c=>({path:c.path}));
        next[app.id]={id:app.id,name:app.name,source:app.source,location:app.location,
            executablePaths:app.executablePaths||[],lastSeenInstalled:now,confirmedRemovedAt:null,caches:caches.slice(0,30)};
    }
    const records=Object.values(next).sort((a,b)=>Math.max(b.lastSeenInstalled,b.confirmedRemovedAt||0)-Math.max(a.lastSeenInstalled,a.confirmedRemovedAt||0));
    return sanitizeHistory(Object.fromEntries(records.slice(0,MAX_RECORDS).map(r=>[r.id,r])));
}
function recordVerifiedRemoval(history,item,now=Date.now()){
    const prior=history[item.id];
    if(!prior||!samePath(prior.location,item.location)||prior.name!==item.name||prior.source!==item.source)return false;
    prior.confirmedRemovedAt=now;
    return true;
}
async function loadHistory(dir){
    try{return sanitizeHistory(JSON.parse(await fs.readFile(path.join(dir,"leftoverHistory.json"),"utf8")));}
    catch{return Object.create(null);}
}
async function saveHistory(dir,history){
    await fs.mkdir(dir,{recursive:true});
    const dest=path.join(dir,"leftoverHistory.json"),temp=dest+".tmp";
    await fs.writeFile(temp,JSON.stringify(sanitizeHistory(history),null,2),"utf8");
    await fs.rename(temp,dest);
}
module.exports={ownerStillPresent,ownerKey,samePath,safeLocalCacheShape,cacheFileAllowed,eligibleRecord,findEvidence,sanitizeHistory,observeInstallations,recordVerifiedRemoval,loadHistory,saveHistory};
