/** Apply confirmed cleanup outcomes to the existing scan snapshot, without scanning again. */
"use strict";
(function(root){
    function pathKey(p){
        return typeof p==="string"?p.replace(/\//g,"\\").replace(/\\+$/,"").toLowerCase():"";
    }
    function applyCleanupOutcome(result,output){
        const summary=result.cleanupSummary;
        const categories=result.categories;
        const movedIds=new Set((output.moved||[]).map(x=>x.id));
        const failures=new Map([...(output.failed||[]),...(output.invalidated||[])].map(x=>[x.id,x.message]));
        const candidates=[...(summary.canClean||[]),...(categories.oldPersonalFiles||[]),...(categories.leftovers||[]),...(categories.duplicateGroups||[]).flatMap(g=>g.copies||[])];
        const movedPaths=[...candidates.filter(item=>movedIds.has(item.cleanupId)).map(item=>pathKey(item.path)),...(output.moved||[]).map(item=>pathKey(item.path))].filter(Boolean);
        const failedPaths=new Map(candidates.filter(item=>failures.has(item.cleanupId)&&pathKey(item.path))
            .map(item=>[pathKey(item.path),failures.get(item.cleanupId)]));
        function filter(items){
            return items.filter(item=>{
                const key=pathKey(item.path);
                if(movedIds.has(item.cleanupId)||key&&movedPaths.some(p=>key===p||key.startsWith(p+"\\")))return false;
                const message=failures.get(item.cleanupId)||failedPaths.get(key);
                if(message){
                    item.cleanupError=message;
                    delete item.cleanupId;
                }
                return true;
            });
        }
        // Maintain the same result object and update all views that may list the removed file.
        for(const [key,items] of Object.entries(categories)){
            if(key==="duplicateGroups"){
                categories[key]=items.map(g=>({...g,copies:filter(g.copies||[])})).filter(g=>g.copies.length>=2);
            }else if(Array.isArray(items)){
                // Do not leave stale whole-folder sizes if a child was removed.
                categories[key]=filter(items).filter(item=>key!=="oldPersonalFiles"||!item.path||
                    !movedPaths.some(p=>p.startsWith(pathKey(item.path)+"\\")));
            }
        }
        summary.canClean=filter(summary.canClean||[]);
        summary.keep=filter(summary.keep||[]);
        summary.estimatedBytes=summary.canClean.reduce((sum,item)=>sum+(item.countedSize??item.size??0),0);
        summary.duplicateBytes=(categories.duplicateGroups||[]).reduce((sum,g)=>sum+Math.max(0,g.copies.filter(c=>c.cleanupId).length-1)*g.size,0);
        return result;
    }
    if(typeof module==="object"&&module.exports)module.exports={applyCleanupOutcome};
    else root.applyCleanupOutcome=applyCleanupOutcome;
})(typeof globalThis==="object"?globalThis:this);
