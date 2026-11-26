/** Navigation and history are independent of scanning. All real cleanup remains in the existing renderer/main process. */
"use strict";
(function initShell(){
    const api=window.storageAPI;
    const byId=id=>document.getElementById(id);
    const pages={overview:"Overview",cleanup:"Smart cleanup",explorer:"Storage explorer",history:"Cleanup history",settings:"Settings"};
    const pageButtons=[...document.querySelectorAll("[data-page]")];
    const fmt=bytes=>typeof formatSize==="function"?formatSize(bytes):bytes+" B";
    let currentPage="overview",latestResult=null,scanAt=null;
    let historyData=null,historyPage=0,historyRevision=0,clearing=false;
    const pageSize=10;
    function set(id,text){const e=byId(id);if(e)e.textContent=String(text);}
    function showPage(page){
        if(!Object.hasOwn(pages,page))return;
        for(const key of Object.keys(pages))byId("page-"+key).hidden=key!==page;
        for(const button of pageButtons){
            if(button.dataset.page===page)button.setAttribute("aria-current","page");
            else button.removeAttribute("aria-current");
        }
        set("page-title",pages[page]);
        if(page==="explorer"){
            const explorer=byId("deep-storage-panel");
            if(!explorer.open)explorer.open=true;
        }
        if(currentPage!==page)window.scrollTo(0,0);
        currentPage=page;
    }
    pageButtons.forEach(button=>button.addEventListener("click",()=>showPage(button.dataset.page)));
    document.querySelectorAll("[data-go-page]").forEach(button=>button.addEventListener("click",()=>showPage(button.dataset.goPage)));
    function updateScanSummary(result){
        if(latestResult!==result){latestResult=result;scanAt=new Date();}
        const c=result.categories||{},s=result.cleanupSummary||{};
        set("dashboard-last-scan","Last scan: "+scanAt.toLocaleString()+" · "+(result.scanDuration/1000).toFixed(1)+"s");
        set("dashboard-clean-bytes",fmt((s.estimatedBytes||0)+(s.duplicateBytes||0)));
        set("dashboard-personal",(c.oldPersonalFiles||[]).length.toLocaleString());
        set("dashboard-apps",((c.apps||[]).length+(c.games||[]).length).toLocaleString());
        byId("cleanup-empty").hidden=true;
    }
    function scanStarted(){
        latestResult=null;scanAt=null;
        set("dashboard-last-scan","Scan in progress…");
        for(const id of ["dashboard-clean-bytes","dashboard-personal","dashboard-apps"])set(id,"—");
        const empty=byId("cleanup-empty");empty.hidden=false;
        empty.querySelector("h3").textContent="Scanning your PC…";
        empty.querySelector("p").textContent="Review results when the scan is finished. Nothing is removed during the scan.";
        showPage("cleanup");
    }
    function scanFailed(text){
        const empty=byId("cleanup-empty");empty.hidden=false;
        empty.querySelector("h3").textContent="Scan not completed";
        empty.querySelector("p").textContent=text||"Try Scan PC again when ready.";
        set("dashboard-last-scan","Scan not completed. Run Scan PC again.");
    }
    function historyLabel(kind){return kind==="uninstall"?"Uninstall verified":kind==="deep"?"Large file moved":"Cleanup completed";}
    function make(tag,text,cls){const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;}
    function renderHistory(){
        const entries=byId("history-entries"),pagination=byId("history-pagination");
        entries.replaceChildren();
        if(!historyData){pagination.hidden=true;byId("clearCleanupHistoryBtn").disabled=true;return;}
        const all=historyData.events||[],t=historyData.totals||{};
        for(const id of ["history-bytes","dashboard-moved"])set(id,fmt(t.movedBytes||0));
        for(const id of ["history-items","dashboard-items"])set(id,(t.movedItems||0).toLocaleString());
        for(const id of ["history-uninstalls","dashboard-uninstalls"])set(id,(t.verifiedUninstalls||0).toLocaleString());
        set("history-count",(t.operations||0).toLocaleString()+" successful operations · most recent "+all.length+" shown");
        byId("clearCleanupHistoryBtn").disabled=clearing||!t.operations;
        set("history-status",historyData.warning||"");
        if(!all.length){
            const empty=make("div",undefined,"history-empty");
            empty.append(make("strong","No cleanup recorded yet"),make("p","Successful file moves and verified uninstalls will appear here.","muted-message"));
            entries.append(empty);pagination.hidden=true;return;
        }
        historyPage=Math.max(0,Math.min(historyPage,Math.ceil(all.length/pageSize)-1));
        const start=historyPage*pageSize;
        for(const event of all.slice(start,start+pageSize)){
            const row=make("div",undefined,"history-row");
            const icon=make("div",event.kind==="uninstall"?"✓":"↓","history-icon");icon.setAttribute("aria-hidden","true");
            const details=make("div");details.append(make("strong",historyLabel(event.kind)),make("span",new Date(event.at).toLocaleString()+" · "+
                (event.kind==="uninstall"?"Verified removed":event.count+" item"+(event.count===1?"":"s")+" moved to Recycle Bin")));
            const value=make("strong",event.kind==="uninstall"?"Verified":fmt(event.bytes),"history-value");
            row.append(icon,details,value);entries.append(row);
        }
        pagination.hidden=all.length<=pageSize;
        byId("history-prev").disabled=historyPage===0;
        byId("history-next").disabled=start+pageSize>=all.length;
        set("history-page",(start+1)+"–"+Math.min(start+pageSize,all.length)+" of "+all.length);
    }
    function acceptHistory(data){historyRevision++;historyData=data;historyPage=0;renderHistory();}
    byId("history-prev").addEventListener("click",()=>{historyPage--;renderHistory();});
    byId("history-next").addEventListener("click",()=>{historyPage++;renderHistory();});
    byId("clearCleanupHistoryBtn").addEventListener("click",async()=>{
        if(clearing)return;
        clearing=true;renderHistory();
        try{
            const out=await api.clearCleanupHistory();
            if(!out.cancelled)acceptHistory(out.history);
        }catch(err){set("history-status","Could not clear history: "+(err.message||String(err)));}
        finally{clearing=false;byId("clearCleanupHistoryBtn").disabled=!historyData?.totals?.operations;}
    });
    api.onCleanupHistoryUpdated?.(acceptHistory);
    if(api.getCleanupHistory){
        const revision=historyRevision;
        api.getCleanupHistory().then(data=>{if(historyRevision===revision)acceptHistory(data);})
            .catch(err=>set("history-status","Could not load cleanup history: "+(err.message||String(err))));
    }else set("history-status","Cleanup history is unavailable.");
    window.appShell={showPage,updateScanSummary,scanStarted,scanFailed};
})();
