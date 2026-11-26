/** Known Windows cache locations. Read-only measurements with explicit partial status. */
"use strict";
const fs = require("fs").promises;
const path = require("path");
const os = require("os");

const {walkBatched}=require("./scanners/boundedWalk");
async function getFolderMeasurement(folder, options={}) {
    const result = { size: 0, complete: true };
    const normalized = p => process.platform==="win32"?path.resolve(p).toLowerCase():path.resolve(p);
    const seen = new Set();
    const traversal=await walkBatched(folder,async target=>{
        try {
            const st = await fs.lstat(target);
            if (st.isSymbolicLink()) { result.complete = false; return; }
            if (normalized(await fs.realpath(target)) !== normalized(target)) {
                result.complete = false; return;
            }
            if (st.isFile()) {
                if (st.nlink > 1 && st.ino) {
                    const key = st.dev + ":" + st.ino;
                    if (seen.has(key)) return;
                    seen.add(key);
                }
                result.size += st.size;
                return;
            }
            if (!st.isDirectory()) { result.complete = false; return; }
            return (await fs.readdir(target,{withFileTypes:true})).map(child=>path.join(target,child.name));
        } catch { result.complete = false; }
    },{concurrency:options.concurrency,maxEntries:options.maxEntries??1000000,maxDepth:128,deadline:Date.now()+5*60*1000});
    result.complete=result.complete&&traversal.complete;
    return result;
}
async function getFolderSize(folder) {
    const result=await getFolderMeasurement(folder);
    if(!result.complete) throw new Error("Folder measurement incomplete");
    return result.size;
}
async function scanCaches(context={}) {
    const local = process.env.LOCALAPPDATA;
    const locations = [{name:"Temporary Files",path:os.tmpdir()}];
    if(local) locations.push(
        {name:"DirectX Shader Cache",path:path.join(local,"D3DSCache")},
        {name:"NVIDIA DirectX Cache",path:path.join(local,"NVIDIA","DXCache")},
        {name:"NVIDIA OpenGL Cache",path:path.join(local,"NVIDIA","GLCache")},
        {name:"Chrome Cache",path:path.join(local,"Google","Chrome","User Data","Default","Cache")},
        {name:"Edge Cache",path:path.join(local,"Microsoft","Edge","User Data","Default","Cache")}
    );
    const results=[];
    for(const location of locations) {
        try { await fs.lstat(location.path); }
        catch(e) {
            if(e.code!=="ENOENT") context.reportIssue?.("Unable to inspect "+location.name);
            continue;
        }
        const measurement=await getFolderMeasurement(location.path);
        if(!measurement.complete) context.reportIssue?.("Partial measurement: "+location.name);
        if(measurement.size>0) results.push({...location,size:measurement.size,sizeKind:measurement.complete?"verified":"partial"});
    }
    return results.sort((a,b)=>b.size-a.size);
}
module.exports={getFolderSize,getFolderMeasurement,scanCaches};
