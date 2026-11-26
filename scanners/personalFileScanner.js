/** Read-only discovery of old personal files. Age is not evidence of last use. */
"use strict";
const fs = require("node:fs").promises;
const path = require("node:path");
const DAY = 86400000;
const {MIN_PERSONAL_BYTES,MIN_PERSONAL_AGE_DAYS,PERSONAL_AGE_DAYS,isPersonalExcludedName}=require("./personalFileRules");
const normal = p => path.resolve(p).toLowerCase();
function overlaps(a,b) {
    const aa=normal(a),bb=normal(b);
    return aa===bb || aa.startsWith(bb+path.sep) || bb.startsWith(aa+path.sep);
}
async function scanOldPersonalFiles(context={}) {
    const now=Number.isFinite(context.now)?context.now:Date.now();
    // Include the 30- and 60-day filters as well as older files.
    const cutoff=now-MIN_PERSONAL_AGE_DAYS*DAY;
    const limit=context.maxEntries || 40000, maxDepth=16;
    let visited=0, incomplete=0;
    const output=[], scannedRoots=[];
    const ageBucket=t=>PERSONAL_AGE_DAYS.reduce((bucket,days,index)=>t<=now-days*DAY?index:bucket,-1);
    const report=message=>context.reportIssue?.(message);
    const roots=Array.isArray(context.personalRoots)?context.personalRoots:[];
    for(const root of [...roots].filter(r=>r && typeof r.path==="string" && path.isAbsolute(r.path))
        .sort((a,b)=>a.path.length-b.path.length)) {
        let canonical;
        try {
            const st=await fs.lstat(root.path);
            if(st.isSymbolicLink() || !st.isDirectory()) { report("Skipped linked or non-directory personal folder: "+root.label); continue; }
            canonical=await fs.realpath(root.path);
        }catch(err){
            if(err.code!=="ENOENT") report("Could not scan "+root.label+": "+(err.code||err.message));
            continue;
        }
        if(scannedRoots.some(r=>overlaps(r,canonical))) continue;
        scannedRoots.push(canonical);
        async function walk(target,depth,isRoot=false) {
            const fail=()=>{incomplete++; return {complete:false,size:0,newest:0,oldest:Infinity,fileCount:0,items:[]};};
            if(++visited>limit || depth>maxDepth) return fail();
            try{
                const stat=await fs.lstat(target);
                if(stat.isSymbolicLink()) return fail();
                const modified=stat.mtimeMs;
                if(!Number.isFinite(modified) || modified<=0) return fail();
                const name=path.basename(target);
                if(stat.isFile()) {
                    const eligible=stat.size>=MIN_PERSONAL_BYTES && modified<=cutoff;
                    return {complete:true,size:stat.size,newest:modified,oldest:modified,fileCount:1,
                        items:eligible?[makeItem(target,name,"File",stat.size,modified,1,root.label,now)]:[]};
                }
                if(!stat.isDirectory() || normal(await fs.realpath(target))!==normal(target)) return fail();
                let size=0,newest=modified,oldest=modified,fileCount=0,complete=true,items=[];
                for(const child of await fs.readdir(target,{withFileTypes:true})) {
                    if(visited>=limit) {complete=false;incomplete++;break;}
                    // Prevent a parent folder from bypassing exclusions.
                    if(isPersonalExcludedName(child.name) || child.isSymbolicLink()){
                        complete=false;incomplete++;continue;
                    }
                    const result=await walk(path.join(target,child.name),depth+1);
                    size+=result.size;newest=Math.max(newest,result.newest);oldest=Math.min(oldest,result.oldest);fileCount+=result.fileCount;
                    if(!result.complete) complete=false;
                    items.push(...result.items);
                }
                // Group only fully scanned folders containing no recently modified content.
                // If mixed/partial, preserve individual old-file results instead.
                if(!isRoot && complete && size>=MIN_PERSONAL_BYTES && fileCount>0 && newest<=cutoff && ageBucket(newest)===ageBucket(oldest))
                    items=[makeItem(target,name,"Folder",size,newest,fileCount,root.label,now)];
                return {complete,size,newest,oldest,fileCount,items};
            }catch{return fail();}
        }
        const measured=await walk(canonical,0,true);
        output.push(...measured.items);
        if(visited>=limit) break;
    }
    if(incomplete) report(incomplete+" personal folder entries were skipped (links, inaccessible paths, excluded folders or scan limits).");
    if(visited>=limit) report("Personal file scan reached its "+limit+"-entry limit; results are incomplete.");
    output.sort((a,b)=>b.size-a.size || a.path.localeCompare(b.path));
    if(output.length>1000) report("Showing the largest 1,000 old personal file/folder results; smaller results were omitted.");
    return output.slice(0,1000);
}
function makeItem(target,name,kind,size,modified,fileCount,root,now){
    const ageDays=Math.floor((now-modified)/DAY);
    return {id:"personal:"+normal(target),path:target,name,kind,size,sizeKind:"verified",
        ageDays,mtimeMs:modified,fileCount,root,
        explanation:kind+" in "+root+" · last modified "+new Date(modified).toLocaleDateString("en-GB")
            +(kind==="Folder"?" (newest item; "+fileCount+" files)":"")
            +". Old does not mean unused; review before removing.",
        decision:"personal-review"};
}
module.exports={scanOldPersonalFiles};
