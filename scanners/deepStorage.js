/** On-demand, bounded storage census. Metadata only; never opens file contents. */
"use strict";
const fs=require("node:fs").promises;
const path=require("node:path");
const crypto=require("node:crypto");
const {isPersonalExcludedName}=require("./personalFileRules");
const {snapshot}=require("./safeCleanup");

const MiB=1024**2, MIN_LARGE=100*MiB, MAX_FILES=2000, MAX_ENTRIES=2000000, TIME_LIMIT=15*60*1000, MAX_FOLDERS=200000, STAT_BATCH=32;
const normal=p=>process.platform==="win32"?path.resolve(p).toLowerCase():path.resolve(p);
function inside(a,b){const rel=path.relative(normal(b),normal(a));return !rel||(!path.isAbsolute(rel)&&rel!==".."&&!rel.startsWith(".."+path.sep));}
const overlap=(a,b)=>inside(a,b)||inside(b,a);
const stamp=s=>JSON.stringify([s.dev,s.ino,s.nlink,s.size,s.mtimeMs,s.ctimeMs,s.birthtimeMs]);
const samePath=(a,b)=>normal(a)===normal(b);
const protectedName=name=>isPersonalExcludedName(name)||/^(?:appdata|windows|program files(?: \(x86\))?|programdata|packages|steamapps|riot games|epic games|games|saved games|saves|savegames|userdata|config|settings|profiles|backups?|cache|caches|temp|\.venv|venv|__pycache__|desktop\.ini|system volume information|\$recycle\.bin|recovery|security|parental controls?)$/i.test(name);
const GAME_CATEGORY="Games & game data";
// Known game installations and standalone game data use one filter and one total.
const normalizeCategory=category=>category==="Games"||category==="Game data"?GAME_CATEGORY:category;
const CATEGORY_RULES=[
    ["Videos",/\.(?:mp4|mkv|avi|mov|wmv|webm|m4v|mpeg|mpg)$/i],
    ["Images",/\.(?:jpg|jpeg|png|bmp|gif|webp|tiff?|heic|raw|psd)$/i],
    ["Audio",/\.(?:mp3|wav|flac|aac|ogg|m4a|opus)$/i],
    ["Documents",/\.(?:pdf|docx?|pptx?|xlsx?|odt|ods|odp|epub|txt|csv|rtf)$/i],
    ["Archives",/\.(?:zip|rar|7z|tar|gz|bz2|xz|tgz)$/i],
    ["Installers & disk images",/\.(?:msi|msix|msixbundle|appx|iso|img|exe)$/i],
    [GAME_CATEGORY,/\.(?:pak|ucas|utoc|vpk|wad|bsa|ba2)$/i]
];
function classifyFile(file,appRoots=[]){
    if(appRoots.some(a=>inside(file,a.path)))return normalizeCategory(appRoots.find(a=>inside(file,a.path)).category)||"Applications";
    return CATEGORY_RULES.find(([,re])=>re.test(file))?.[0]||"Other files";
}
function isReviewablePersonalFile(file,roots,blocked=[]){
    const root=roots.find(r=>typeof r==="string"&&path.isAbsolute(r)&&path.resolve(r)!==path.parse(path.resolve(r)).root&&inside(file,r)&&!samePath(file,r));
    if(!root||blocked.some(p=>typeof p==="string"&&path.isAbsolute(p)&&overlap(file,p)))return null;
    const relative=path.relative(root,file);
    // Only conventional personal documents/media/archives, never program binaries or game data.
    if(!CATEGORY_RULES.slice(0,5).some(([,re])=>re.test(file)))return null;
    if([...path.resolve(root).split(path.sep).filter(Boolean),...relative.split(path.sep)].some(protectedName))return null;
    return root;
}
function addCategory(map,category,bytes){map[category]=(map[category]||0)+bytes;}
async function scanStorageTree(root,{maxEntries=MAX_ENTRIES,timeLimitMs=TIME_LIMIT,maxFiles=MAX_FILES,signal,onProgress=()=>{},personalRoots=[],blockedPaths=[],appRoots=[]}={}){
    if(typeof root!=="string"||!path.isAbsolute(root))throw new Error("Choose an absolute folder");
    const rootStat=await fs.lstat(root);
    if(!rootStat.isDirectory()||rootStat.isSymbolicLink()||!samePath(await fs.realpath(root),root))throw new Error("The selected folder is missing, linked or redirected");
    // Resolve installation ownership once per directory rather than scanning every app path for every file.
    const appMap=new Map(),owners=new Map(),nodeByPath=new Map();
    for(const a of appRoots){
        if(typeof a.path!=="string"||!path.isAbsolute(a.path))continue;
        const key=normal(a.path);
        if(appMap.has(key))continue;
        const owner={id:crypto.randomUUID(),path:a.path,name:a.name||path.basename(a.path),category:normalizeCategory(a.category)||"Applications"};
        appMap.set(key,owner);owners.set(owner.id,owner);
    }
    function ownerForRoot(dir){
        for(let p=normal(dir);;p=path.dirname(p)){
            if(appMap.has(p))return appMap.get(p);
            if(path.dirname(p)===p)return null;
        }
    }
    const start=Date.now(),nodes=new Map(),seenLinks=new Set(),queue=[];
    let largeFiles=[],visited=0,skipped=0,duplicates=0,largeCount=0,limit="",lastProgress=0,
        measuredBytes=0,foldersScanned=0,head=0;
    const stop=()=>{
        if(limit)return true;
        if(signal?.aborted)limit="Cancelled";
        else if(visited>=maxEntries)limit="Entry limit reached";
        else if(Date.now()-start>=timeLimitMs)limit="Time limit reached";
        return !!limit;
    };
    function tick(force=false){
        if(force||Date.now()-lastProgress>=400){
            lastProgress=Date.now();
            onProgress({visited,skipped,measuredBytes,foldersScanned,foldersDiscovered:nodes.size,elapsed:Date.now()-start});
        }
    }
    function createNode(dir,parent=null,depth=0){
        const n={id:crypto.randomUUID(),path:dir,name:parent?path.basename(dir):dir,parentId:parent?.id||null,
            depth,owner:appMap.get(normal(dir))||(parent?parent.owner:ownerForRoot(dir)),
            size:0,fileCount:0,directBytes:0,directCount:0,complete:false,scanned:false,children:[],categories:Object.create(null),ownerSizes:Object.create(null)};
        nodes.set(n.id,n);nodeByPath.set(normal(dir),n.id);queue.push(n);
        if(parent)parent.children.push(n.id);
        return n;
    }
    const tree=createNode(root);
    // Enumerate the root before descending anywhere, then scan directories breadth-first.
    // This avoids spending the entire budget on the first installation folder.
    async function scanDirectory(n){
        if(n.depth>64){skipped++;return;}
        let complete=true;
        try{
            const st=await fs.lstat(n.path);
            if(st.isSymbolicLink()||!st.isDirectory()||!samePath(await fs.realpath(n.path),n.path))throw new Error("Redirected folder");
            n.scanned=true;foldersScanned++;
            const handle=await fs.opendir(n.path,{bufferSize:128});
            let batch=[];
            async function flush(){
                // Bounded concurrent metadata reads; no file contents opened.
                const files=await Promise.all(batch.map(async e=>{
                    const file=path.join(n.path,e.name);
                    try{return {e,file,stat:await fs.lstat(file)};}catch{return null;}
                }));
                batch=[];
                for(const result of files){
                    if(!result){skipped++;complete=false;continue;}
                    const {e,file,stat}=result;
                    if(!stat.isFile()||stat.isSymbolicLink()){skipped++;complete=false;continue;}
                    if(stat.nlink>1&&stat.ino){
                        const link=stat.dev+":"+stat.ino;
                        if(seenLinks.has(link)){duplicates++;continue;}
                        seenLinks.add(link);
                    }
                    const owner=appMap.get(normal(file))||n.owner;
                    const category=owner?.category||classifyFile(file);
                    n.size+=stat.size;n.fileCount++;n.directBytes+=stat.size;n.directCount++;
                    measuredBytes+=stat.size;
                    addCategory(n.categories,category,stat.size);
                    if(owner)addCategory(n.ownerSizes,owner.id,stat.size);
                    if(!owner&&stat.size>=MIN_LARGE){
                        largeCount++;
                        const permittedRoot=stat.nlink===1?isReviewablePersonalFile(file,personalRoots,blockedPaths):null;
                        largeFiles.push({id:crypto.randomUUID(),name:e.name,path:file,parentId:n.id,size:stat.size,
                            category,mtimeMs:stat.mtimeMs,stamp:stamp(stat),permittedRoot});
                        if(largeFiles.length>maxFiles*2){largeFiles.sort((a,b)=>b.size-a.size);largeFiles.length=maxFiles;}
                    }
                }
                tick();
            }
            for await(const e of handle){
                if(stop()){complete=false;break;}
                visited++;
                if(e.isSymbolicLink()){skipped++;complete=false;}
                else if(e.isDirectory()){
                    if(nodes.size>=MAX_FOLDERS){limit="Folder limit reached";complete=false;break;}
                    createNode(path.join(n.path,e.name),n,n.depth+1);
                }else{
                    batch.push(e);
                    if(batch.length>=STAT_BATCH)await flush();
                }
            }
            if(batch.length)await flush();
        }catch{skipped++;complete=false;}
        n.complete=complete;
        if(n===tree){
            // Personal folders first among equally shallow branches.
            const rank=name=>/^(?:users|documents and settings|downloads|documents|desktop)$/i.test(name)?0:1;
            const pending=queue.slice(1).sort((a,b)=>rank(a.name)-rank(b.name)||a.name.localeCompare(b.name));
            for(let i=0;i<pending.length;i++)queue[i+1]=pending[i];
        }
        tick();
    }
    tick(true);
    while(head<queue.length&&!stop()){
        await scanDirectory(queue[head++]);
    }
    // Bottom-up accounting avoids repeatedly walking ancestors for every file.
    // Unvisited folders exist in the tree but are marked unscanned/partial.
    for(let i=queue.length-1;i>=0;i--){
        const n=queue[i],parent=nodes.get(n.parentId);
        if(!parent)continue;
        parent.size+=n.size;parent.fileCount+=n.fileCount;
        parent.complete=parent.complete&&n.complete;
        for(const [cat,bytes] of Object.entries(n.categories))addCategory(parent.categories,cat,bytes);
        for(const [owner,bytes] of Object.entries(n.ownerSizes))addCategory(parent.ownerSizes,owner,bytes);
    }
    tick(true);
    largeFiles.sort((a,b)=>b.size-a.size||a.path.localeCompare(b.path));largeFiles=largeFiles.slice(0,maxFiles);
    return {rootId:tree.id,nodes,owners,nodeByPath,largeFiles,largeCount,visited,skipped,duplicates,limit,foldersScanned,elapsed:Date.now()-start,expires:Date.now()+30*60*1000,stale:false};
}
function getStorageView(session,id,{minimum=MIN_LARGE,category="All",query="",page=0}={}){
    if(!session?.nodes.has(id))throw new Error("Folder is not in the latest analysis");
    if(![100,500,1024].map(n=>n*MiB).includes(minimum)||typeof query!=="string"||query.length>300||typeof category!=="string"||category.length>60||!Number.isSafeInteger(page)||page<0)throw new Error("Invalid storage filter");
    const node=session.nodes.get(id),breadcrumbs=[];
    for(let n=node;n;n=session.nodes.get(n.parentId))breadcrumbs.unshift({id:n.id,name:n.name});
    const folders=node.children.map(id=>session.nodes.get(id)).sort((a,b)=>b.size-a.size||a.name.localeCompare(b.name));
    const search=query.toLowerCase();
    const matches=f=>f.size>=minimum&&(category==="All"||f.category===normalizeCategory(category))&&
        (!search||f.path.toLowerCase().includes(search)||f.name.toLowerCase().includes(search));
    const installs=Object.entries(node.ownerSizes||{}).map(([ownerId,size])=>{
        const owner=session.owners.get(ownerId);
        const folderId=session.nodeByPath.get(normal(owner.path));
        return {...owner,size,kind:"Installation",folderId,partial:!node.complete||!session.nodes.get(folderId)?.complete||!inside(owner.path,node.path)};
    }).filter(matches);
    const files=[...session.largeFiles.filter(f=>inside(f.path,node.path)&&matches(f)),...installs]
        .sort((a,b)=>b.size-a.size||a.name.localeCompare(b.name));
    const pageCount=Math.max(1,Math.ceil(files.length/20));page=Math.min(page,pageCount-1);
    const expired=Date.now()>session.expires;
    return {id:node.id,rootId:session.rootId,path:node.path,breadcrumbs,size:node.size,fileCount:node.fileCount,complete:node.complete&&!session.stale,
        rootSize:session.nodes.get(session.rootId).size,folderCount:folders.length,directBytes:node.directBytes,directCount:node.directCount,
        folders:folders.slice(0,250).map(({id,name,size,complete,scanned})=>({id,name,size,complete,scanned})),
        categories:Object.entries(node.categories).filter(([,b])=>b>0).sort((a,b)=>b[1]-a[1]),files:files.slice(page*20,page*20+20).map(f=>({
            id:f.id,name:f.name,path:f.path,size:f.size,category:f.category,mtimeMs:f.mtimeMs,kind:f.kind||"File",folderId:f.folderId,partial:f.partial,
            canDelete:!!f.permittedRoot&&!session.stale&&!expired})),fileMatches:files.length,page,pageCount,
        largeCount:session.largeCount,largeRetained:session.largeFiles.length,visited:session.visited,skipped:session.skipped,
        hardLinksSkipped:session.duplicates,limit:session.limit,elapsed:session.elapsed,foldersScanned:session.foldersScanned,foldersDiscovered:session.nodes.size,scanned:node.scanned,stale:session.stale,expired};
}
async function verifyDeepFile(session,id,{personalRoots=[],blockedPaths=[]}={}){
    if(!session||session.stale||Date.now()>session.expires)throw new Error("Analyze storage again before deleting");
    const f=session.largeFiles.find(f=>f.id===id);
    if(!f?.permittedRoot)throw new Error("This file is not eligible for removal");
    const root=isReviewablePersonalFile(f.path,personalRoots,blockedPaths);
    if(!root||!samePath(root,f.permittedRoot))throw new Error("This location is protected or overlaps another cleanup selection");
    const measured=await snapshot(f.path,{root,personal:true});
    const stat=await fs.lstat(f.path);
    if(measured.kind!=="File"||measured.size!==f.size||stat.nlink!==1||stamp(stat)!==f.stamp)throw new Error("File changed since analysis; scan again");
    return f;
}
function removeDeepFile(session,id){
    const index=session.largeFiles.findIndex(f=>f.id===id);
    if(index<0)return;
    const [file]=session.largeFiles.splice(index,1);
    const parent=session.nodes.get(file.parentId);
    parent.directBytes=Math.max(0,parent.directBytes-file.size);parent.directCount=Math.max(0,parent.directCount-1);
    for(let n=parent;n;n=session.nodes.get(n.parentId)){
        n.size=Math.max(0,n.size-file.size);n.fileCount=Math.max(0,n.fileCount-1);
        addCategory(n.categories,file.category,-file.size);
    }
    session.largeCount=Math.max(0,session.largeCount-1);
}
module.exports={scanStorageTree,getStorageView,verifyDeepFile,removeDeepFile,isReviewablePersonalFile,classifyFile,overlap,MIN_LARGE};
