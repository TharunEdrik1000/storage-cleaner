/** Dedicated optional drive/folder explorer; ordinary Scan PC remains unchanged. */
"use strict";
(function initDeepStorage(){
    const panel=document.getElementById("deep-storage-panel");
    if(!panel)return;
    const api=window.storageAPI;
    const body=document.getElementById("deep-storage-body");
    const el=(tag,text="",cls="")=>{const e=document.createElement(tag);if(text)e.textContent=text;if(cls)e.className=cls;return e;};
    const button=(label,action,cls="secondary-btn")=>{const b=el("button",label,cls);b.type="button";b.onclick=action;return b;};
    const select=(label,options)=>{const s=el("select","","inventory-select");s.setAttribute("aria-label",label);for(const [value,name] of options){const o=el("option",name);o.value=value;s.appendChild(o);}return s;};
    const controls=el("div","","deep-controls");
    const drive=select("Drive to analyze",[]);
    const status=el("p","Choose a local drive or folder. Deep analysis is read-only until you confirm a file removal.","muted-message");
    status.setAttribute("role","status");
    const results=el("div");
    const scan=button("Analyze drive",()=>run({kind:"drive",mount:drive.value}));
    const choose=button("Choose folder…",()=>run({kind:"folder"}));
    const cancel=button("Stop analysis",()=>api.cancelStorageAnalysis().catch(e=>{status.textContent=e.message;}));
    cancel.disabled=true;scan.disabled=true;
    controls.append(drive,scan,choose,cancel);
    body.append(controls,status,results);
    let view=null,volume=null,busy=false,deletionEnabled=false,requestNumber=0,folderLimit=15;
    let filters={minimum:100*1024**2,category:"All",query:"",page:0};
    const palette=["#818cf8","#38bdf8","#34d399","#fbbf24","#f472b6","#fb923c","#a78bfa","#94a3b8"];
    async function loadDrives(){
        try{
            const list=await api.getStorage();
            const selected=drive.value;
            drive.replaceChildren();
            for(const d of list.filter(d=>/^[a-z]:[\\/]?$/i.test(d.mount))){
                const o=el("option",d.mount+" · "+formatSize(d.used)+" used");o.value=d.mount;drive.appendChild(o);
            }
            if([...drive.options].some(o=>o.value===selected))drive.value=selected;
            scan.disabled=busy||!drive.value;
        }catch(err){status.textContent="Could not load drives: "+err.message;scan.disabled=true;}
    }
    function setBusy(value,{scanning=false}={}){
        busy=value;cleanupUiBusy=value;
        const scanPC=document.getElementById("scanPC");
        scanPC.disabled=value;
        drive.disabled=value;scan.disabled=value||!drive.value;choose.disabled=value;cancel.disabled=!value||!scanning;
        for(const control of results.querySelectorAll("button,select,input"))control.disabled=value;
    }
    async function run(scope){
        if(busy||cleanupUiBusy||document.getElementById("scanPC").disabled)return;
        ++requestNumber;setBusy(true,{scanning:true});status.textContent="Analyzing file and folder sizes…";
        const unsubscribe=api.onStorageAnalysisProgress?.(data=>{
            status.textContent="Analyzing… "+data.visited.toLocaleString()+" entries checked · "+data.skipped+" skipped"+
                (Number.isFinite(data.measuredBytes)?" · "+formatSize(data.measuredBytes)+" measured":"")+
                (Number.isFinite(data.foldersScanned)?" · "+data.foldersScanned+" of "+data.foldersDiscovered+" discovered folders visited":"")+
                (Number.isFinite(data.elapsed)?" · "+Math.floor(data.elapsed/1000)+"s elapsed":"");
        });
        try{
            const out=await api.analyzeStorage(scope);
            if(out.cancelled){status.textContent="Folder selection cancelled.";return;}
            view=out.view;volume=out.volume;deletionEnabled=out.deletionEnabled;folderLimit=15;
            filters={minimum:100*1024**2,category:"All",query:"",page:0};
            status.textContent=view.limit?view.limit+" — showing partial results.":view.complete?"Analysis finished.":"Analysis finished with some locations skipped.";
        }catch(err){status.textContent="Analysis could not complete: "+err.message;}
        finally{unsubscribe?.();setBusy(false);render();}
    }
    async function open(id,resetPage=true){
        if(!view||busy||cleanupUiBusy)return;
        const seq=++requestNumber;
        if(resetPage){filters.page=0;folderLimit=15;}
        try{
            const next=await api.getStorageView(id,{...filters});
            if(seq!==requestNumber||busy)return;
            view=next;filters.page=view.page;render();
        }catch(err){if(seq===requestNumber)status.textContent="Could not open results: "+err.message;}
    }
    function meter(parent,value,total,color){
        const outer=el("div","","deep-meter");
        const fill=el("div","","deep-meter-fill");
        fill.style.width=(total>0?Math.max(0,Math.min(100,value/total*100)):0)+"%";
        fill.style.backgroundColor=color;outer.appendChild(fill);parent.appendChild(outer);
    }
    function render(){
        results.replaceChildren();
        if(!view)return;
        const nav=el("div","","deep-controls");
        for(const crumb of view.breadcrumbs)nav.appendChild(button(crumb.name,()=>open(crumb.id)));
        results.appendChild(nav);
        const heading=el("h3",view.path+(view.scanned===false?" (not scanned yet)":""));heading.className="deep-path";
        results.appendChild(heading);
        const metrics=el("div","","deep-metrics");
        for(const [label,value] of [["Measured file sizes",formatSize(view.size)],["Files counted",view.fileCount.toLocaleString()],["Subfolders",view.folderCount.toLocaleString()]]){
            const box=el("div","","deep-metric");box.append(el("small",label),el("strong",value));metrics.appendChild(box);
        }
        if(volume){
            const box=el("div","","deep-metric");box.append(el("small","Drive usage at analysis"),el("strong",formatSize(volume.used)+" / "+formatSize(volume.size)));metrics.appendChild(box);
            const measured=el("div","","deep-metric");
            const rootBytes=view.rootSize??view.size;
            measured.append(el("small","Measured logical size / drive used"),el("strong",volume.used>0?(rootBytes/volume.used*100).toFixed(1)+"%":"Unknown"));
            metrics.appendChild(measured);
        }
        results.appendChild(metrics);
        const note=el("p",(!view.complete?"Partial measurement · ":"")+
            "File sizes are logical bytes; allocated disk space can differ. "+
            view.visited.toLocaleString()+" entries checked, "+view.skipped+" skipped, "+view.hardLinksSkipped+" repeated hard links omitted."+
            (Number.isFinite(view.foldersScanned)?" "+view.foldersScanned.toLocaleString()+" / "+view.foldersDiscovered.toLocaleString()+" discovered folders visited.":"")+(view.limit?" "+view.limit+".":"")+(view.stale?" Results are out of date. Analyze again before removing anything.":"")+
            (view.expired?" Removal session expired. Analyze again.":""),"muted-message");
        results.appendChild(note);
        const breakdown=el("div","","deep-section");
        breakdown.appendChild(el("h3","Storage by file type"));
        const stacked=el("div","","deep-stacked");
        view.categories.forEach(([name,size],i)=>{
            if(size<=0)return;
            const segment=el("div");segment.style.flexGrow=String(size);segment.style.backgroundColor=palette[i%palette.length];
            segment.title=name+": "+formatSize(size);stacked.appendChild(segment);
        });
        if(view.size>0)breakdown.appendChild(stacked);
        for(const [i,[name,size]] of view.categories.entries()){
            const line=el("div","","deep-category");
            const swatch=el("span","","deep-dot");swatch.style.backgroundColor=palette[i%palette.length];
            line.append(swatch,el("span",name),el("strong",formatSize(size)+" · "+(view.size?size/view.size*100:0).toFixed(1)+"%"));
            breakdown.appendChild(line);
        }
        if(!view.categories.length)breakdown.appendChild(el("p","No file sizes measured here.","muted-message"));
        results.appendChild(breakdown);
        const folders=el("div","","deep-section");
        folders.appendChild(el("h3","Folder breakdown"));
        for(const folder of view.folders.slice(0,folderLimit)){
            const row=el("div","","deep-folder");
            const label=button("📁 "+folder.name,()=>open(folder.id),"deep-folder-name");
            row.append(label,el("strong",folder.scanned===false?"Not scanned":(folder.complete?"":"Partial: ")+formatSize(folder.size)));
            meter(row,folder.size,view.size,"#818cf8");folders.appendChild(row);
        }
        if(view.directCount){
            const row=el("div","","deep-folder");row.append(el("span","Files directly in this folder ("+view.directCount+")"),el("strong",formatSize(view.directBytes)));
            meter(row,view.directBytes,view.size,"#64748b");folders.appendChild(row);
        }
        if(view.folders.length>folderLimit)folders.appendChild(button("Show more folders",()=>{folderLimit+=15;render();}));
        if(view.folderCount>view.folders.length)folders.appendChild(el("p","Showing the 250 largest subfolders. Choose a smaller folder to analyze the rest.","muted-message"));
        if(!view.folders.length&&!view.directCount)folders.appendChild(el("p","No measurable contents.","muted-message"));
        results.appendChild(folders);
        const large=el("div","","deep-section");
        large.appendChild(el("h3","Large files & installations"));
        const fbar=el("div","","deep-controls");
        const min=select("Minimum file size",[[100*1024**2,"100 MB or larger"],[500*1024**2,"500 MB or larger"],[1024**3,"1 GB or larger"]]);
        min.value=String(filters.minimum);
        const types=["All","Videos","Images","Audio","Documents","Archives","Installers & disk images","Games & game data","Applications","System components","Other files"];
        const category=select("File category",types.map(c=>[c,c==="All"?"All categories":c]));category.value=filters.category;
        const search=el("input","","inventory-select");search.type="search";search.placeholder="Search file name or path";search.setAttribute("aria-label","Search large files");search.value=filters.query;search.maxLength=300;
        // Submit search rather than re-rendering while the user types.
        const filter=()=>{filters={minimum:Number(min.value),category:category.value,query:search.value.trim(),page:0};return open(view.id,false);};
        min.onchange=filter;category.onchange=filter;search.onkeydown=e=>{if(e.key==="Enter")filter();};
        fbar.append(min,category,search,button("Search",filter));large.appendChild(fbar);
        large.appendChild(el("p",view.fileMatches+" matching large files or installations (largest first). "+(view.largeCount>view.largeRetained?"The scan retained the largest "+view.largeRetained+" of "+view.largeCount+" individual large files outside recognized installations. ":"")+
            (deletionEnabled?"Deletion is limited to verified personal documents, media and archives in Downloads, Documents or Desktop. Other locations are read-only. To remove a whole installed app or game, use Uninstall apps & games.":"Run Scan PC before analysis to enable removal of verified personal files."),"muted-message"));
        for(const file of view.files){
            const row=el("div","","decision-row"),info=el("div","","decision-info");
            const installation=file.kind==="Installation";
            info.append(el("h3",file.name),el("p",file.category+(installation?" · Installed software · "+(file.partial?"Measured portion":"Measured installation size"):" · Modified "+new Date(file.mtimeMs).toLocaleDateString("en-GB"))),
                el("p",file.path,"deep-path"));
            const action=installation?button("View folder",()=>open(file.folderId)):
                button(file.canDelete?"Delete…":"View only",()=>remove(file),file.canDelete?"cleanup-delete":"secondary-btn");
            action.disabled=busy||(installation?(!file.folderId||file.folderId===view.id):!file.canDelete);
            row.append(info,el("strong",(installation&&file.partial?"Partial: ":"")+formatSize(file.size)),action);large.appendChild(row);
        }
        if(!view.files.length){
            const measured=filters.category==="All"?view.size:(view.categories.find(([name])=>name===filters.category)?.[1]||0);
            const hint=measured>0?" "+formatSize(measured)+" measured in this category, but no retained file or installation matches the selected size/search filters.":"";
            large.appendChild(el("p","No large files match these filters."+hint,"muted-message"));
        }
        const pages=el("div","","result-pagination");
        const prev=button("Previous",()=>{filters.page--;open(view.id,false);});prev.disabled=view.page===0;
        const next=button("Next",()=>{filters.page++;open(view.id,false);});next.disabled=view.page>=view.pageCount-1;
        pages.append(prev,el("span","Page "+(view.page+1)+" of "+view.pageCount),next);large.appendChild(pages);
        results.appendChild(large);
    }
    async function remove(file){
        if(busy||cleanupUiBusy||!file.canDelete)return;
        ++requestNumber;setBusy(true);status.textContent="Checking selected file…";
        const folderId=view.id;
        let completed=null;
        try{
            const out=await api.deleteLargeFile(file.id);
            if(out.cancelled){status.textContent="Removal cancelled.";return;}
            if(out.moved?.length){
                status.textContent=file.name+" moved to the Recycle Bin. No full PC scan needed.";
                completed=out;
                loadStorage().catch(console.error);
                view=await api.getStorageView(folderId,filters);filters.page=view.page;
            }
        }catch(err){status.textContent="Not moved: "+err.message;}
        finally{setBusy(false);render();if(completed)applyExternalCleanup?.(completed);}
    }
    api.onStorageAnalysisStale?.(()=>{
        if(view){++requestNumber;view.stale=true;view.complete=false;view.files.forEach(file=>file.canDelete=false);status.textContent="Files or app inventory changed. Analyze again for current results.";render();}
    });
    panel.addEventListener("toggle",()=>{if(panel.open)loadDrives();});
})();
