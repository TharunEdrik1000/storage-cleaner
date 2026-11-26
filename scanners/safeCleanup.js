/** Recycle-bin-only cleanup for explicitly selected, freshly scanned items. */
"use strict";
const fs=require("node:fs").promises;
const path=require("node:path");
const crypto=require("node:crypto");
const evidence=require("./leftoverHistory");
const manual=require("./manualCache");
const {verifyDuplicate}=require("./duplicateScanner");
const {MIN_PERSONAL_BYTES,MIN_PERSONAL_AGE_DAYS,isPersonalExcludedName}=require("./personalFileRules");
const DAY=86400000;
const normalize=p=>process.platform==="win32"?path.resolve(p).toLowerCase():path.resolve(p);
function isInside(child,root){
    const relative=path.relative(root,child);
    return !!relative && !path.isAbsolute(relative) && relative!==".." && !relative.startsWith(".."+path.sep);
}
function overlap(a,b){return normalize(a)===normalize(b)||isInside(normalize(a),normalize(b))||isInside(normalize(b),normalize(a));}
function dangerousRoot(p){
    const resolved=path.resolve(p);
    if(resolved===path.parse(resolved).root) return true;
    if(process.platform==="win32"){
        if(!/^[a-z]:\\/i.test(resolved)) return true;
        if(/^[a-z]:\\(?:windows|program files(?: \(x86\))?|programdata|\$recycle\.bin|system volume information)(?:\\|$)/i.test(resolved)) return true;
    }
    return false;
}
const excluded=new Set(["node_modules",".git",".svn",".hg",".vs","$recycle.bin","system volume information"]);
async function snapshot(target,{root,maxEntries=40000,minAgeDays=0,now=Date.now(),cacheFormat="",personal=false,manualFormat=""}={}){
    if(typeof target!=="string"||!path.isAbsolute(target)||!root||!isInside(normalize(target),normalize(root))||dangerousRoot(root))
        throw new Error("Path is outside an allowed cleanup folder");
    const rootStat=await fs.lstat(root);
    if(!rootStat.isDirectory()||rootStat.isSymbolicLink()||normalize(await fs.realpath(root))!==normalize(root))
        throw new Error("Cleanup root changed or is redirected");
    // Reject links in any path component and all redirected descendants.
    const components=path.relative(root,target).split(path.sep);
    let cursor=root;
    for(const part of components){
        cursor=path.join(cursor,part);
        const st=await fs.lstat(cursor);
        if(st.isSymbolicLink()||normalize(await fs.realpath(cursor))!==normalize(cursor))
            throw new Error("Linked or redirected location");
        if(part.startsWith(".")||excluded.has(part.toLowerCase())||(personal&&isPersonalExcludedName(part))) throw new Error("Excluded item");
    }
    let count=0,files=0,size=0,newest=0,kind=null;
    const hash=crypto.createHash("sha256");
    async function walk(p,relative,depth){
        if(++count>maxEntries||depth>16) throw new Error("Item is too large to recheck safely");
        const s=await fs.lstat(p);
        if(s.isSymbolicLink()||normalize(await fs.realpath(p))!==normalize(p)) throw new Error("Linked or redirected item");
        if(!s.isFile()&&!s.isDirectory()) throw new Error("Unsupported file type");
        if(manualFormat&&!manual.manualCachePathAllowed(manualFormat,relative,s.isDirectory()))throw new Error("Unrecognized tool cache contents");
        if(depth===0)kind=s.isDirectory()?"Folder":"File";
        if(!Number.isFinite(s.mtimeMs)||s.mtimeMs<=0||s.mtimeMs>now-minAgeDays*DAY)
            throw new Error("Item contains recently changed files");
        newest=Math.max(newest,s.mtimeMs);
        hash.update(JSON.stringify([relative,s.isDirectory()?"dir":"file",s.size,s.mtimeMs,s.ctimeMs,s.birthtimeMs,s.dev,s.ino])+"\n");
        if(s.isFile()){
            if(cacheFormat&&!evidence.cacheFileAllowed(cacheFormat,relative))throw new Error("Unrecognized cache file; not safe to remove");
            size+=s.size;files++;return;
        }
        const entries=await fs.readdir(p,{withFileTypes:true});
        entries.sort((a,b)=>a.name.localeCompare(b.name));
        for(const e of entries){
            if(e.name.startsWith(".")||excluded.has(e.name.toLowerCase())||(personal&&isPersonalExcludedName(e.name))) throw new Error("Folder contains excluded items");
            await walk(path.join(p,e.name),path.join(relative,e.name),depth+1);
        }
    }
    await walk(target,"",0);
    if(personal&&size<MIN_PERSONAL_BYTES)throw new Error("Personal item is too small to recommend");
    return {fingerprint:hash.digest("hex"),size,files,newest,count,kind};
}
async function getCanonicalRoot(p){
    try{
        if(!p||!path.isAbsolute(p)||dangerousRoot(p))return null;
        const st=await fs.lstat(p);
        if(st.isSymbolicLink()||!st.isDirectory())return null;
        const real=await fs.realpath(p);
        return dangerousRoot(real)?null:real;
    }catch{return null;}
}
function isBlocked(target,blockedPaths){
    return (blockedPaths||[]).some(p=>typeof p==="string"&&path.isAbsolute(p)&&overlap(target,p));
}
async function createCleanupSession(result,{personalRoots=[],crashRoot,localCacheRoot,blockedPaths=[],now=Date.now()}={}){
    const entries=new Map();
    const roots=(await Promise.all(personalRoots.map(r=>getCanonicalRoot(r.path)))).filter(Boolean);
    const diagRoot=await getCanonicalRoot(crashRoot);
    const cacheRoot=await getCanonicalRoot(localCacheRoot);
    // Individual duplicate removal is authorized only after both copies are checked.
    // Keep duplicate paths out of the independent old-personal allowlist.
    const duplicatePaths=(result.categories?.duplicateGroups||[]).flatMap(g=>(g.copies||[]).map(c=>c.path));
    let remaining=40000;
    for(const [kind,items] of [["diagnostic",(result.cleanupSummary?.canClean||[]).filter(i=>i.cleanupKind!=="removed-cache")],
        ["removed-cache",(result.cleanupSummary?.canClean||[]).filter(i=>i.cleanupKind==="removed-cache")],
        ["manual-cache",(result.categories?.leftovers||[]).filter(i=>i.manualCacheFormat)],
        ["personal",(result.categories?.oldPersonalFiles||[]).filter(i=>!duplicatePaths.some(p=>overlap(p,i.path)))]]){
        for(const item of items){
            delete item.cleanupId;
            try{
                if(remaining<=0||item.sizeKind!=="verified"||!(item.size>0)||typeof item.path!=="string")continue;
                const root=kind==="diagnostic"?diagRoot:(kind==="removed-cache"||kind==="manual-cache")?cacheRoot:roots.find(r=>isInside(normalize(item.path),normalize(r)));
                if(!root||!isInside(normalize(item.path),normalize(root))||isBlocked(item.path,blockedPaths))continue;
                if(kind==="diagnostic"&&(item.category!=="Cleanup Candidate"||!/\.dmp$/i.test(path.basename(item.path))||normalize(path.dirname(item.path))!==normalize(root))) continue;
                if(kind==="personal"&&(item.decision!=="personal-review"||item.size<MIN_PERSONAL_BYTES))continue;
                const cacheFormat=kind==="removed-cache"?evidence.safeLocalCacheShape(item.path,root):"";
                if(kind==="removed-cache"&&(!cacheFormat||cacheFormat!==item.cacheFormat||!item.historyOwnerId||item.category!=="Cleanup Candidate"))continue;
                const manualFormat=kind==="manual-cache"?manual.manualCacheShape(item.path,root):"";
                if(kind==="manual-cache"&&(!manualFormat||manualFormat!==item.manualCacheFormat||item.category!=="Needs Review"||item.countedSize===0||item._doubleCountNote))continue;
                const minAgeDays=kind==="personal"?MIN_PERSONAL_AGE_DAYS:kind==="removed-cache"?30:7;
                const measured=await snapshot(item.path,{root,minAgeDays,now,maxEntries:remaining,cacheFormat,manualFormat,personal:kind==="personal"});
                remaining-=measured.count;
                if(measured.size!==item.size||measured.newest!==item.mtimeMs||
                    (kind==="personal"&&(measured.files!==item.fileCount||measured.kind!==item.kind))||
                    (kind==="diagnostic"&&(measured.files!==1||measured.kind!=="File")))continue;
                const id=crypto.randomUUID();
                entries.set(id,{...measured, itemKind:measured.kind,id,kind,path:item.path,name:item.name,root,minAgeDays,cacheFormat,manualFormat,ownerIds:Array.isArray(item.ownerIds)?[...item.ownerIds]:[],historyOwnerId:item.historyOwnerId});
                item.cleanupId=id;
            }catch{
                // No removal control is exposed for items that cannot be safely rechecked.
            }
        }
    }
    for(const group of result.categories?.duplicateGroups||[]){
        const authorized=[];
        for(const copy of group.copies||[]){
            delete copy.cleanupId;
            try{
                if(remaining<=0||copy.size<MIN_PERSONAL_BYTES||copy.size!==group.size||copy.kind!==group.kind||
                    typeof group.contentHash!=="string"||!/^[a-f0-9]{64}$/.test(group.contentHash))continue;
                const root=roots.find(r=>isInside(normalize(copy.path),normalize(r)));
                if(!root||isBlocked(copy.path,blockedPaths))continue;
                const measured=await snapshot(copy.path,{root,personal:true,now,maxEntries:remaining});
                remaining-=measured.count;
                if(measured.size!==copy.size||measured.files!==copy.fileCount||measured.kind!==copy.kind)continue;
                const id=crypto.randomUUID();
                authorized.push({copy,entry:{...measured,itemKind:measured.kind,id,kind:"duplicate",path:copy.path,name:copy.name,
                    root,minAgeDays:0,duplicateGroup:group.id,contentHash:group.contentHash}});
            }catch{}
        }
        // Distinct, independent paths only. Never offer deletion of a lone usable copy.
        if(authorized.length<2||authorized.some((a,i)=>authorized.some((b,j)=>i!==j&&overlap(a.entry.path,b.entry.path))))continue;
        const peers=authorized.map(({entry:e})=>({path:e.path,root:e.root,kind:e.itemKind,size:e.size,fileCount:e.files,
            contentHash:e.contentHash}));
        for(const {copy,entry} of authorized){
            entry.duplicatePeers=peers;
            entries.set(entry.id,entry);
            copy.cleanupId=entry.id;
        }
    }
    if(result.cleanupSummary)result.cleanupSummary.duplicateBytes=(result.categories?.duplicateGroups||[])
        .reduce((sum,g)=>sum+Math.max(0,g.copies.filter(c=>c.cleanupId).length-1)*g.size,0);
    return {entries,expires:now+30*60*1000};
}
function resolveSelection(session,ids){
    if(!session||Date.now()>session.expires)throw new Error("Scan again before cleaning");
    if(!Array.isArray(ids)||!ids.length||ids.length>1000||ids.some(id=>typeof id!=="string"))throw new Error("Invalid selection");
    const unique=[...new Set(ids)];
    const entries=unique.map(id=>session.entries.get(id));
    if(entries.some(e=>!e))throw new Error("Selection contains items not approved by the latest scan");
    for(let i=0;i<entries.length;i++)for(let j=i+1;j<entries.length;j++){
        if(overlap(entries[i].path,entries[j].path))throw new Error("Overlapping selection");
    }
    for(const entry of entries.filter(e=>e.kind==="duplicate")){
        if(!entry.duplicatePeers.some(peer=>!entries.some(e=>overlap(e.path,peer.path))))
            throw new Error("Keep at least one unselected copy of every duplicate group");
    }
    return entries;
}
async function recheck(entry,blockedPaths=[]){
    if(isBlocked(entry.path,blockedPaths))throw new Error("Location belongs to an installed or protected app");
    const current=await snapshot(entry.path,{root:entry.root,minAgeDays:entry.minAgeDays,cacheFormat:entry.cacheFormat,manualFormat:entry.manualFormat,personal:entry.kind==="personal"||entry.kind==="duplicate"});
    if(current.fingerprint!==entry.fingerprint)throw new Error("Item changed since scan; scan again");
}
async function recycleSelected(entries,{trashItem,blockedPaths=()=>[],canMove=async()=>true}={}){
    if(typeof trashItem!=="function")throw new Error("No Recycle Bin operation available");
    const moved=[],failed=[];
    for(const entry of entries){
        try{
            if(!await canMove(entry))throw new Error("Item is no longer recommended; scan again");
            await recheck(entry,blockedPaths());
            if(entry.kind==="duplicate"){
                const expected={kind:entry.itemKind,size:entry.size,fileCount:entry.files,contentHash:entry.contentHash};
                await verifyDuplicate(entry.path,expected);
                let retained=false;
                for(const peer of entry.duplicatePeers){
                    if(entries.some(e=>overlap(e.path,peer.path))||isBlocked(peer.path,blockedPaths()))continue;
                    try{
                        await snapshot(peer.path,{root:peer.root,personal:true});
                        await verifyDuplicate(peer.path,peer);
                        retained=true;break;
                    }catch{}
                }
                if(!retained)throw new Error("No unchanged matching copy will remain. Scan again.");
                // Recheck selected metadata again after reading the retained copy.
                await recheck(entry,blockedPaths());
            }
            await trashItem(path.resolve(entry.path)); // never fall back to unlink/rm
            moved.push({id:entry.id,name:entry.name,size:entry.size});
        }catch(err){failed.push({id:entry.id,name:entry.name,message:err.message||String(err)});}
    }
    return {moved,failed};
}
// Retire attempted IDs while retaining untouched candidates until the original expiry.
function retireCleanupAttempts(session,output){
    const attempted=new Set([...(output.moved||[]),...(output.failed||[])].map(item=>item.id));
    const movedPaths=(output.moved||[]).map(item=>session.entries.get(item.id)?.path).filter(Boolean);
    const invalidated=[];
    for(const [id,entry] of session.entries){
        if(attempted.has(id))session.entries.delete(id);
        else if(movedPaths.some(p=>overlap(entry.path,p))){
            session.entries.delete(id);
            invalidated.push({id,name:entry.name,message:"A related item was moved. Scan again before selecting this item."});
        }
    }
    for(const [id,entry] of session.entries){
        if(entry.kind!=="duplicate")continue;
        entry.duplicatePeers=entry.duplicatePeers.filter(peer=>!movedPaths.some(p=>overlap(peer.path,p)));
        if(entry.duplicatePeers.length<2){
            session.entries.delete(id);
            invalidated.push({id,name:entry.name,message:"Only one verified copy remains."});
        }
    }
    return invalidated;
}
module.exports={snapshot,createCleanupSession,resolveSelection,recheck,recycleSelected,retireCleanupAttempts};
