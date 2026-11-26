/** Aggregate local cleanup journal. Records successful operations, not scans or file contents. */
"use strict";
const fs=require("node:fs").promises;
const path=require("node:path");
const {randomUUID}=require("node:crypto");
const FILE="cleanupHistory.json", MAX_EVENTS=200, MAX_FILE_BYTES=512*1024;
const validInt=n=>Number.isSafeInteger(n)&&n>=0;
const add=(a,b)=>Math.min(Number.MAX_SAFE_INTEGER,a+b);
function emptyHistory(){return {version:1,totals:{movedItems:0,movedBytes:0,verifiedUninstalls:0,operations:0},events:[]};}
function eventFrom(raw){
    if(!raw||typeof raw!=="object"||!["recycle","deep","uninstall"].includes(raw.kind)||
        typeof raw.at!=="string"||!Number.isFinite(Date.parse(raw.at))||!validInt(raw.count)||raw.count===0||!validInt(raw.bytes))return null;
    if(raw.kind==="uninstall"&&(raw.count!==1||raw.bytes!==0))return null;
    return {kind:raw.kind,at:new Date(raw.at).toISOString(),count:raw.count,bytes:raw.bytes};
}
function normalizeHistory(raw){
    const clean=emptyHistory();
    if(!raw||raw.version!==1||!Array.isArray(raw.events)||!raw.totals||!Object.keys(clean.totals).every(k=>validInt(raw.totals[k])))
        throw new Error("Invalid cleanup history");
    clean.events=raw.events.slice(0,MAX_EVENTS).map(eventFrom);
    if(clean.events.some(e=>!e))throw new Error("Invalid cleanup history entry");
    clean.totals=Object.fromEntries(Object.keys(clean.totals).map(k=>[k,raw.totals[k]]));
    // Reject contradictory totals from a damaged file; no invented lifetime counts.
    const recent=clean.events.reduce((t,e)=>accumulate(t,e),emptyHistory().totals);
    if(Object.keys(recent).some(k=>recent[k]>clean.totals[k]))throw new Error("Invalid cleanup history totals");
    return clean;
}
function accumulate(t,event){
    return {
        movedItems:add(t.movedItems,event.kind==="uninstall"?0:event.count),
        movedBytes:add(t.movedBytes,event.kind==="uninstall"?0:event.bytes),
        verifiedUninstalls:add(t.verifiedUninstalls,event.kind==="uninstall"?1:0),
        operations:add(t.operations,1)
    };
}
function makeEvent(kind,moved=[],now=Date.now()){
    if(kind==="uninstall")return eventFrom({kind,at:new Date(now).toISOString(),count:1,bytes:0});
    if(!["recycle","deep"].includes(kind)||!Array.isArray(moved)||!moved.length)return null;
    // Only main-process results go here. Never record a user's file names, paths, or selections that failed.
    const successes=moved.filter(item=>item&&validInt(item.size));
    if(!successes.length)return null;
    return eventFrom({kind,at:new Date(now).toISOString(),count:successes.length,bytes:successes.reduce((n,item)=>add(n,item.size),0)});
}
function append(history,event){
    const clean=eventFrom(event);
    if(!clean)throw new Error("Invalid cleanup event");
    return {version:1,totals:accumulate(history.totals,clean),events:[clean,...history.events].slice(0,MAX_EVENTS)};
}
async function openCleanupHistory(directory){
    const filename=path.join(directory,FILE);
    let state=emptyHistory(),warning="";
    try{
        if((await fs.stat(filename)).size>MAX_FILE_BYTES)throw new Error("History too large");
        state=normalizeHistory(JSON.parse(await fs.readFile(filename,"utf8")));
    }catch(err){
        if(err.code!=="ENOENT")warning="Previous cleanup history could not be read. Showing a new history.";
    }
    let queue=Promise.resolve();
    function snapshot(){return {...state,totals:{...state.totals},events:state.events.map(e=>({...e})),warning};}
    function persist(update){
        const work=queue.catch(()=>{}).then(async()=>{
            const next=update(state);
            const tmp=filename+"."+randomUUID()+".tmp";
            try{
                await fs.mkdir(directory,{recursive:true});
                await fs.writeFile(tmp,JSON.stringify(next,null,2),{encoding:"utf8",flag:"wx"});
                await fs.rename(tmp,filename);
                state=next;warning="";
            }catch(err){
                warning="Cleanup history could not be saved. Cleanup results are independent of this log.";
                throw err;
            }finally{await fs.unlink(tmp).catch(()=>{});}
            return snapshot();
        });
        queue=work;
        return work;
    }
    return {snapshot,record:event=>persist(current=>append(current,event)),clear:()=>persist(()=>emptyHistory())};
}
module.exports={emptyHistory,makeEvent,append,normalizeHistory,openCleanupHistory,MAX_EVENTS};
