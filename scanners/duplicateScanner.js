/** Bounded, local exact-content duplicate search. No uploads, no file mutation. */
"use strict";
const fs=require("node:fs");
const fsp=fs.promises;
const path=require("node:path");
const crypto=require("node:crypto");
const {MIN_PERSONAL_BYTES,isPersonalExcludedName}=require("./personalFileRules");
const key=p=>process.platform==="win32"?path.resolve(p).toLowerCase():path.resolve(p);
const inside=(a,b)=>key(a)===key(b)||key(a).startsWith(key(b)+path.sep);
const overlaps=(a,b)=>inside(a,b)||inside(b,a);
const excluded=name=>isPersonalExcludedName(name)||/^(?:appdata|windows|program files(?: \(x86\))?|programdata|packages|steamapps|saved games|saves|savegames|userdata|config|settings|profiles|backups?|\.venv|venv|__pycache__|\.ssh|\.aws)$/i.test(name);
const digest=value=>crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
const stamp=s=>[s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs,s.birthtimeMs];
const sameStat=(a,b)=>JSON.stringify(stamp(a))===JSON.stringify(stamp(b));
const MAX_ENTRIES=40000, MAX_BYTES=8*1024**3;
function makeBudget(options={}){return {entries:0,bytes:0,maxEntries:options.maxEntries??MAX_ENTRIES,maxBytes:options.maxHashBytes??MAX_BYTES,limited:false};}
async function safeStat(p){
    const st=await fsp.lstat(p);
    if(st.isSymbolicLink()||key(await fsp.realpath(p))!==key(p)||(!st.isDirectory()&&(!st.isFile()||st.nlink!==1)))throw new Error("Linked or unsupported path");
    return st;
}
async function hashFile(p,expected,budget){
    if(budget.bytes+expected.size>budget.maxBytes){budget.limited=true;throw new Error("Duplicate hashing budget reached");}
    budget.bytes+=expected.size;
    const handle=await fsp.open(p,"r");
    try{
        const before=await handle.stat();
        if(!sameStat(before,expected)||before.nlink!==1)throw new Error("File changed");
        const hash=crypto.createHash("sha256");
        const buffer=Buffer.allocUnsafe(256*1024);
        let offset=0;
        while(offset<before.size){
            const {bytesRead}=await handle.read(buffer,0,Math.min(buffer.length,before.size-offset),offset);
            if(!bytesRead)throw new Error("File changed");
            hash.update(buffer.subarray(0,bytesRead));offset+=bytesRead;
        }
        if(!sameStat(before,await handle.stat())||!sameStat(before,await safeStat(p)))throw new Error("File changed");
        return hash.digest("hex");
    }finally{await handle.close();}
}
function blockedPaths(context){
    return [...(context.blockedPaths||[]),...(context.knownApps||[]).flatMap(a=>[a.location,...(a.executablePaths||[]),...(a.records||[]).map(r=>r.location)])].filter(p=>typeof p==="string"&&path.isAbsolute(p));
}
async function buildTree(p,budget,blocked,depth=0){
    if(++budget.entries>budget.maxEntries||depth>16){budget.limited=true;return null;}
    if(blocked.some(b=>inside(p,b)))return null;
    try{
        const st=await safeStat(p);
        if(st.isFile())return {path:p,stat:st,kind:"File",size:st.size,fileCount:1,complete:true,shape:"f:"+st.size,children:[]};
        const children=[];let complete=!blocked.some(b=>overlaps(p,b)),size=0,fileCount=0;
        const names=(await fsp.readdir(p)).sort();
        for(const name of names){
            if(excluded(name)){complete=false;continue;}
            if(budget.entries>=budget.maxEntries){budget.limited=true;complete=false;break;}
            const child=await buildTree(path.join(p,name),budget,blocked,depth+1);
            if(!child){complete=false;continue;}
            children.push(child);size+=child.size;fileCount+=child.fileCount;complete=complete&&child.complete;
        }
        if(!sameStat(st,await safeStat(p)))complete=false;
        return {path:p,stat:st,kind:"Folder",size,fileCount,complete,children,
            shape:digest(children.map(n=>[path.basename(n.path),n.kind,n.shape]))};
    }catch{return null;}
}
async function contentHash(node,budget,cache){
    if(!node.complete)throw new Error("Incomplete duplicate candidate");
    const saved=cache.get(node.path);
    if(saved)return saved;
    let h;
    if(node.kind==="File")h=await hashFile(node.path,node.stat,budget);
    else{
        const parts=[];
        for(const child of node.children)parts.push([path.basename(child.path),child.kind,await contentHash(child,budget,cache)]);
        h=digest(parts);
    }
    if(!sameStat(node.stat,await safeStat(node.path)))throw new Error("Duplicate candidate changed");
    cache.set(node.path,h);return h;
}
function add(map,k,v){if(!map.has(k))map.set(k,[]);map.get(k).push(v);}
async function scanDuplicates(context={}){
    const budget=makeBudget(context),blocked=blockedPaths(context),roots=[],files=new Map(),folders=new Map(),cache=new Map();
    let skipped=0;
    function collect(node,root){
        if(!node)return;
        if(node.complete&&node.size>=MIN_PERSONAL_BYTES&&node.fileCount>0)add(node.kind==="File"?files:folders,node.shape,{node,root});
        for(const child of node.children)collect(child,root);
    }
    for(const r of [...(context.personalRoots||[])].sort((a,b)=>a.path.length-b.path.length)){
        if(!r?.path||!path.isAbsolute(r.path)||path.resolve(r.path)===path.parse(path.resolve(r.path)).root||roots.some(p=>overlaps(p,r.path)))continue;
        try{
            const st=await safeStat(r.path);
            if(!st.isDirectory())continue;
            roots.push(r.path);
            const tree=await buildTree(r.path,budget,blocked);
            if(!tree){skipped++;continue;}
            for(const child of tree.children)collect(child,r.label);
        }catch{skipped++;}
    }
    const claimed=[],groups=[];
    // Whole identical folders first; do not count their child files again.
    for(const map of [folders,files]){
        const buckets=[...map.values()].filter(b=>b.length>1).sort((a,b)=>b[0].node.size-a[0].node.size);
        for(const bucket of buckets){
            if(budget.limited&&budget.bytes>=budget.maxBytes)break;
            const hashes=new Map();
            for(const candidate of bucket){
                if(claimed.some(p=>overlaps(p,candidate.node.path)))continue;
                try{add(hashes,await contentHash(candidate.node,budget,cache),candidate);}catch{skipped++;}
            }
            for(const [hash,members] of hashes){
                if(members.length<2)continue;
                const copies=members.map(({node,root})=>({path:node.path,name:path.basename(node.path),kind:node.kind,size:node.size,
                    sizeKind:"verified",fileCount:node.fileCount,mtimeMs:node.stat.mtimeMs,root}));
                const id="duplicate:"+members[0].node.kind+":"+hash;
                groups.push({id,contentHash:hash,kind:copies[0].kind,size:copies[0].size,copies});
                claimed.push(...copies.map(c=>c.path));
            }
        }
    }
    if(budget.limited)context.reportIssue?.("Duplicate search reached its entry or 8 GiB content-reading budget; results may be incomplete.");
    if(skipped)context.reportIssue?.("Some duplicate candidates could not be verified and were omitted ("+skipped+").");
    return groups.sort((a,b)=>b.size*(b.copies.length-1)-a.size*(a.copies.length-1));
}
async function verifyDuplicate(p,expected,{maxHashBytes=MAX_BYTES}={}){
    const budget=makeBudget({maxHashBytes});
    const node=await buildTree(p,budget,[]);
    if(!node?.complete||node.kind!==expected.kind||node.size!==expected.size||node.fileCount!==expected.fileCount)
        throw new Error("Duplicate copy changed or is inaccessible");
    if(await contentHash(node,budget,new Map())!==expected.contentHash)throw new Error("Duplicate contents changed; scan again");
}
module.exports={scanDuplicates,verifyDuplicate,overlaps};
