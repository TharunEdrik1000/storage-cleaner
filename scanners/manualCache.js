/** Explicit user-requested clearing of narrowly verified, reproducible tool caches. */
"use strict";
const path=require("node:path");

function manualCacheShape(target,localRoot){
    if(!target||!localRoot||!path.isAbsolute(target)||!path.isAbsolute(localRoot))return "";
    const parts=path.relative(localRoot,target).split(path.sep);
    return parts.length===2&&parts[0].toLowerCase()==="pip"&&parts[1].toLowerCase()==="cache"?"pip":"";
}

// Only layouts we recognize are removable. Future or user-added files fail closed.
// Pip's internal layout may change; do not infer that any folder named Cache is disposable.
function manualCachePathAllowed(format,relative,directory){
    if(format!=="pip")return false;
    if(relative==="")return directory;
    const [section,...parts]=relative.split(/[\\/]/);
    if(!section||parts.some(p=>!p||p==="."||p===".."))return false;
    if(section==="http"||section==="http-v2"){
        if(directory)return parts.length<=5&&parts.every(p=>/^[a-f0-9]$/.test(p));
        const name=parts.at(-1)||"";
        return parts.length===6&&parts.slice(0,5).every(p=>/^[a-f0-9]$/.test(p))&&
            /^[a-f0-9]{56}(?:\.body)?$/.test(name)&&name.startsWith(parts.slice(0,5).join(""));
    }
    if(section==="wheels"){
        const branch=parts.slice(0,directory?parts.length:-1);
        if(branch.length>4||!branch.every((p,i)=>i===3?/^[a-f0-9]{50}$/.test(p):/^[a-f0-9]{2}$/.test(p)))return false;
        return directory||branch.length===4&&(/^[a-z0-9_.+-]+\.whl$/i.test(parts.at(-1))||parts.at(-1)==="origin.json");
    }
    if(section==="selfcheck")return directory?parts.length===0:parts.length===1&&/^[a-f0-9]{56}$/.test(parts[0]);
    return false;
}
function pipBusy(paths){
    return !Array.isArray(paths)||!paths.length||paths.some(p=>typeof p!=="string"||/^(?:python(?:w|[0-9.]+)?|pip(?:[0-9.]+)?|py|uv|uvx|conda|mamba|micromamba|poetry|pipenv|pdm)(?:\.exe)?$/i.test(path.win32.basename(p)));
}
module.exports={manualCacheShape,manualCachePathAllowed,pipBusy};
