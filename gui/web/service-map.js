import { responsiveChoices,action,button,el,icon,input,label,picker,checkbox,guardDialog,modal,notify} from "./ui.js";
import {firstServicePort} from "./design.mjs";
import {openAPIReview,openContractExport} from "./openapi-review.js";
import {checkRequestMappings} from "./openapi-import.mjs";
import {integrationDocuments,integrationTemplates,protocols,fieldTransforms,graphAnalysis,outageImpact,contractReview,contractChanges,singleRelays,topology,legacyCreateCorrection} from "./project-model.mjs";
import {connection,endpoints,endpoint,fieldsFor,destination,requiredField,triggers,checkedProject,checkEndpoints,checkMap,simulate,matchingIntegrations,deliveryHealth,deliveryReceipt,traceAttempts,attemptFailureRate,linkTitle as titleOf} from "./project-links.mjs";

const text=(...parts)=>el("p",{class:"link-note"},...parts);
const row=(...parts)=>el("div",{class:"link-row"},...parts);
const section=(...parts)=>el("div",{class:"link-section"},...parts);
const actions=(...parts)=>el("div",{class:"link-actions"},...parts);
const group=(...parts)=>el("div",{class:"link-group"},...parts);
const stat=(name,value)=>el("div",{class:"link-value"},el("small",{},name),el("strong",{},value??"—"));
const choices=items=>Object.fromEntries(items.map(k=>[k,k]));
const identifier=link=>"service:"+link.source+":"+link.id;
function drawer(ctx,title,...contents){
 const dialog=modal(title,...contents);
 dialog.classList.add("link-studio");
 ctx.signal.addEventListener("abort",()=>dialog.close(),{once:true});
 return dialog;
}
function sourceID(ctx,link) {
 return ctx.a.services.find(s=>s.name===link.source)?.id;
}
function chip(value,on) {
 return el("span",{class:"link-chip"+(on?" enabled":"")},value);
}
function record(link) {
 return group(row(stat("Source",link.source+"."+link.sourceModule),stat("Trigger",link.trigger)),
   row(stat("Target",link.target+"."+link.targetModule),stat("Protocol",protocols[link.protocol])),
   row(stat("Collection","POST "+link.path),stat("Permission",link.permission)),
   ...(link.topic?[row(stat(link.protocol==="queue"?"Queue":"Topic",link.topic),stat("Version",link.version))]:[]));
}
function generationReview(ctx, link, previous) {
  const changes=contractChanges(previous,link);
  const change = previous?.enabled && !link.enabled ? "Disable delivery" :
    link.enabled && !previous?.enabled ? "Enable delivery" : link.enabled ? "Keep delivery enabled" : "Keep delivery disabled";
  const version = previous && previous.version !== link.version ?
    "v" + previous.version + " → v" + link.version : "v" + link.version;
  function owner(name, role) {
    const index = ctx.services.findIndex(service => service.name === name);
    const service = ctx.services[index];
    if (!service) throw Error("Select an existing service for each end of the contract.");
    const port = service.port ?? (ctx.save ? null : firstServicePort + index);
    const files = [...integrationDocuments.map(key => key + ".json"), ...integrationTemplates(service.runtime, name===link.source||ctx.a.integrations.some(other=>other.id!==link.id&&other.source===name))];
    return section(
      row(stat(role, name), stat(service.runtime === "go" ? "Go" : "Node.js", port ? "Suggested port " + port : "See services.json")),
      stat("Generated directory", "services/" + name + "/integrations/"),
      text(files.join(" · ")),
    );
  }
  return section(
    el("h3", {}, "Generation review"),
    group(
      row(stat("Delivery change", change), stat("Contract", link.id + " · " + version)),
      owner(link.source, "Sender"),
      owner(link.target, link.externalWebhook?"Contract owner":"Receiver"),
    ),
    ...(changes.length?[group(
      section(el("strong",{},"Compatibility changes"),
        text("Check clients that use the previous contract before enabling this revision.")),
      el("ul",{role:"list","aria-label":"Compatibility changes",class:"contract-findings"},
        ...changes.map(message=>el("li",{},message)))
    )]:[]),
    text("Review project.kimepop.json and both service contracts together. " +
      (previous && previous.version !== link.version ? "Coordinate the upgrade with both owners and reconcile pending deliveries first. " : "") +
      (link.enabled ? "A retry uses the original delivery ID." : "The disabled contract stays in the project.")),
  );
}
function mappingSummary(link) {
 return group(...link.mappings.map(m=>row(stat(m.type+" · "+(m.required?"Required":"Optional"),m.from),stat(fieldTransforms[m.transform],"→ "+m.to))));
}
function simulation(ctx,link) {
 const data=el("textarea",{"aria-label":"Source JSON",autocomplete:"off",spellcheck:"false",rows:6,maxlength:65536,placeholder:"{}"});
 const output=el("pre",{tabindex:0});
 const error=el("p",{role:"alert"});
 const result=el("div",{class:"link-section"});
 const run=button("Run simulation","arrow",()=>{
   try{
     output.textContent=JSON.stringify(simulate(link,data.value),null,2);
     error.textContent="";
     result.replaceChildren(el("h3",{},"Mapped body"),output,text("Simulation only. Delivery, authorization and database validation have not run."));
     output.focus();
   }catch(e){
     error.textContent=e.message;
     data.focus();
   }
 },"primary");
 const dialog=drawer(ctx,"Test mapping",el("div",{class:"body"},text(titleOf(link)),mappingSummary(link),
   text("Enter synthetic values only. The browser checks the mapping locally. No values are saved or sent."),
   label("Source JSON",data),error,result),el("footer",{},run));
 data.oninput=()=>{result.replaceChildren();error.textContent=""};
 dialog.addEventListener("close",()=>{data.value="";output.textContent=""},{once:true});
 data.focus();
}

function transitionOptions(source) {
 return Object.entries(source?.behavior?.transitions||{}).flatMap(([from,targets])=>
   targets.filter(to=>to!==from).map(to=>[from,to]));
}
function changeEditor(ctx,source="",target="",previous,scope) {
 const a=ctx.a;
 const link=previous?structuredClone(previous):connection(ctx,source,target);
 if(scope&&!previous)Object.assign(link,structuredClone(scope));
 const original=JSON.stringify(link);
 const form=el("form",{novalidate:""});
 const d=drawer(ctx,previous?"Edit integration":"New integration",form);
 const heading=el("h3",{tabindex:-1});
 const controls=el("div",{class:"link-page"});
 const error=el("p",{role:"alert",id:"link-"+crypto.randomUUID(),tabindex:-1});
 const body=el("div",{class:"body"},heading,controls,error);
 const footer=el("footer",{});
 form.append(body,footer);
 const leave=guardDialog(d,()=>"the integration from "+(link.source||"this project"),()=>JSON.stringify(link)!==original);
 const titles=["Choose endpoints","Map fields","Delivery policy","Review integration"];
 const next=["Map fields","Delivery policy","Review integration","Save integration"];
 const originalMappings=new Map(link.mappings.map(m=>[m.to,m]));
 let step=0,imported=null;
 const fields=new Map();
 function clear(){
   error.textContent="";
   form.querySelectorAll("[aria-invalid]").forEach(n=>{
     n.removeAttribute("aria-invalid");n.removeAttribute("aria-describedby");
   });
 }
 function warn(message,focus){
   error.textContent=message;
   if(focus){
     focus.setAttribute("aria-invalid","true");
     focus.setAttribute("aria-describedby",error.id);
   }
   (focus||error).focus();
   error.scrollIntoView({block:"nearest"});
 }
 function box(key,name,max=120,numeric=false){
   const value=input(String(link[key]),{maxlength:max,...(numeric?{inputmode:"numeric"}:{})});
   value.oninput=()=>{
     clear();
     link[key]=numeric ? (/^\d+$/.test(value.value)?Number(value.value):value.value) : value.value.trim();
   };
   fields.set(key,value);
   return label(name,value);
 }
 function pick(key,name,list,changed){
   const menu=picker(name,list,link[key],value=>{
     clear();
     if(link[key]===value)return;
     link[key]=value;
     changed?.(value);
     choicesPage();
     fields.get(key)?.focus();
   });
   fields.set(key,menu);
   return label(name,menu);
 }
 function chooseOwner(side){
   const names=a.services.filter(s=>!s.archived&&endpoints(ctx,s.name,side).length&&s.name!==link[side==="source"?"target":"source"]);
   const list=Object.fromEntries(names.map(s=>[s.name,s.label===s.name?s.name:s.label+" · "+s.name]));
   const key=side+"Module";
   function changed(){
     link.mappings=[];
     delete link.compensates;delete link.synchronize;
     const m=endpoint(ctx,link,side);
     if(side==="target")Object.assign(link,destination(m,ctx));
     else {delete link.afterDelivery;delete link.transition;link.trigger=triggers(m)[0]||"";}
   }
   const title=side==="source"?"Source":"Target";
   return row(
     pick(side,title+" service",{"":"Choose service",...list},value=>{
       link[key]=endpoints(ctx,value,side)[0]?.name||"";
       changed();
     }),
     pick(key,title+" module",choices(endpoints(ctx,link[side],side).map(m=>m.name)),changed)
   );
 }
 function chooseTransition(source){
   const list={any:"Any completed transition"};
   const edges=transitionOptions(source);
   let selected="any";
   for(const [index,[from,to]] of edges.entries()){
     const key="edge"+index;
     list[key]=from+" → "+to;
     if(link.transition?.[0]===from && link.transition[1]===to)selected=key;
   }
   if(link.transition && selected==="any"){
     selected="missing";
     list.missing="Unavailable · "+link.transition.join(" → ");
   }
   const title="When status changes";
   const menu=picker(title,list,selected,key=>{
     clear();
     delete link.compensates;
     if(key==="any")delete link.transition;
     else if(key!=="missing")link.transition=edges[Number(key.slice(4))];
     choicesPage();
     fields.get("transition").focus();
   });
   fields.set("transition",menu);
   return label(title,menu);
 }
 function choicesPage(){
   if(imported){
     controls.replaceChildren(record(link),section(
       box("version","Contract version",6,true),
       text("OpenAPI request · Only the selected request fields are available for mapping."),
       button("Edit manually",null,()=>{
         imported=null;
         render();
         fields.get("path").focus();
       })));
     return;
   }
   const source=endpoint(ctx,link,"source");
   const target=endpoint(ctx,link,"target");
   const commands=[link.source,link.target].every(name=>ctx.services.find(s=>s.name===name)?.runtime==="go");
   const options=triggers(source).filter(key=>commands||!key.startsWith("action:"));
   const trigger=pick("trigger","Trigger",Object.fromEntries(options.map(key=>[key,key.replace(/^action:/,"Command · ")])),()=>{delete link.synchronize;delete link.compensates;delete link.afterDelivery;delete link.transition});
   const protocol=pick("protocol","Protocol",protocols,v=>{if(v==="rest"){delete link.afterDelivery;delete link.deliverAt;}if(v!=="rest")delete link.receiptField;if(v!=="webhook")delete link.externalWebhook;if(v!=="event"){delete link.ordered;delete link.synchronize;}if(v!=="event"&&v!=="queue")link.topic=""});
   const effects=link.transition?a.integrations.filter(l=>!l.compensates&&l.id!==link.id&&l.source===link.source&&
     l.sourceModule===link.sourceModule&&l.target===link.target&&l.transition?.[0]===link.transition[1]):[];
   function compensation(){
     const options={"":"No compensation"};
     for(const l of effects)options[l.id+"@"+l.version]=l.id+" · v"+l.version;
     if(link.compensates && !Object.hasOwn(options,link.compensates))options[link.compensates]="Unavailable · "+link.compensates;
     return group(section(label("Compensates",picker("Compensates",options,link.compensates||"",v=>{
       if(v)link.compensates=v;else delete link.compensates;
       clear();
     })),text("A reversal requires the original delivery to be confirmed for this record. Match its fields and values. The receiver gets a separate entry when this transition completes.")));
   }
   const incoming=a.integrations.filter(l=>l.target===link.source&&l.targetModule===link.sourceModule&&!l.externalWebhook&&!l.afterDelivery);
   function createTrigger(){
     const options={"":"Local create"};
     for(const l of incoming)options[l.id+"@"+l.version]=l.id+" · v"+l.version;
     if(link.afterDelivery && !Object.hasOwn(options,link.afterDelivery))options[link.afterDelivery]="Unavailable · "+link.afterDelivery;
     return group(section(label("Create trigger",picker("Create trigger",options,link.afterDelivery||"",v=>{
       if(v)link.afterDelivery=v;else delete link.afterDelivery;
       clear();choicesPage();
       controls.querySelector('[aria-label^="Create trigger"]')?.focus();
     })),text("Choose one incoming contract to send only after that delivery creates a record. Local creates and duplicate deliveries then send nothing.")));
   }
   const path=box("path","Collection path",512);
   fields.get("path").disabled=!target;
   const version=box("version","Contract version",6,true);
   const correction=previous&&link.target===previous.target&&legacyCreateCorrection(target,link);
   controls.replaceChildren(
     ...(scope ? [
       group(row(stat("Source",scope.source+"."+scope.sourceModule),
         stat("When status changes",scope.transition?.join(" → ") || "Any completed transition"))),
       chooseOwner("target"),protocol,
     ] : [chooseOwner("source"),chooseOwner("target"),row(trigger,protocol),
       ...(link.trigger==="changeStatus"&&(source?.behavior?.transitions||link.transition)?[chooseTransition(source)]:[])]),
     ...(link.protocol==="event"?[box("topic","Event topic")]:[]),
     ...(link.protocol==="webhook"?[group(section(
       label("Webhook receiver",picker("Webhook receiver",{generated:"Generated service",external:"External system"},link.externalWebhook?"external":"generated",v=>{
         if(v==="external")link.externalWebhook=true;else delete link.externalWebhook;
         clear();
       })),text("For an external system, the target module defines the request shape. Bind a dedicated origin and credentials on the sender. The generated target will reject this machine identity.")))]:[]),
     ...(link.protocol==="queue"?[box("topic","Queue name"),text("The sender stores messages in its database. One receiving contract handles this queue. Failed messages stay available for review and replay.")]:[]),
     ...(effects.length||link.compensates?[compensation()]:[]),
     ...(commands&&link.trigger==="create"&&link.protocol==="event"&&!link.afterDelivery?[group(section(
       checkbox("Synchronize creates and updates",!!link.synchronize,v=>{
         if(v){link.synchronize=true;link.ordered=true;link.mappings=link.mappings.filter(m=>!["sourceStream","sourceSequence"].includes(m.to));}
         else {delete link.synchronize;delete link.ordered;}
         clear();choicesPage();
         controls.querySelector('input[type="checkbox"]')?.focus();
       },true),
       text("The receiver keeps a snapshot for every create and update. Add sourceStream (string) and sourceSequence (integer) to its module. Deletes stay local.")))]:[]),
     ...(!link.synchronize&&link.trigger==="create"&&link.protocol!=="rest"&&(incoming.length||link.afterDelivery)?[createTrigger()]:[]),
     row(path,version),
     text("The target creates one record per delivery. Use its configured API prefix. Changing a module clears its draft mappings."),
     ...(target?[row(stat(correction?"Saved permission":"Permission",link.permission),stat("Authentication",link.clientCredentials?"OAuth client credentials":"Service bearer token"))]:[]));
   if(source&&target&&link.protocol==="rest"&&!correction){
     controls.append(actions(button("Import OpenAPI","folder",()=>{
       openAPIReview(d,ctx,link,(shape,proposed)=>{
         imported=shape;
         Object.assign(link,proposed);
         step=1;
         render();
       });
     })));
   }
   if(correction){
     const apply=button("Update draft permission",null,()=>{
       clear();
       link.permission=correction;
       if(link.version===previous.version)link.version++;
       choicesPage();
       fields.get("version").focus();
     });
     fields.set("permission",apply);
     controls.append(stat("Required permission",correction),
       text("This link uses an older default. Update the permission and review the new contract version before saving. Roles stay unchanged."),
       apply);
   }
 }
 function mustMap(field){
   return requiredField(field)||!!imported?.fields.some(f=>f.name===field.name&&f.required);
 }
 function mapsPage(refocus){
   const from=fieldsFor(ctx,link,"source");
   const names=imported&&new Set(imported.fields.map(f=>f.name));
   const targets=fieldsFor(ctx,link,"target").filter(f=>!names||names.has(f.name));
   const mapped=new Map(link.mappings.map(m=>[m.to,m]));
   const list=group();
   const blocked=endpoint(ctx,link,"target").fields.filter(f=>requiredField(f)&&f.type!=="sequence"&&!targets.includes(f));
   const errorNote=blocked.length?text("Required fields that cannot be mapped here · "+blocked.map(f=>f.name).join(", ")):null;
   const sync=()=>{
     link.mappings=targets.map(f=>mapped.get(f.name)).filter(Boolean);
     clear();mapsPage();
   };
   controls.replaceChildren(text("Choose a source for each target. Only public fields with the same scalar type can be mapped."),...(errorNote?[errorNote]:[]),list);
   if(!targets.length)list.append(row(text("No public scalar target fields are available.")));
   for(const target of targets) {
     const key=target.name,m=mapped.get(key);
     if(link.synchronize&&["sourceStream","sourceSequence"].includes(key)){
       list.append(row(stat(key,key==="sourceStream"?"Source record stream":"Snapshot sequence"),stat("Source","Ordered event header")));
       continue;
     }
     const cols=from.filter(f=>f.type===target.type);
     const source=picker("Source for "+key,{"":cols.length?"Unmapped":"No matching field",...choices(cols.map(f=>f.name))},m?.from||"",v=>{
       if(v)mapped.set(key,{from:v,to:key,type:target.type,required:mustMap(target)||!!originalMappings.get(key)?.required,transform:m?.transform||"copy"});
       else mapped.delete(key);
       sync();fields.get("map."+key).focus();
     });
     fields.set("map."+key,source);
     const transform=picker("Transform "+key,!target.receiverParent&&["string","text"].includes(target.type)?fieldTransforms:{copy:"Copy"},m?.transform||"copy",v=>{
       m.transform=v;sync();fields.get("transform."+key).focus();
     });
     transform.disabled=target.receiverParent||!m||!["string","text"].includes(target.type);
     fields.set("transform."+key,transform);
     list.append(section(row(el("strong",{},key),chip((target.receiverParent?"Parent ID":target.type)+" · "+(mustMap(target)?"Required":"Optional"),!!m)),
       row(label("Source",source),label("Transform",transform))));
   }
   if(refocus)fields.get("map."+refocus)?.focus();
 }
 const intervals={immediate:"After commit",minute:"Every minute",hour:"Hourly",daily:"Daily"};
 const interval=()=>link.deliverAt===undefined?"immediate":["minute","hour"].includes(link.deliverAt)?link.deliverAt:"daily";
 let dailyTime=interval()==="daily"?link.deliverAt:"";
 function setDaily(){
   // A clock value must never select an interval by matching its key.
   link.deliverAt=["minute","hour"].includes(dailyTime)?"":dailyTime;
 }
 function schedule(){
   const cadence=picker("First delivery",intervals,interval(),key=>{
     clear();
     if(key==="immediate")delete link.deliverAt;
     else if(key==="daily")setDaily();
     else link.deliverAt=key;
     policyPage();
     fields.get(key==="daily"?"deliverAt":"cadence").focus();
   });
   fields.set("cadence",cadence);
   const choice=label("First delivery",cadence);
   const clock=input(dailyTime,{maxlength:5,placeholder:"HH:MM",autocomplete:"off"});
   clock.oninput=()=>{
     clear();
     dailyTime=clock.value.trim();
     setDaily();
   };
   if(interval()==="daily")fields.set("deliverAt",clock);
   else fields.delete("deliverAt");
   return group(section(interval()==="daily"?row(choice,label("Time (UTC)",clock)):choice,
     text("Each change queues one delivery. Scheduled deliveries wait for the next UTC boundary. Retries use the delay below.")));
 }
 function policyPage(){
   const receipt=input(link.receiptField||"",{maxlength:63,placeholder:"Optional"});
   receipt.oninput=()=>{
     clear();
     if(receipt.value.trim()) link.receiptField=receipt.value.trim();
     else delete link.receiptField;
   };
   fields.set("receiptField",receipt);
   controls.replaceChildren(
     ...(link.protocol==="rest"
       ?[group(section(label("Receipt field",receipt),text("Name the verified delivery ID in the typed response. The client also reports HTTP status and whether this was a duplicate. The provider’s record stays private.")))]:[]),
     ...(link.protocol==="rest"?[]:[schedule()]),
     label("Sender authentication",picker("Sender authentication",{bearer:"Service bearer token",oauth:"OAuth client credentials"},link.clientCredentials?"oauth":"bearer",value=>{
       if(value==="oauth")link.clientCredentials=true;else delete link.clientCredentials;
       clear();
     })),
     row(box("tenant","Tenant"),box("organization","Organization")),
     row(box("timeoutMs","Timeout (ms)",5,true),box("retries","Retries",2,true)),
     row(box("backoffMs","Retry delay (ms)",5,true),box("breakerThreshold","Circuit failure threshold",4,true)),
     row(box("cooldownMs","Circuit cooldown (ms)",7,true),stat("Failure handling","Dead-letter queue")),
     ...(!link.synchronize&&link.protocol==="event"&&[link.source,link.target].every(name=>ctx.services.find(s=>s.name===name)?.runtime==="go")
       ?[group(section(checkbox("Keep events in record order",!!link.ordered,v=>{if(v)link.ordered=true;else delete link.ordered;clear()},true),
       text("The subscriber waits for missing events from the same record. Other records continue. Recover an earlier failed delivery before replaying later ones.")))]:[]),
     group(section(checkbox("Keep delivery receipts",!!link.auditReceipts,v=>{
       if(v)link.auditReceipts=true;else delete link.auditReceipts;
       clear();
     },true),text("Keep confirmed delivery IDs, change and trace IDs, time, attempts and HTTP status in the sender’s database. Receipts exclude business fields and do not expire automatically."))),
     group(section(checkbox("Enable delivery",link.enabled,v=>{link.enabled=v;clear()},true),
       text("Disabled by default. The sender commits its outbox with the record. Failed deliveries retry with the same ID. The target checks identity, tenant and permission independently."))),
     text("A blank tenant uses the default tenant. Blank organization requires no organization claim. Configure credentials in the service environment."));
 }
 function reviewPage(){
   const key=(link.externalWebhook?"KIMEPOP_EXTERNAL_":"KIMEPOP_LINK_")+link.id.toUpperCase().replaceAll("-","_");
   const graph=topology(a);
   const cycle=graph.path(a.services.find(s=>s.name===link.target).id,sourceID(ctx,link));
   controls.replaceChildren(
     row(chip(link.enabled?"Delivery enabled":"Delivery disabled",link.enabled),chip("Version "+link.version,false)),
     ...(imported?[text("OpenAPI request · Only the reviewed integration is saved. The source file remains on your device.")]:[]),
     record(link),el("h3",{},link.mappings.length===1?"1 field mapping":link.mappings.length+" field mappings"),
     mappingSummary(link),button("Test mapping","arrow",()=>simulation(ctx,link)),
     group(row(stat("Tenant",link.tenant||"default"),stat("Organization",link.organization||"None")),
     row(stat("Timeout",link.timeoutMs+" ms"),stat("Retries",link.retries+" · "+link.backoffMs+" ms delay")),
     row(stat("Circuit opens after",link.breakerThreshold+" failures"),stat("Cooldown",link.cooldownMs+" ms"))),
     ...(cycle?[text("This path can form a delivery cycle. Review the trigger and downstream actions before enabling it.")]:[]),
     ...(link.compensates?[stat("Compensates",link.compensates)]:[]),
     ...(link.afterDelivery?[stat("After receiving",link.afterDelivery)]:[]),
     ...(link.transition?[stat("When status changes",link.transition.join(" → "))]:[]),
     ...(link.deliverAt?[stat("First delivery",interval()==="daily"?"Daily at "+link.deliverAt+" UTC":intervals[interval()]+" · UTC")]:[]),
     ...(link.receiptField?[stat("Response mapping","X-Kimepop-Receipt → "+link.receiptField+" · status · duplicate")]:[]),
     ...(link.auditReceipts?[stat("Delivery audit","Keep confirmed receipts on the sender")]:[]),
     ...(link.externalWebhook?[stat("Webhook receiver","External system · requires a matching delivery receipt")]:[]),
     ...(link.synchronize?[stat("Versioned snapshots","Creates and updates · sourceStream and sourceSequence")]:[]),
     ...(link.ordered?[stat("Event order","Per record · replay missing events first")]:[]),
     generationReview(ctx, link, previous),
     stat("Service identity",identifier(link)),stat("Sender authentication",link.clientCredentials?"OAuth client credentials":"Service bearer token"),
     text("Set "+key+"_ORIGIN and "+(link.clientCredentials?key+"_TOKEN_URL, "+key+"_CLIENT_ID, "+key+"_CLIENT_SECRET (optional "+key+"_TOKEN_CA_FILE)":key+"_TOKEN")+" in the sender's environment. Never put credentials in the design."),
     text(ctx.save?"Save to the architecture draft. Review the generated files before applying changes.":"Save to the design, then generate the project to build both clients and contracts."),
     text("This action does not grant permissions or send a request."));
 }
 const pages=[choicesPage,mapsPage,policyPage,reviewPage];
 function render(){
   clear();
   fields.clear();
   heading.textContent=(step+1)+" of 4 · "+titles[step];
   pages[step]();
   footer.replaceChildren(button("Cancel",null,()=>leave()),step?button("Back",null,()=>{step--;render()}):"",
     el("button",{type:"submit",class:"primary"},next[step]));
   body.scrollTop=0;
   heading.focus({preventScroll:true});
 }
 form.onsubmit=e=>{
   e.preventDefault();clear();
   try{
     if(ctx.signal.aborted||!d.open)return;
     if(scope&&(scope.source!==link.source||scope.sourceModule!==link.sourceModule||
       link.trigger!=="changeStatus"||JSON.stringify(link.transition)!==JSON.stringify(scope.transition)))
       throw Error("The source transition changed. Reopen this delivery.");
     if(step===0){
       checkEndpoints(ctx,link);
       if(!Number.isInteger(link.version)||link.version<1||link.version>999999){
         warn("Use a contract version from 1 to 999999.",fields.get("version"));
         return;
       }
     }
     if(step>=1&&imported) checkRequestMappings(imported,link);
     if(step===1) checkMap(ctx,link);
     const result=step>=2?checkedProject(ctx,link,previous?.id):null;
     if(step<3){step++;render();return}
     ctx.update(result,sourceID(ctx,link),link.id);
     d.close();
     notify("Integration saved to the design.");
   }catch(e){
     let focus=[...fields.entries()].find(([key])=>e.message.includes(key))?.[1];
     if(step===0)focus=(/permission/.test(e.message)&&fields.get("permission"))||
       fields.get(!link.source?"source":!link.target?"target":["queue","event"].includes(link.protocol)&&!link.topic?"topic":link.trigger?"path":"trigger");
     if(step===1)focus=fields.get("map."+fieldsFor(ctx,link,"target").find(f=>mustMap(f)&&!link.mappings.some(m=>m.to===f.name))?.name);
     if(step===2 && /UTC/.test(e.message))focus=fields.get("deliverAt");
     if(step===2 && /receipt field/i.test(e.message))focus=fields.get("receiptField");
     if(step===2 && /version/.test(e.message)){step=0;render();focus=fields.get("version")}
     warn(e.message,focus);
   }
 };
 render();
}

// Only the managed service can report deliveries. A draft has neither a server
// nor receipts. Keep lookup IDs local to this tab and never persist a payload.
function activity(ctx, link, trigger) {
 // Keep the exact filtered row as the return point even on browsers that
 // do not focus a pointer-activated button before showing a dialog.
 if(trigger)trigger.focus({preventScroll:true});
 const key=["kimepop.replay",ctx.a.project.id,sourceID(ctx,link),link.id].join(".");
 const monitors=el("div",{class:"link-section",role:"status","aria-atomic":"true"});
 const probe=button("Check services","server",checkServices);
 const watch=button("Watch services","refresh",()=>setWatch(!watching));
 watch.setAttribute("aria-pressed","false");
 const cadence=el("p",{class:"link-note",hidden:true,role:"status"});
 const probes=actions(probe,watch);
 probes.classList.add("trace-actions");
 const heading=section(row(el("strong",{},titleOf(link)),chip(protocols[link.protocol],false)),
   text(link.id+" · v"+link.version),probes,cadence,monitors);
 const response=section(),receipt=section();
 const refresh=button("Refresh activity","refresh",load);
 const body=el("div",{class:"body"},heading,receipt,response);
 const dialog=drawer(ctx,"Delivery activity",body,el("footer",{},refresh));
 dialog.classList.add("delivery-activity");
 if(trigger)dialog.addEventListener("close",()=>{
   // The list may have reflowed while covered by the activity drawer.
   if(!ctx.signal.aborted&&trigger.isConnected&&trigger===document.activeElement)
     trigger.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"});
 },{once:true});
 const active=()=>dialog.open&&!ctx.signal.aborted;
 const request=(action,entry={})=>ctx.operate(link.source,{action,...entry});
 const status=s=>s?"HTTP "+s:"No HTTP response";
 const stamp=t=>el("time",{datetime:t},new Date(t).toLocaleString());
 const problem=(message)=>el("p",{role:"alert"},message);
 const lookupAvailable=()=>{try{return sessionStorage.getItem(key)||""}catch{return null}};
 const item=(title,...bits)=>section(el("h3",{},title),...bits);
 let ticket=0;
 let busy=false;
 let pending=lookupAvailable();
 // The console allows only one operation at a time. Serialize monitor
 // probes from this snapshot, never writes or independently paged queues.
 let reads=Promise.resolve();
 function observe(seq,name,action="integrationStatus"){
   const result=reads.then(()=>{
     if(seq!==ticket||busy||!active())throw Error("Activity changed.");
     return ctx.operate(name,{action});
   });
   reads=result.catch(()=>{});
   return result;
 }
 // Poll only while the user is watching this saved binding. Keep a
 // bounded session window, never store service health in the design.
 let watching=false,timer,epoch=0;
 const samples=[];
 function schedule(){
   clearTimeout(timer);
   if(!watching||!active())return;
   timer=setTimeout(()=>{
     if(document.hidden||busy||probe.hasAttribute("aria-busy"))schedule();
     else checkServices();
   },15000);
 }
 function setWatch(on){
   watching=on;
   clearTimeout(timer);
   const label=on?"Stop watching":"Watch services";
   watch.querySelector("span").textContent=label;
   watch.setAttribute("aria-label",label);
   watch.setAttribute("aria-pressed",String(on));
   cadence.textContent=on?"Checking every 15 seconds while this tab is visible.":"";
   cadence.hidden=!on;
   if(on){
     if(busy||probe.hasAttribute("aria-busy"))schedule();
     else checkServices();
   }else epoch++;
 }
 dialog.addEventListener("close",()=>setWatch(false),{once:true});
 async function checkServices(){
   if(!active()||busy||probe.hasAttribute("aria-busy"))return;
   const seq=ticket,check=++epoch;
   const current=()=>active()&&seq===ticket&&epoch===check;
   clearTimeout(timer);
   probe.setAttribute("aria-busy","true");
   probe.setAttribute("aria-disabled","true");
   monitors.replaceChildren(text("Checking monitors and database readiness…"));
   const read=async name=>{
     try{
       const data=await observe(seq,name,"integrationHealth");
       if(data.service===name&&data.integrations.some(item=>
         item.id===link.id&&item.version===link.version&&item.enabled===link.enabled))return data;
     }catch{/* The managed service or saved version could not be confirmed. */}
     return null;
   };
   try{
     const source=await read(link.source);
     if(!current())return;
     const target=await read(link.target);
     if(!current())return;
     samples.push([source?.readiness,target?.readiness]);
     if(samples.length>20)samples.shift();
     const label=source&&target?"Both monitors responded":source?"Receiver did not respond":
       target?"Source did not respond":"Neither monitor responded";
     const summary=(name,result,i)=>{
       const count=samples.filter(s=>s[i]==="ready").length;
       const ready={ready:"Database ready",failed:"Readiness check failed",legacy:"Legacy health only"};
       return section(row(stat(name,result?"Reachable":"Unconfirmed"),
         stat("Readiness",ready[result?.readiness]||"Readiness unknown")),
         text("Ready on "+count+" of "+samples.length+(samples.length===1?" check":" checks")));
     };
     monitors.replaceChildren(el("strong",{},label),group(summary(link.source,source,0),summary(link.target,target,1)),
       text("Checked ",stamp(new Date().toISOString()),". Counts include up to 20 checks in this drawer. ",
         source&&target?"No delivery was sent.":"Check each local service and its saved contract version."));
   }finally{
     probe.removeAttribute("aria-busy");
     probe.removeAttribute("aria-disabled");
     if(!current()&&active()&&epoch!==check)monitors.replaceChildren(text("Check services to refresh readiness."));
     schedule();
   }
 }
 function unknown(message){
   const inspect=button("Check status","refresh",()=>resolve(pending),"primary");
   receipt.replaceChildren(item("Outcome unknown",problem(message),inspect));
   if(active())inspect.focus();
 }
 async function resolve(id,entry){
   if(!id||busy||!active())return;
   busy=true;
   refresh.disabled=true;
   ticket++;
   monitors.replaceChildren();
   receipt.replaceChildren(el("p",{role:"status"},entry?"Queueing replay…":"Checking status…"));
   if(entry)response.replaceChildren();
   try{
     const res=entry?await request("redriveIntegration",{id,...entry,confirmed:true}):await request("integrationReceipt",{id});
     if(!active())return;
     if(res.status!=="queued"||res.requestId!==id||res.id!==link.id||
       (entry&&(res.deliveryId!==entry.deliveryId||res.attempts!==entry.attempts))){
       unknown("The service has not confirmed this replay. Check status before another attempt.");
       return;
     }
     if(lookupAvailable()===id)sessionStorage.removeItem(key);
     pending=lookupAvailable();
     receipt.replaceChildren(item("Replay queued",el("p",{role:"status"},"The service accepted 1 replay. Delivery is still unconfirmed."),
       group(stat("Delivery ID",res.deliveryId),row(stat("Previous attempts",res.attempts),stat("Accepted",stamp(res.at))))));
     body.scrollTop=0;
   }catch(e){
     if(!active())return;
     if(entry&&[400,403,409,422].includes(e.httpStatus)){
       try{if(lookupAvailable()===id)sessionStorage.removeItem(key)}catch{}
       pending=lookupAvailable();
       receipt.replaceChildren(problem(e.message+" Refresh activity to check the latest attempt."));
     }else unknown("Could not confirm the replay. Check the running service, then check status.");
   }finally{
     busy=false;
     refresh.disabled=false;
   }
   if(active())await load();
 }
 function confirmReplay(dead) {
   const preview=modal("Replay 1 failed delivery?",el("div",{class:"body"},
     el("strong",{},titleOf(link)),text("Requeue 1 message from "+link.source+" for "+link.target+". If the target accepts it, the service may create 1 "+link.targetModule+" record."),
     group(stat("Integration",link.id),stat("Delivery ID",dead.deliveryId),row(stat("Attempts",dead.attempts),stat("Last result",status(dead.status))))));
   preview.classList.add("link-confirm");
   const cancel=button("Cancel",null,()=>preview.close());
   const confirm=button("Queue 1 delivery",null,()=>{
     if(!active()||busy)return;
     const id=crypto.randomUUID();
     try{
       if(lookupAvailable()!=="")throw Error();
       sessionStorage.setItem(key,id);
     }catch{
       preview.close();
       receipt.replaceChildren(problem("A replay may be pending or tab storage is unavailable. Reopen activity to check."));
       return;
     }
     pending=id;
     preview.close();
     resolve(id,{linkId:link.id,attempts:dead.attempts,deliveryId:dead.deliveryId});
   },"primary");
   preview.append(el("footer",{},cancel,confirm));
   dialog.addEventListener("close",()=>preview.close(),{once:true});
   cancel.focus();
 }
 function openTrace(tr,seq,trigger){
   if(seq!==ticket||!active()||busy)return;
   trigger.focus({preventScroll:true});
   const progress=el("p",{class:"link-note",role:"status"});
   const list=group();
   const body=el("div",{class:"body"},row(stat("Source",link.source+"."+link.sourceModule),
     stat("Operation",link.trigger)),stat("Trace ID",tr.traceId),progress,list,
     text(tr.eventGroup
       ? "These recent attempts belong to one saved change. Each confirmation matches the receiving service’s record of that attempt."
       : "This service did not record a change ID. A shared trace can include several changes. Check the destination record before retrying."));
   const reload=button("Refresh trace","refresh",read);
   const panel=drawer(ctx,"Delivery trace",body,el("footer",{},reload));
   panel.classList.add("delivery-activity");
   const current=()=>active()&&panel.open&&seq===ticket;
   const close=()=>panel.close();
   dialog.addEventListener("close",close,{once:true});
   panel.addEventListener("close",()=>{
     dialog.removeEventListener("close",close);
     if(seq===ticket&&active()&&trigger.isConnected)trigger.focus();
   },{once:true});
   async function read(){
     if(!current()||reload.hasAttribute("aria-busy"))return;
     reload.setAttribute("aria-busy","true");
     reload.setAttribute("aria-disabled","true");
     list.replaceChildren();
     progress.textContent="Reading attempts from "+link.source+"…";
     try{
       const data=await observe(seq,link.source);
       if(!current())return;
       let rows;
       try {rows=traceAttempts(ctx.a.integrations,link,tr,data)}
       catch(error){progress.textContent=error.message;return}
       const receivers=new Map();
       let confirmed=0;
       for(const {link:peer,attempt} of rows){
         if(!current())return;
         if(!peer.externalWebhook&&!receivers.has(peer.target)){
           progress.textContent="Checking "+peer.target+"…";
           receivers.set(peer.target,await observe(seq,peer.target).catch(()=>null));
         }
         if(!current())return;
         let message=peer.externalWebhook?"External receiver · check sender audit":"Receiver unavailable",span;
         try{
           span=deliveryReceipt(peer,attempt,receivers.get(peer.target));
           message=span?"Write confirmed":"Receipt unconfirmed";
         }catch{/* An unavailable or mismatched receiver cannot attest to this attempt. */}
         if(span)confirmed++;
         list.append(section(row(el("strong",{},peer.target+"."+peer.targetModule),chip(message,!!span)),
           text(peer.id+" · v"+peer.version+" · "+(peer.transition?.join(" → ")||peer.trigger)),
           row(stat("Attempt "+attempt.attempt,status(attempt.status)),stat("Sent",stamp(attempt.at))),
           stat("Sender span ID",attempt.spanId),
           ...(span?[stat("Receiver span ID",span.spanId),stat("Committed",stamp(span.at))]:[])));
       }
       progress.textContent=confirmed+" of "+rows.length+" attempts confirmed";
     }catch{
       if(current())progress.textContent="Could not read "+link.source+". Check the service and refresh the trace.";
     }finally{
       reload.removeAttribute("aria-busy");
       reload.removeAttribute("aria-disabled");
     }
   }
   read();
 }
 function attemptRow(tr,seq){
   const copy=button("Copy trace ID","copy",async()=>{
     try{await navigator.clipboard.writeText(tr.traceId);notify("Trace ID copied.")}catch{notify("Copy the trace ID shown here.")}
   });
   const result=el("div",{class:"link-section receiver-result",role:"status","aria-atomic":"true"});
   const check=button("Check receiver","search",async()=>{
     const current=()=>seq===ticket&&active()&&result.isConnected;
     if(!current()||check.hasAttribute("aria-busy"))return;
     check.setAttribute("aria-busy","true");
     check.setAttribute("aria-disabled","true");
     result.replaceChildren(text("Checking "+link.target+"…"));
     try{
       const receiver=await observe(seq,link.target);
       if(!current())return;
       const span=deliveryReceipt(link,tr,receiver);
       if(span){
         result.replaceChildren(el("strong",{},"Receiver confirmed"),
           text(link.target+" committed this attempt on ",stamp(span.at),"."),
           stat("Receiver span ID",span.spanId));
       }else{
         result.replaceChildren(el("strong",{},"Receipt unconfirmed"),
           text("No unique match in "+link.target+"’s recent activity. Older services and earlier retries may have no matching span. Check the destination record before replaying."));
       }
     }catch{
       if(current())result.replaceChildren(el("strong",{},"Receiver unavailable"),
         text("Check that "+link.target+" is running with the saved version of this integration. No delivery was sent."));
     }finally{
       check.removeAttribute("aria-busy");
       check.removeAttribute("aria-disabled");
     }
   });
   const trace=button("Trace deliveries","workflow",()=>openTrace(tr,seq,trace));
   const controls=actions(copy,link.enabled&&!link.externalWebhook?check:null,link.enabled?trace:null);
   controls.classList.add("trace-actions");
   return section(row(stat("Attempt "+tr.attempt,status(tr.status)),stat("Duration",tr.durationMs+" ms")),
     stat("Trace ID",tr.traceId),stat("Span ID",tr.spanId),text(stamp(tr.at)),controls,result);
 }
 function traceList(list,seq) {
   const box=el("details",{class:"link-diagnostics"},el("summary",{},"Recent attempts · "+list.length,icon("down")));
   if(!list.length)box.append(text("No recorded attempts in this service’s recent activity."));
   else box.append(group(...list.map(tr=>attemptRow(tr,seq))));
   return box;
 }
 function deliveryRow(entry) {
   const {state,deliveryId,traceId,attempts,at}=entry;
   const labels={confirmed:"Confirmed",failed:"Failed",queued:"Queued",leased:"Attempt unconfirmed",retry:"Retry pending",replay:"Replay queued"};
   const date={confirmed:"Acknowledged",failed:"Failed",queued:"Worker eligible",leased:"Lease expires",retry:"Retry eligible",replay:"Worker eligible"};
   const identifier=(name,value)=>el("div",{class:"delivery-id"},
     stat(name,el("code",{},value)),action("Copy "+name[0].toLowerCase()+name.slice(1),"copy",async()=>{
       try{await navigator.clipboard.writeText(value);notify(name+" copied.")}
       catch{notify("Copy the "+name+" shown here.")}
     }));
   return el("article",{class:"link-section delivery-row","data-delivery":deliveryId,"aria-label":"Delivery "+deliveryId},
     row(chip(labels[state],state==="confirmed"),text(attempts+" "+(attempts===1?"attempt":"attempts"),
       entry.status===null?"":" · "+status(entry.status))),
     identifier("Delivery ID",deliveryId),traceId?identifier("Trace ID",traceId):null,
     entry.eventGroup?identifier("Change ID",entry.eventGroup):null,
     at?text(date[state]+" · ",stamp(at)):null,
     state==="failed"&&pending===""&&link.enabled?button("Review replay",null,()=>confirmReplay(entry)):null);
 }
 function deliveryQueue(info,owner) {
   const choices=el("div",{class:"delivery-choices",role:"group","aria-label":"Delivery queue"});
   const failed=button("Failed",null,()=>read("failed",[""]));
   const waiting=button("Pending",null,()=>read("pending",[""]));
   choices.append(failed,waiting);
   const audit=link.auditReceipts?button("Audit",null,()=>read("confirmed",[""])):null;
   if(audit)choices.append(audit);
   responsiveChoices(choices);
   const progress=el("p",{role:"status",class:"link-note",tabindex:-1});
   const content=section();
   const box=item("Delivery queue",choices,progress,content);
   let pageTicket=0;
   async function read(queue,history,move=false) {
     if(busy||owner!==ticket||!active())return;
     const seq=++pageTicket;
     const after=history.at(-1);
     const live=()=>owner===ticket&&seq===pageTicket&&active()&&box.isConnected;
     failed.setAttribute("aria-pressed",String(queue==="failed"));
     waiting.setAttribute("aria-pressed",String(queue==="pending"));
     audit?.setAttribute("aria-pressed",String(queue==="confirmed"));
     content.replaceChildren();
     progress.textContent="Reading "+queue+" deliveries…";
     if(move)progress.focus({preventScroll:true});
     try{
       // A late reply from the old queue must not block the new selection.
       const page=await request("integrationDeliveries",{linkId:link.id,version:link.version,queue,after});
       if(!live())return;
       if(page.service!==link.source||page.link!==link.id||page.version!==link.version||
          page.queue!==queue||page.after!==after||!Array.isArray(page.rows)||page.rows.length>32||
          page.rows.some(r=>queue==="confirmed"?r.state!=="confirmed":queue==="failed"?r.state!=="failed":!["queued","leased","retry","replay"].includes(r.state)))
         throw Error();
       const count=page.rows.length;
       progress.replaceChildren("Page "+history.length+" · "+count+(count===1?" delivery":" deliveries")+" · Read ",stamp(page.observedAt));
       if(page.next||after)content.append(actions(
         after?button("Previous page",null,()=>read(queue,history.slice(0,-1),true)):null,
         page.next?button("Next page",null,()=>read(queue,[...history,page.next],true)):null));
       if(queue==="confirmed")content.append(text("Receipts for this version in delivery ID order. Matching change IDs identify deliveries from the same workflow event."));
       if(count)content.append(group(...page.rows.map(deliveryRow)));
       else content.append(text(after?"No more deliveries in this queue. Refresh activity for the latest results.":
         queue==="confirmed"?"No confirmed receipts for this version.":queue==="failed"?"No failed deliveries to replay.":"No pending deliveries."));
       if(move&&document.activeElement===progress)choices.scrollIntoView({block:"start",behavior:"instant"});
     }catch{
       if(!live())return;
       progress.textContent="";
       content.replaceChildren(problem("This queue could not be confirmed. Refresh activity to check the current service and delivery IDs."));
       if(move&&document.activeElement===progress)content.scrollIntoView({block:"nearest"});
     }
   }
   read(info.dead||!info.pending?"failed":"pending",[""]);
   return box;
 }
 async function load(){
   if(busy||!active())return;
   const seq=++ticket;
   reads=Promise.resolve();
   monitors.replaceChildren();
   refresh.disabled=true;
   response.replaceChildren(el("p",{role:"status"},"Reading "+link.source+"…"));
   try{
     const data=await observe(seq,link.source);
     if(seq!==ticket||!active())return;
     const info=data.integrations.find(v=>v.id===link.id);
     if(data.service!==link.source||!info||info.version!==link.version||info.enabled!==link.enabled)
       throw Error();
     const traces=data.traces.filter(trace=>trace.id===link.id);
     const failed=data.deadLetters.filter(d=>d.id===link.id);
     const hasOutcome=info.succeeded+info.failed>0;
     const summary=group(row(stat("Delivery status",deliveryHealth(info)),stat("Checked",stamp(new Date().toISOString()))),
       row(stat("Pending",info.pending),stat("Failed deliveries",info.dead)),
       row(stat("Sent",info.sent),stat("Succeeded",info.succeeded)),
       row(stat("Retries",info.retried),stat("Failed attempts",info.failed)),
       row(stat("Failure rate · finished attempts",attemptFailureRate(info)),stat("Receiver",link.target)),
       row(stat("Circuit breaker",info.breaker),stat("Last status",hasOutcome?status(info.lastStatus):"—")),
       row(stat("Last latency",hasOutcome?info.latencyMs+" ms":"—"),stat("Last recorded attempt",traces.length?stamp(traces[0].at):"—")));
     if(link.enabled&&data.deliveryPageSize===32){
       response.replaceChildren(item("Source · "+data.service,summary),traceList(traces,seq),deliveryQueue(info,seq),
         text("Each page reads the current queue in delivery ID order. Refresh activity to see changes. No message bodies are shown."));
       return;
     }
     const list=failed.length?group(...failed.map(dead=>section(
       stat("Delivery ID",dead.deliveryId),
       row(stat("Attempts",dead.attempts),stat("Last result",status(dead.status))),text(stamp(dead.at)),
       pending===""&&link.enabled?button("Review replay",null,()=>confirmReplay(dead)):null))) :
       text(info.dead?"No failed delivery IDs in the latest batch.":"No failed deliveries to replay.");
     response.replaceChildren(item("Source · "+data.service,summary),traceList(traces,seq),
       item("Failed deliveries",list),text(link.enabled?
       "This service shows up to 64 failed deliveries across all integrations. Upgrade and restart the source service to inspect each queue.":
       "This integration is disabled. Start an enabled source to inspect its queues."));
   }catch(e){
     if(seq===ticket&&active())response.replaceChildren(problem(e.httpStatus?
       e.message+" Check that the source service is running in this workspace.":"Could not read the managed source. Check the workspace and refresh activity."));
   }finally{if(seq===ticket)refresh.disabled=false}
 }
 if(pending===null)receipt.append(problem("Tab storage is unavailable. Replays need receipt recovery."));
 else if(pending)unknown("An earlier replay needs confirmation. Check status to retrieve the receipt.");
 load();
}

function inspect(ctx,first="",saved){
 const {a}=ctx;
 const list=group();
 const search=input("",{type:"search","aria-label":"Search integrations",placeholder:"Find by service, module or topic",maxlength:200});
 const stats=el("p",{class:"link-note",role:"status"});
 const facts=graphAnalysis(a);
 const checks=contractReview(a,(label,edge)=>({label,node:edge.from,edge:edge.id,name:edge.contract||edge.kind+" relationship"}));
 const records=a.integrations;
 const providers=a.services.filter(s=>!s.archived).map(s=>s.name);
 let outage=providers.includes(saved?.outage)?saved.outage:providers[0];
 const body=el("div",{class:"body"});
 const detail=drawer(ctx,"Integrations",body);
 detail.classList.add("integration-list");
 const choose=fn=>{detail.close();fn()};
 const service=a.services.find(s=>s.id===first);
 const add=button("New integration","plus",()=>choose(()=>changeEditor(ctx,service?.name)),"primary");
 const capable=a.services.filter(s=>!s.archived&&endpoints(ctx,s.name,"source").length);
 const targets=capable.filter(s=>endpoints(ctx,s.name,"target").some(m=>triggers(m).includes("create")));
 const canAdd=targets.some(t=>capable.some(s=>s.name!==t.name));
 const download=records.length&&!ctx.readOnly ? button("Export contracts","download",
   ()=>openContractExport(detail,ctx,search.value)) : null;
 function visit(key,node,edge){
   const integrationReturn={project:a.project.id,page:location.search,key,query:search.value,top:body.scrollTop,outer:detail.scrollTop,
     checks:diagnosis.open,outage,groups:[...diagnosis.querySelectorAll("details[open]")].map(d=>d.dataset.check)};
   history.replaceState({...history.state,integrationReturn},"");
   choose(()=>ctx.route("architecture",{projectId:a.project.id,node,edge}));
 }
 let resume;
 function mark(element,key){
   if(saved?.key===key)resume=element;
   return element;
 }
 const finding = ([name,items]) => {
   const title=name+" · "+items.length;
   const list=el("ul",{"aria-label":name,role:"list",class:"contract-findings"});
   const entry=item=>{
     if(typeof item==="string")return el("li",{tabindex:"-1"},item);
     const key=name+"/"+(item.edge||item.node);
     const show=action("Show "+item.name+" on map","arrow",()=>visit(key,item.node,item.edge));
     return el("li",{class:"finding-route"},el("span",{},item.label),mark(show,key));
   };
   let offset=0;
   const more=button("Show more findings","down",()=>{
     const previous=offset;
     fill();
     const next=list.children[previous];
     (next.querySelector("button")||next).focus();
   });
   function fill(){
     const end=Math.min(items.length,offset+24);
     for(;offset<end;offset++)list.append(entry(items[offset]));
     more.hidden=offset===items.length;
   }
   if(items.length>6){
     const details=el("details",{class:"link-diagnostics","data-check":name},
       el("summary",{},title,icon("down")),list,more);
     details.addEventListener("toggle",()=>{if(details.open&&!list.childElementCount)fill()});
     if(Array.isArray(saved?.groups)&&saved.groups.includes(name)){
       details.open=true;
       do fill();while(!resume&&offset<items.length&&typeof saved.key==="string"&&saved.key.startsWith(name+"/"));
     }
     return details;
   }
   fill();
   return group(el("strong",{},title),list);
 };
 const deliveries=[["Cycles",facts.cycles.map(ns=>ns.join(", "))],["No enabled deliveries",facts.isolated],["Multiple callers",facts.shared],
   ["High fan-out",facts.hubs],["No retries",records.filter(l=>l.enabled&&!l.retries).map(l=>l.id)]];
 const clear=deliveries.filter(([,items])=>!items.length).map(([label])=>({
   "No retries":"links without retries","No enabled deliveries":"isolated services"
 }[label]||label.toLowerCase()));
 const diagnosis=el("details",{class:"link-diagnostics"},el("summary",{},"Check dependencies",icon("down")),
   text("These checks cover the entire project. Proposed links and observed traffic are separate."),
   ...[["Missing contract",checks.noContract],["Permission not documented",checks.noPermission],
    ["Unprotected endpoints",checks.unprotected],["No authentication",checks.anonymous],
    ["No failure handler",checks.noHandler],["Access denied by policy",checks.denied],
    ["Direct database access",checks.database],["Undocumented safeguards",checks.undocumented],
    ["Permission differs from delivery",checks.grantMismatch],["No matching delivery",checks.unbound],["Different contract versions",checks.versions],
    ["Shared providers",checks.shared],["Review data access",checks.data],
    ["Matching operations across providers",checks.sameOperation],["Overlapping delivery targets",checks.duplicates],["Disabled integrations",checks.disabled]]
     .filter(([,items])=>items.length)
     .map(finding),
   text("Check HTTP paths against enabled deliveries. Review permissions and data ownership with each provider. A missing declaration does not establish live access."),
   el("h3",{},"Enabled deliveries"),
   ...deliveries.filter(([,items])=>items.length).map(finding),
   clear.length?text("No "+new Intl.ListFormat("en",{type:"disjunction"}).format(clear)+"."):null);
 function paths(){
   if(!diagnosis.open)return;
   diagnosis.removeEventListener("toggle",paths);
   const ids=new Map(a.services.map(s=>[s.name,s.id]));
   if(outage && providers.length>1){
     const result=el("div",{class:"link-group"});
     const status=el("p",{class:"link-note",role:"status"});
     const select=picker("Unavailable service",choices(providers),outage,review);
     function review(name){
       outage=name;
       const {callers,queued}=outageImpact(a,name);
       status.textContent="Callers at risk · "+callers.length+" · Deliveries at risk · "+queued.length;
       result.replaceChildren(...[["Callers at risk",callers],["Deliveries at risk",queued]]
         .filter(([,items])=>items.length).map(finding));
       result.hidden=!result.childElementCount;
     }
     diagnosis.append(el("h3",{},"Potential cascading failures"),
       text("Assume each HTTP or RPC caller needs a response. Queued deliveries may be delayed while the sender keeps its changes. No service is stopped."),
       label("Unavailable service",select),status,result);
     review(outage);
   }
   const relays=singleRelays(a).map(({source,via,target})=>({
     name:via,node:ids.get(via),label:source+" → "+via+" → "+target,
   }));
   if(relays.length)diagnosis.append(finding(["Single intermediaries",relays]),
     text("Removing the middle service breaks this path in the design. One example per service. Check actual routing and redundancy before changing it."));
 }
 diagnosis.addEventListener("toggle",paths);
 if(saved?.checks){diagnosis.open=true;paths()}
 body.append(text("Map fields between services and generate their delivery contracts. Use Connect services on the map for a dependency without automatic delivery."),
   canAdd&&!ctx.readOnly ? actions(add,download) : text(ctx.readOnly?"Open the project workspace to change delivery settings.":"Create two services with public fields and enable the receiving module’s create operation."),
   diagnosis);
 if(download&&!canAdd)body.append(download);
 if(records.length)body.append(label("Search integrations",search),stats,list);
 else body.append(text("No integrations yet."));
 function remove(l){
   const error=el("p",{role:"alert"});
   const d=modal("Remove integration?",el("div",{class:"body"},
    text("Remove 1 disabled integration from the design?"),stat("Integration",l.id),stat("Endpoints",titleOf(l)),
    text("The next generation or reviewed update will remove this binding for both services. Existing records and delivery history stay unchanged."),error));
   d.append(el("footer",{},button("Cancel",null,()=>d.close()),button("Remove integration",null,()=>{
     try{
       ctx.update({...a,integrations:a.integrations.filter(item=>item.id!==l.id)},sourceID(ctx,l));
       d.close();detail.close();
     }catch(e){error.textContent=e.message}
   },"danger")));
 }
 function paint(){
   const filtered=matchingIntegrations(records,search.value);
   if(download)download.disabled=!filtered.length;
   stats.textContent=filtered.length+" of "+records.length+" integrations";
   list.replaceChildren();
   if(!filtered.length)list.append(section(text("No matching integrations."),button("Clear search",null,()=>{search.value="";paint();search.focus()})));
   let cursor=0;
   function more(){
     for(const l of filtered.slice(cursor,cursor+40)){
       // Keep the filtered list in place. Cancelling returns focus to this
       // exact link, while a saved change navigates away and closes both.
       const edit=button("Edit "+l.id,"pen",()=>changeEditor(ctx,"","",l));
       edit.querySelector("span").textContent="Edit";
       const key="list/"+l.id;
       const jump=mark(button("Show "+l.id,"layers",()=>visit(key,sourceID(ctx,l),l.id)),key);
       jump.querySelector("span").textContent="Show on map";
       const monitor=ctx.operate?button("Activity for "+l.id,null,()=>activity(ctx,l,monitor),"delivery-open"):null;
       if(monitor)monitor.querySelector("span").textContent="Activity";
       const errors=[];
       try{checkedProject(ctx,l,l.id)}catch(e){errors.push(e.message)}
       list.append(section(row(el("strong",{},titleOf(l)),chip(l.enabled?"Enabled":"Disabled",l.enabled)),
         text(protocols[l.protocol]+" · "+l.trigger+" · v"+l.version+" · "+(l.topic||l.path)),text(l.id),
         ...errors.map(e=>text(e)),
         actions(jump,!ctx.readOnly?edit:null,button("Test mapping",null,()=>simulation(ctx,l)),monitor,
           !ctx.readOnly&&!l.enabled?button("Remove",null,event=>{
             // WebKit does not focus a button on pointer activation. Give
             // the confirmation an exact return target for Cancel and Esc.
             event.currentTarget.focus({preventScroll:true});
             remove(l);
           },"danger"):null)));
       cursor++;
     }
     if(cursor<filtered.length){
       const next=button("Show more integrations","down",()=>{
         const first=cursor;
         next.remove();
         more();
         list.children[first].querySelector("button").focus();
       });
       list.append(next);
     }
   }
   more();
   while(!resume&&typeof saved?.key==="string"&&saved.key.startsWith("list/")&&cursor<filtered.length){
     list.lastElementChild.remove();
     more();
   }
 }
 search.oninput=paint;
 if(typeof saved?.query==="string")search.value=saved.query.slice(0,200);
 paint();
 const position=saved;
 saved=null;
 if(position)requestAnimationFrame(()=>{
   if(!detail.open)return;
   if(!resume){
     body.prepend(text("This item is no longer in the results. Review the current project."));
     (records.length?search:diagnosis.firstElementChild).focus();
     return;
   }
   detail.scrollTop=position.outer||0;
   body.scrollTop=position.top||0;
   resume.focus({preventScroll:true});
   resume.scrollIntoView({block:"nearest"});
 });
}
// The workflow chooses a single completed transition. The usual editor
// handles mappings, version review and recovery policy for both services.
function transitionDeliveries(ctx, resource) {
 const source=resource.service, sourceModule=resource.name;
 const owner=ctx.a.services.find(s=>s.name===source&&!s.archived);
 const base={source,sourceModule,trigger:"changeStatus"};
 const m=endpoint(ctx,base,"source");
 const body=el("div",{class:"body"});
 const dialog=drawer(ctx,"Transition deliveries",body);
 const href=location.href;
 dialog.addEventListener("close",()=>{
   if(ctx.signal.aborted||location.href!==href)return;
   const url=new URL(location.href);
   if(url.searchParams.has("deliveries")){
     url.searchParams.delete("deliveries");
     history.replaceState(history.state,"",url);
   }
 },{once:true});
 body.append(stat("Source",source+"."+sourceModule));
 if(!owner||!m||resource.archived||!triggers(m).includes("changeStatus")){
   body.append(text("Choose an active business module with public fields and an enabled status change operation."));
   return;
 }
 const edges=transitionOptions(m);
 if(!edges.length){
   body.append(text("Save allowed transitions in Workflow before choosing a delivery. Select a source status, choose a destination and save."),
     button("Open workflow","workflow",()=>{dialog.close();ctx.open(owner,sourceModule,"workflow")}));
   return;
 }
 const targets=ctx.a.services.some(s=>!s.archived&&s.name!==source&&endpoints(ctx,s.name,"target")
   .some(target=>target.behavior?.recordScope!=="assigned"&&triggers(target).includes("create")));
 const area=section();
 const choices=Object.fromEntries(edges.map((edge,i)=>[i,edge.join(" → ")]));
 function select(index=""){
   const trigger=picker("Completed transition",choices,index,next=>select(next));
   const transition=edges[index];
   area.replaceChildren(label("Completed transition",trigger));
   if(transition){
     const [from,to]=transition;
     const links=ctx.a.integrations.filter(l=>l.source===source&&l.sourceModule===sourceModule&&
       l.trigger==="changeStatus"&&(!l.transition||l.transition[0]===from&&l.transition[1]===to));
     if(!links.length)area.append(text("No deliveries for this transition yet."));
     for(const link of links) {
       const scope={...base,transition:link.transition};
       const timing=!link.deliverAt?"After commit":link.deliverAt==="minute"?"Next UTC minute":
         link.deliverAt==="hour"?"Next UTC hour":"Next "+link.deliverAt+" UTC";
       const retries=link.retries+" "+(link.retries===1?"retry":"retries");
       const monitor=ctx.operate&&button("Activity","terminal",()=>activity(ctx,link,monitor),"delivery-open");
       const edit=button(link.transition?"Edit delivery":"Edit for all transitions","pen",
         ()=>changeEditor(ctx,source,link.target,link,scope));
       area.append(group(
         section(row(el("strong",{},link.target+"."+link.targetModule),chip(link.enabled?"Enabled":"Disabled",link.enabled)),
           text(link.id+" · v"+link.version+" · "+(link.transition?transition.join(" → "):"Any completed transition"))),
         row(stat("First delivery",timing),stat("Failure policy",retries+" · "+link.timeoutMs+" ms timeout")),
         actions(edit,button("Test mapping",null,()=>simulation(ctx,link)),monitor||null)
       ));
     }
     area.append(targets?button("Add delivery","plus",()=>changeEditor(ctx,source,"",null,{...base,transition}),"primary"):
       text("Enable create on a module with public fields in another service. A delivery cannot take a human assignment."));
     trigger.focus({preventScroll:true});
   }
 }
 body.append(text("Create a record in another service after the new status is saved. A pending vote does not send a delivery."),
   area,text("After retries run out, the failed delivery stays in the dead-letter queue. Check Activity on the saved workspace before retrying. A failure never reverses a decision automatically."));
 select();
}

export function integrations(ctx,mode,selected,edge){
 if(mode==="transitions"&&!ctx.readOnly&&edge&&ctx.a.resources.includes(edge)&&
   ctx.a.services.some(s=>s.id===selected&&s.name===edge.service))return transitionDeliveries(ctx,edge);
 const existing=ctx.a.integrations.find(l=>l.id===edge?.id);
 if(mode==="activity"&&existing&&ctx.operate)return activity(ctx,existing);
 if(mode==="simulate"&&existing)return simulation(ctx,existing);
 if(mode==="edit"&&existing&&!ctx.readOnly)return changeEditor(ctx,"","",existing);
 if(mode==="configure"&&!ctx.readOnly){
   const owner=id=>ctx.a.services.find(s=>s.id===id)?.name;
   return changeEditor(ctx,owner(edge.from),owner(edge.to));
 }
 if(mode==="transitions")throw Error("Select a workflow in the current project.");
 return inspect(ctx,selected,mode==="return"?edge:null);
}
