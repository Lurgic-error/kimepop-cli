import { button, el, modal, notify } from "./ui.js";

// Receipts are intentionally distinct from source-write approvals. The local
// host returns a ZIP on the original request only. A lookup cannot recreate it.
export function archiveMonitor(trigger, storageKey) {
 const key = "kimepop.generation." + storageKey;
 let job;
 // A completed archive belongs to one exact plan, not every project that
 // happens to share its name. Keep only the fingerprint in this tab.
 const changes=new EventTarget();
 const ledger=archiveReceipts(key+".history");
 let recent;
 async function fingerprint(text) {
   try {
     const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
     return new Uint8Array(bytes).join(".");
   }catch{return null}
 }
 function publish(task,value) {
   if(!task.plan)return;
   ledger.record(task,value);
   recent={plan:task.plan,value};
   changes.dispatchEvent(new Event("change"));
 }
 async function summary(plan) {
   if(!plan)return null;
   const expected=await fingerprint(JSON.stringify(plan));
   if(!expected)return null;
   const row=recent;
   if(row && await row.plan===expected && row===recent)return row.value;
   return ledger.forPlan(expected)[0]?.value;
 }
 async function history(plan,trigger,signal) {
   const expected=await fingerprint(JSON.stringify(plan));
   if(signal?.aborted||!trigger.isConnected)return;
   const body=el("div",{class:"body"});
   const dialog=modal("Generation history",body);
   dialog.classList.add("link-studio","source-history");
   const close=()=>dialog.close();
   signal?.addEventListener("abort",close,{once:true});
   function render() {
     const row=(...content)=>el("div",{class:"save-row"},...content);
     const rows=ledger.forPlan(expected);
     body.replaceChildren(row(
       el("h3",{},plan.name),
       el("p",{},"This exact design in this tab, from the last 32 requests. Receiving an archive does not confirm a file was saved."),
       ledger.warning() ? el("p",{role:"status"},ledger.warning()) : null,
     ));
     if(!expected)body.append(row(el("p",{role:"alert"},"This browser could not identify the design.")));
     else if(!rows.length)body.append(row(el("p",{},"No requests for this design in this tab.")));
     for(const item of rows) {
       const active=job && !job.finished && job.receipt===item ? job : null;
       const received=item.value==="Project generated";
       const label=active?.streaming ? "Generating archive…" : active?.title && !active.restored ? active.title :
         received ? "Archive received" : item.value==="Generation finished" ? "Prepared without transfer" : item.value;
       const view=active && button(active.streaming?"View progress":"Check status","refresh",()=>{
         if(active!==job||active.finished)return;
         close();
         const restored=active.restored;
         display();
         if(!restored&&!active.streaming)check(active);
       },"small");
       body.append(row(
         el("div",{class:"save-heading"},el("h3",{},label),view),
         el("p",{},new Date(item.time).toLocaleString()+(received?" · "+item.bytes.toLocaleString()+" bytes":"")),
       ));
     }
   }
   changes.addEventListener("change",render);
   dialog.addEventListener("close",()=>{
     changes.removeEventListener("change",render);
     signal?.removeEventListener("abort",close);
     if(trigger.isConnected&&!job?.dialog?.open)trigger.focus({preventScroll:true});
   },{once:true});
   render();
 }
 const rename = (name,short=name) => {
   trigger.setAttribute("aria-label",name);
   trigger.title=name;
   trigger.querySelector("span").textContent=short;
 };
 function forget() {
   try {
     if(sessionStorage.getItem(key)===job.id)sessionStorage.removeItem(key);
   }catch{}
 }
 function display() {
   if(!job) return false;
   if(!job.dialog?.open) {
     const current=job;
     const d=job.dialog=modal(job.title,job.body);
     d.classList.add("archive-job");
     d.addEventListener("close",()=>{
       if(job!==current||d!==job.dialog)return;
       if(job.finished){
         job=null;
         rename("Generate project");
       }
     },{once:true});
   }
   if(job.restored){
     job.restored=false;
     check(job);
   }
   return true;
 }
 function create(id,name) {
   return {
     id,name,title:"Generate project",
     body:el("div",{class:"body"}),
     streaming:false,finished:false,
     request:0
   };
 }
 function title(task,value) {
   task.title=value;
   publish(task,value);
   if(task.dialog){
     task.dialog.querySelector("h2").textContent=value;
     task.dialog.setAttribute("aria-label",value);
   }
 }
 function finish(task,value) {
   clearTimeout(task.timer);
   task.request++;
   task.finished=true;
   forget();
   title(task,value);
   rename("View generation","View result");
   if(!task.dialog?.open)notify(value+". Use View result to review the outcome.");
 }
 function notice(task,heading,text) {
   finish(task,heading);
   task.body.replaceChildren(el("p",{role:"status"},text),
     button("Close result",null,()=>task.dialog.close(),"primary"));
 }
 function uncertain(task,explanation) {
   clearTimeout(task.timer);
   task.request++;
   task.streaming=false;
   title(task,"Outcome unknown");
   rename("Check generation status","Check status");
   const lookup=button("Check status","refresh",()=>check(task),"primary");
   const dismiss=button("Dismiss result",null,()=>{
     // This dismisses only the receipt for a read-only ZIP request.
     task.finished=true;
     forget();
     publish(task,"Outcome unknown");
     task.dialog.close();
   });
   task.body.replaceChildren(el("p",{role:"alert"},explanation),
     el("p",{},"No archive was downloaded. Checking status will not start another build."),
     el("div",{class:"console-actions"},dismiss,lookup));
   if(task.dialog?.open)lookup.focus();
 }
 async function check(task) {
   if(task.finished || task!==job)return;
   const request=++task.request;
   clearTimeout(task.timer);
   if(!task.streaming) {
     title(task,task.stopping?"Cancelling generation…":"Checking generation…");
     task.body.replaceChildren(el("p",{role:"status"},"Checking the original request on this builder."));
   }
   const current=()=>task===job&&request===task.request&&!task.finished;
   try{
     const response=await fetch("/generation/status",{
       method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:task.id}),
       signal:AbortSignal.timeout(6000)
     });
     if(!response.ok)throw Error();
     const result=await response.json();
     if(!current())return;
     const {stage,completed,total,reused=0,service}=result;
     if(!["ready","failed","cancelled","generating","packaging"].includes(stage)||
        ![completed,total,reused].every(n=>Number.isSafeInteger(n)&&n>=0)||completed>total||reused>completed)throw Error();
     if(!task.streaming) {
       if(stage==="ready")return notice(task,"Generation finished","An archive was prepared, but this tab did not receive it. Generate a new archive to download a copy.");
       if(stage==="cancelled")return notice(task,"Generation cancelled","No ZIP was downloaded. Your design is unchanged.");
       if(stage==="failed")return notice(task,"Generation failed","The builder reported an error. Your design is unchanged.");
       if(!task.stopping||++task.attempts>10)
         return uncertain(task,"The builder is still preparing the previous archive.");
     } else {
       if(total) {
         task.bar.max=total;
         task.bar.value=completed;
       }
       task.status.textContent = stage==="packaging" ? "Packaging "+task.name+"…" :
         stage==="ready" ? "Receiving "+task.name+".zip…" :
         "Generating "+task.name+"…";
       task.hint.textContent = total
         ? completed+" of "+total+" services generated"+(service?" · "+service:"")+(reused?" · "+reused+" reused":"")
         : "Preparing service definitions…";
     }
   }catch{
     if(!current())return;
     if(!task.streaming)return uncertain(task,"The builder could not confirm the last generation.");
     task.hint.textContent="Waiting for the local builder. Progress is unavailable.";
   }
   if(current())task.timer=setTimeout(()=>check(task),task.stopping?300:900);
 }

 async function run(design,done,fail) {
   if(display())return;
   const task=job=create(crypto.randomUUID(),design.name);
   const payload=JSON.stringify(design);
   task.plan=fingerprint(payload);
   publish(task,"Generating archive…");
   try{sessionStorage.setItem(key,task.id)}catch{}
   const abort=new AbortController();
   task.streaming=true;
   task.status=el("p",{role:"status"},"Generating "+design.name+" locally…");
   task.hint=el("p",{class:"wb-hint"},"Preparing service definitions…");
   task.bar=el("progress",{"aria-label":"Services generated"});
   const cancel=button("Cancel generation",null,()=>{
     if(task.finished||!task.streaming)return;
     task.streaming=false;
     task.stopping=true;
     task.attempts=0;
     abort.abort();
     check(task);
   });
   const hide=button("Hide progress",null,()=>task.dialog.close(),"primary");
   task.body.append(task.status,task.bar,task.hint,
     el("div",{class:"console-actions"},cancel,hide));
   rename("View generation","In progress");
   display();
   task.timer=setTimeout(()=>check(task),120);
   try{
     const response=await fetch("/generate",{
       method:"POST",
       headers:{"Content-Type":"application/json","X-Kimepop-Generation":task.id},
       signal:abort.signal,body:payload
     });
     if(!response.ok){
       const message=await response.text();
       if(task.stopping)return;
       finish(task,"Generation failed");
       fail(task.body,message);
       return;
     }
     const zip=await response.blob();
     const complete=await archiveEnvelope(zip);
     if(task.stopping)return;
     if(!complete)return uncertain(task,"This tab did not receive a complete project archive.");
     task.bytes=zip.size;
     finish(task,"Project generated");
     done(task.body,task.dialog,zip);
   }catch{
     if(task.stopping)return;
     if(task.finished){
       task.body.replaceChildren(el("p",{role:"alert"},"The archive was prepared but this browser could not start the download."));
       return;
     }
     uncertain(task,"The connection ended before this tab received the archive.");
   }
 }
 try {
   const id=sessionStorage.getItem(key);
   if(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id)){
     job=create(id);
     ledger.restore(job);
     job.restored=true;
     rename("Check generation status","Check status");
   }
 } catch{}
 return {display,run,summary,changes,history};
}

// Both builders send a nonempty ZIP with no archive comment, including ZIP64.
// Check the framing before offering a download without unpacking the contents.
async function archiveEnvelope(zip) {
 if(zip.type!=="application/zip"||zip.size<22)return false;
 const first=new DataView(await zip.slice(0,4).arrayBuffer());
 const trailer=new DataView(await zip.slice(-22).arrayBuffer());
 return first.getUint32(0,true)===0x04034b50 && trailer.getUint32(0,true)===0x06054b50 &&
   trailer.getUint16(10,true)>0 && trailer.getUint16(20,true)===0;
}

// This is a browser activity list, never a generation grant or proof of
// delivery to disk. Store no plans, names, service IDs, URLs or ZIP data.
// Retain the one pending request ID only until its status is reconciled.
function archiveReceipts(key) {
 const outcomes=new Set(["Project generated","Generation finished","Generation cancelled","Generation failed","Outcome unknown"]);
 const valid=row=>row && typeof row.plan==="string" && /^(?:\d{1,3}\.){31}\d{1,3}$/.test(row.plan) && outcomes.has(row.value)
   && Number.isSafeInteger(row.time) && row.time>0 && row.time<=8640000000000000
   && (row.value==="Project generated"?Number.isSafeInteger(row.bytes)&&row.bytes>=22:row.bytes===undefined)
   && (row.id===undefined || row.value==="Outcome unknown"&&typeof row.id==="string"&&/^[a-f0-9-]{36}$/.test(row.id))
   && Object.keys(row).every(k=>["plan","time","value","bytes","id"].includes(k));
 let rows=[], warning="";
 try {
   const raw=sessionStorage.getItem(key)||"[]";
   if(raw.length>16384)throw Error();
   const items=JSON.parse(raw);
   if(!Array.isArray(items)||items.length>32||!items.every(valid))throw Error();
   rows=items;
 }catch{warning="Earlier results are unavailable. Keep this page open to review new requests."}
 function save() {
   try{sessionStorage.setItem(key,JSON.stringify(rows))}
   catch{warning="This tab cannot store history. New results are available until reload."}
 }
 function record(task,value) {
   if(!task.receipt) {
     const item=task.receipt={id:task.id,time:Date.now()};
     task.plan.then(plan=>{
       if(!plan)return;
       item.plan=plan;
       rows=[item,...rows.slice(0,31)];
       save();
     });
   }
   const item=task.receipt;
   item.value=outcomes.has(value)?value:"Outcome unknown";
   if(value==="Project generated")item.bytes=task.bytes;
   if(task.finished)delete item.id;
   if(item.plan)save();
 }
 function restore(task) {
   const match=rows.filter(r=>r.id===task.id);
   if(match.length!==1)return;
   task.receipt=match[0];
   task.plan=Promise.resolve(task.receipt.plan);
 }
 return {record,restore,forPlan:plan=>rows.filter(r=>r.plan===plan),warning:()=>warning};
}
