/** Small bounded batches of metadata work: no unbounded Promise.all or recursive fan-out. */
"use strict";
async function walkBatched(root,visit,{concurrency=16,maxEntries=1000000,maxDepth=128,deadline=Infinity,budget=null,budgetLimit=Infinity}={}){
    const width=Math.max(1,Math.min(32,Number.isInteger(concurrency)?concurrency:16));
    const pending=[{target:root,depth:0}];
    let visited=0,complete=true;
    while(pending.length){
        if(visited>=maxEntries||Date.now()>=deadline||(budget&&budget.files>=budgetLimit)){complete=false;break;}
        const batch=[];
        while(pending.length&&batch.length<width&&visited<maxEntries&&(!budget||budget.files<budgetLimit)){
            const item=pending.pop();
            if(item.depth>maxDepth){complete=false;continue;}
            visited++;if(budget)budget.files++;
            batch.push(item);
        }
        const children=await Promise.all(batch.map(item=>visit(item.target,item.depth)));
        for(let i=children.length-1;i>=0;i--){
            const paths=children[i]||[];
            for(let j=paths.length-1;j>=0;j--)pending.push({target:paths[j],depth:batch[i].depth+1});
        }
    }
    return {complete,visited};
}
module.exports={walkBatched};
