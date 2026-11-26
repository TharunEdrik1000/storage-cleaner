/** Read-only decisions for the Smart Cleanup screen. No ML or deletion. */
"use strict";
function buildCleanupSummary(categories = {}, usageData = {}, activeIds = []) {
    const canClean = [], keep = [];
    const manual = new Set(usageData.protectedAppIds || []);
    const running = new Set(activeIds || []);
    function addKeep(item, type, explanation) {
        keep.push({...item, type, explanation, decision:"keep"});
    }
    for (const item of categories.leftovers || []) {
        // Only fully measured, explicitly classified old diagnostics or documented removed-app caches.
        // Uncertain caches, partial paths and shared game shaders stay out.
        if (item.category === "Cleanup Candidate" && item.sizeKind === "verified" &&
            item.size > 0 && item.countedSize !== 0 && !item._doubleCountNote) {
            canClean.push({...item,type:"File",explanation:item.reason,decision:"clean"});
        } else {
            addKeep(item,"File",item.category === "Protected" ? item.reason :
                item.manualCacheFormat?"Optional cache clearing; not included in recommended cleanup. "+item.reason:
                "Not enough information to recommend removal. " + (item.reason || ""));
        }
    }
    for (const item of categories.caches || []) {
        addKeep(item,"Cache",item.protected?"Shared graphics cache; may be used by games you still play.":
            "This is a whole cache or temporary folder. Individual files need checking first.");
    }
    for (const [type, items] of [["Game",categories.games],["App",categories.apps],["System",categories.systemComponents]]) {
        for (const item of items || []) {
            const last=Date.parse(usageData.history?.[item.id]?.lastSeen);
            const recent=Number.isFinite(last) && Date.now()-last>=0 && Date.now()-last<=30*86400000;
            const explanation=type==="System"?"Windows, driver or shared application component." :
                manual.has(item.id)?"You chose to keep this app.":running.has(item.id)?"Observed running at the latest check.":
                recent?"Used recently according to local activity history.":
                "Still installed. There is not enough evidence to recommend uninstalling it.";
            addKeep(item,type,explanation);
        }
    }
    canClean.sort((a,b)=>b.size-a.size);
    keep.sort((a,b)=>(b.size||0)-(a.size||0));
    return {canClean,keep,estimatedBytes:canClean.reduce((n,x)=>n+(x.countedSize??x.size),0)};
}
module.exports={buildCleanupSummary};
