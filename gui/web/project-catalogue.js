import { responsiveChoices,picker,icon,el,button,action,checkbox,downloadFile,guardDialog,guardEditor,input,label,modal,notify,workflowState} from "./ui.js";
import {evidenceReview,optionsFor,prepareReport,reviewBasis,reviewVersion,serializeEvidence,serializeReport} from "./project-report.mjs";
import {profiles,requirementDispositions,serviceSetup,setupEnvironments,setupSettings,setupTasks} from "./project-model.mjs";
import {implementationLinks} from "./implementation-links.js";

const note=(...text)=>el("p",{class:"link-note"},...text);
const row=(...content)=>el("div",{class:"link-row"},...content);
const block=(...content)=>el("div",{class:"link-section"},...content);
const group=(...content)=>el("div",{class:"link-group"},...content);
const field=(key,v)=>el("div",{class:"link-value"},el("small",{},key),el("strong",{},v||"—"));
const tools=(...items)=>el("div",{class:"catalogue-actions"},...items);
const tag=(value)=>el("span",{class:"link-chip"},value);
function short(title,caption,glyph,select,style=""){
 const ctl=button(title,glyph,select,style);
 ctl.querySelector("span").textContent=caption;
 return ctl;
}
function inScope(ctx,title,...contents){
 const d=modal(title,...contents);
 ctx.signal.addEventListener("abort",()=>{if(d.open)d.close()},{once:true});
 return d;
}
function edit(ctx,name,submit,inputs,commit){
 const error=el("p",{role:"alert"});
 const form=el("form",{},el("div",{class:"body"},...inputs,error));
 const d=inScope(ctx,name,form);
 d.classList.add("catalogue-form");
 const cancel=button("Cancel",null,()=>d.close());
 form.append(el("footer",{},cancel,el("button",{type:"submit",class:"primary"},submit)));
 form.addEventListener("input",()=>error.textContent="");
 form.onsubmit=e=>{
   e.preventDefault();
   try{commit();d.close()}catch(err){error.textContent=err.message;error.scrollIntoView({block:"nearest"})}
 };
 guardEditor(d,()=>name);
 return d;
}
function copyKey(label,key){
 const copy=action("Copy ID for "+label,"copy",async()=>{
    try{await navigator.clipboard.writeText(key);notify("ID copied.")}catch{notify("Select the ID to copy it.")}
 });
 return row(field("ID",key),copy);
}
export function editService(ctx,id,save){
 const {a}=ctx;
 const service=a.services.find(s=>s.id===id);
 if(!service||ctx.readOnly)throw Error("This service cannot be edited.");
 const name=input(service.label,{maxlength:120,required:true});
 const owner=input(service.owner,{maxlength:120});
 const unit=input(service.unit,{maxlength:120,required:true});
 const domains=el("textarea",{rows:3,placeholder:"Billing, Inventory"});
 domains.value=service.domains.join(", ");
 const commit=save||(next=>ctx.update(next,id));
 edit(ctx,"Service details","Save service",[
  note("Edit the catalogue entry for "+service.name+". Its source folder, runtime and access rules stay unchanged."),
  label("Display name",name),label("Owner",owner),label("Deployment unit",unit),
  label("Logical domains",domains),note("Separate domains with commas or new lines. A deployment unit groups services for planning."),
 ],()=>{
   const list=domains.value.split(/[,\n]/).map(s=>s.trim()).filter(Boolean);
   if(new Set(list.map(s=>s.toLowerCase())).size!==list.length)throw Error("Enter distinct logical domains.");
   const assigned=a.resources.find(r=>r.service===service.name&&r.logicalDomain&&!list.includes(r.logicalDomain));
   if(assigned)throw Error("Keep "+assigned.logicalDomain+" or reassign "+assigned.name+" in the service inspector first.");
   if(a.services.some(s=>s.id!==id&&s.label.toLowerCase()===name.value.trim().toLowerCase()))
     throw Error("Use a distinct display name so each service can be identified on the map.");
   const update={...service,label:name.value.trim(),owner:owner.value.trim(),unit:unit.value.trim(),domains:list};
   commit({...a,services:a.services.map(s=>s.id===id?update:s)});
 });
 name.focus();
}
function archive(ctx,service,module,save){
 const {a}=ctx;
 const item=module||service;
 const kind=module?"module":"service";
 const verb=item.archived?"Restore":"Archive";
 const title=verb+" 1 "+kind;
 const affected=a.integrations.filter(i=>i.enabled&&(
    i.source===service.name&&(!module||i.sourceModule===item.name)||
    i.target===service.name&&(!module||i.targetModule===item.name)));
 const candidates=module?[module]:a.resources.filter(m=>m.service===service.name);
 const name=module?service.name+" / "+item.name:service.label;
 const blocked=affected.length&&!item.archived;
 const error=el("p",{role:"alert"});
 const confirm=inScope(ctx,title+"?",el("div",{class:"body"},
   el("strong",{},name),
   note("Only the catalogue status changes. This keeps the service, source files, routes, database records and project history intact."),
   module?null:field(candidates.length+(candidates.length===1?" owned module":" owned modules"),candidates.map(m=>m.name).join(", ")),
   blocked?el("p",{role:"alert"},"Disable "+affected.length+" active "+(affected.length===1?"delivery":"deliveries")+" first. "+affected.map(l=>l.id).join(", ")):null,
   error));
 confirm.classList.add("catalogue-form");
 const cancel=button("Cancel",null,()=>confirm.close());
 const commit=button(title,null,()=>{
   try{
     const table=module?"resources":"services";
     save({...a,[table]:a[table].map(s=>s.id===item.id?{...item,archived:!item.archived}:s)});
     confirm.close();
   }catch(e){error.textContent=e.message}
 },item.archived?"primary":"danger");
 commit.disabled=!!blocked;
 confirm.append(el("footer",{},cancel,commit));
 cancel.focus();
}
function setupDetails(ctx,service,owner,save){
 const current=service.setup?.environments||[];
 const editSetup=()=>{
   // Keep disabled drafts in memory until this editor closes. Switching profiles
   // must not overwrite a selection or pull any values out of the local service.
   const profiles=new Map(current.map(p=>[p.name,structuredClone(p)]));
   const included=new Set(profiles.keys());
   const selected=()=>[...profiles.values()].filter(p=>included.has(p.name));
   const original=JSON.stringify(current);
   const dirty=()=>JSON.stringify(selected())!==original;
   const choices=block();
   const error=el("p",{role:"alert",tabindex:"-1"});
   const summary=el("p",{class:"link-note",role:"status"});
   const submit=button("Save setup",null,review,"primary");
   const refresh=()=>{
     const labels=selected().map(p=>setupEnvironments[p.name]);
     summary.textContent=labels.length?"Included · "+labels.join(", "):"No environments included.";
     submit.disabled=!dirty();
     error.textContent="";
   };
   function choose(name){
     if(!profiles.has(name))profiles.set(name,{name,settings:[],checks:[]});
     const profile=profiles.get(name);
     const fields=block();
     const enabled=checkbox("Include "+setupEnvironments[name],included.has(name),value=>{
       if(value)included.add(name);else included.delete(name);
       fields.hidden=!value;
       refresh();
     },true);
     const options=(title,values,keys)=>group(
       el("strong",{},title),
       ...Object.entries(keys).map(([key,label])=>checkbox(label,values.includes(key),value=>{
         if(value)values.push(key);
         else values.splice(values.indexOf(key),1);
         refresh();
       },true)));
     fields.append(options("Settings to configure",profile.settings,setupSettings(owner)));
     fields.append(name==="development"||name==="testing"
       ?options("Local test tasks",profile.checks,setupTasks)
       :note("Only development and testing support local test tasks."));
     fields.hidden=!included.has(name);
     choices.replaceChildren(enabled,fields);
     refresh();
   }
   function commit(){
     try{
       const enabled=selected();
       const updated={...service};
       if(enabled.length)updated.setup=serviceSetup(owner,enabled);else delete updated.setup;
       save({...ctx.a,services:ctx.a.services.map(s=>s.id===service.id?updated:s)});
       d.close();
     }catch(e){error.textContent=e.message;error.focus()}
   }
   function review(){
     const removed=current.filter(p=>!included.has(p.name));
     if(!removed.length)return commit();
     const title="Remove "+removed.length+(removed.length===1?" environment":" environments");
     const ask=inScope(ctx,title+"?",el("div",{class:"body"},
       el("strong",{},service.name+" · "+removed.map(p=>setupEnvironments[p.name]).join(", ")),
       note("This removes these declarations from the design. Local settings, databases and test history stay unchanged.")));
     ask.classList.add("catalogue-form");
     const cancel=button("Cancel",null,()=>ask.close());
     ask.append(el("footer",{},cancel,button(title,null,()=>{ask.close();commit()},"danger")));
     cancel.focus();
   }
   const first=current[0]?.name||"development";
   const env=picker("Environment",setupEnvironments,first,choose);
   const d=inScope(ctx,"Portable setup",el("div",{class:"body"},
     el("strong",{},service.name+" · "+(owner.runtime==="go"?"Go":"Node.js")+" · "+owner.database),
     note("List settings and tests to prepare on another machine. Values, credentials and results stay private."),
     label("Environment",env),choices,summary,error),
     el("footer",{},button("Cancel",null,()=>d.close()),submit));
   d.classList.add("link-studio","catalogue-form","portable-setup");
   choose(first);
   guardDialog(d,()=>service.name+" setup",dirty);
   env.focus();
 };
 const heading=row(el("h3",{},"Portable setup"),ctx.readOnly?null:button("Edit setup",null,editSetup));
 heading.classList.add("portable-heading");
 return block(heading,
   current.length?group(...current.map(p=>field(setupEnvironments[p.name],
     [...p.settings,...p.checks.map(t=>setupTasks[t])].join(" · ")||"No settings or tests"))):
   note("No environments included in the design."));
}
function assignDomain(ctx,service,module,save){
 const {a}=ctx;
 if(ctx.readOnly||!a.resources.some(m=>m.id===module.id&&m.service===service.name))return;
 // Domain names are user labels, never object keys or code namespaces.
 const choices=new Map([["",""],...service.domains.map((domain,i)=>["d"+i,domain])]);
 const labels=Object.fromEntries([...choices].map(([id,d])=>[id,d==="No assignment"?"Domain · "+d:d||"No assignment"]));
 let selected=module.logicalDomain||"";
 const current=[...choices].find(([,d])=>d===selected)[0];
 const control=picker("Logical domain",labels,current,id=>{
   selected=choices.get(id);
   control.dispatchEvent(new Event("input",{bubbles:true}));
   refresh();
 });
 const d=edit(ctx,"Set domain","Save domain",[
   el("strong",{},service.name+" / "+module.name),
   label("Logical domain",control),
   note("Groups modules on the map."),
 ],()=>{
    if(selected===(module.logicalDomain||""))return;
    const update={...module};
    if(selected)update.logicalDomain=selected;else delete update.logicalDomain;
    save({...a,resources:a.resources.map(m=>m.id===module.id?update:m)});
 });
 const submit=d.querySelector('button[type="submit"]');
 const refresh=()=>{submit.disabled=selected===(module.logicalDomain||"")};
 refresh();
 control.focus();
}
function inspectService(ctx,service,save,saveAndReturn){
 const {a}=ctx;
 const modules=a.resources.filter(r=>r.service===service.name);
 const owner=ctx.services.find(s=>s.name===service.name);
 const change=(m)=>archive(ctx,service,m,save);
 const list=group();
 let offset=0;
 function display(){
    for(const m of modules.slice(offset,offset+50)){
      const count=Object.keys(m.fields).length;
      list.append(block(row(el("strong",{},m.name),tag(m.archived?"Archived":count+(count===1?" field":" fields"))),
        service.domains.length?row(field("Logical domain",m.logicalDomain||"Unassigned"),
          ctx.readOnly?null:short("Set domain for "+service.name+" / "+m.name,m.logicalDomain?"Change domain":"Set domain",
            null,()=>assignDomain(ctx,service,m,saveAndReturn),"plain")):null,
        tools(short("Inspect "+service.name+" / "+m.name,"Open module",null,()=>ctx.open(service,m.name,"module")),
          ctx.readOnly?null:short((m.archived?"Restore":"Archive")+" module "+m.name,m.archived?"Restore":"Archive",null,()=>change(m),"plain"))));
      offset++;
    }
    if(offset<modules.length){
      const more=button("Show more modules","down",()=>{more.remove();display()});
      list.append(more);
    }
 }
 display();
 const heading=service.label===service.name?service.name:service.label+" · "+service.name;
 const d=inScope(ctx,heading,el("div",{class:"body"},
    group(copyKey(service.label,service.id),row(field("Owner",service.owner),field("Deployment unit",service.unit)),
    row(field("Runtime",owner.runtime==="go"?"Go":"Node.js"),field("Database",owner.database)),field("Logical domains",service.domains.join(" · "))),
    note("Catalogue status · "+(service.archived?"Archived":"Active")),
    setupDetails(ctx,service,owner,saveAndReturn),
    el("h3",{},modules.length===1?"1 module":modules.length+" modules"),
    modules.length?list:note(owner.identity?"This service owns the identity system.":"No business modules yet.")),
    el("footer",{},ctx.readOnly?null:button((service.archived?"Restore":"Archive")+" service",null,()=>change()),
       button("Show on map","layers",()=>ctx.route("architecture",{projectId:a.project.id,node:service.id}),"primary")));
 d.classList.add("link-studio");
}
function serviceList(ctx,content,cache,remember,save){
 const {a}=ctx;
 const search=input(cache.filter||"",{type:"text",role:"searchbox",maxlength:200,"aria-label":"Find services and modules",placeholder:"Find services"});
 const summary=el("p",{class:"link-note",role:"status"});
 const results=el("div",{class:"catalogue-results"});
 const items=new Map(a.services.map(s=>[s.name,[]]));
 for(const m of a.resources)items.get(m.service)?.push(m.name);
 const records=a.services.map(s=>({s,names:items.get(s.name)}));
 const options={service:"Services",unit:"Deployment units",domain:"Logical domains"};
 let mode=Object.hasOwn(options,cache.mode)?cache.mode:"service";
 const choices=el("div",{class:"catalogue-choices",role:"group","aria-label":"Group services"});
 for(const [key,name] of Object.entries(options)){
   const option=button(name,null,()=>{mode=key;paint()});
   option.dataset.mode=key;
   choices.append(option);
 }
 function paint(){
    const filter=search.value.trim().toLowerCase();
    remember({mode,filter:search.value});
    for(const btn of choices.querySelectorAll(":scope > [data-mode]"))
      btn.setAttribute("aria-pressed",String(btn.dataset.mode===mode));
    const groups=new Map();
    let count=0;
    for(const {s,names} of records){
      if(filter&&![s.name,s.label,s.unit,s.owner,...s.domains,...names].some(t=>t.toLowerCase().includes(filter)))continue;
      count++;
      const keys=mode==="domain"?(s.domains.length?s.domains:["Unassigned"]):mode==="unit"?[s.unit]:[""];
      for(const key of keys){
        if(!groups.has(key))groups.set(key,[]);
        groups.get(key).push({s,names});
      }
    }
    summary.textContent=count+" of "+records.length+" services"+(mode==="domain"?" · A service can belong to several domains.":"");
    results.replaceChildren();
    if(!count){
      results.append(workflowState("empty","No matching services","Try a different service, owner, domain or module.",[
        button("Clear search",null,()=>{search.value="";paint();search.focus()})
      ]));return;
    }
    const list=[...groups.entries()].sort(([a],[b])=>a.localeCompare(b));
    for(const [key,rows] of list){
      const body=group();
      const groupTitle=key?el("summary",{},el("strong",{},key),tag(String(rows.length)),icon("down")):null;
      if(key)results.append(el("details",{class:"catalogue-slice",open:true},groupTitle,body));
      else results.append(body);
      for(const {s,names} of rows){
        const show=action("Show "+s.name+" on map","layers",()=>ctx.route("architecture",{projectId:a.project.id,node:s.id}));
        show.dataset.returnKey="catalogue-map-"+s.id;
        const inspect=short("Inspect "+s.name,"Inspect",null,()=>inspectService(ctx,s,save,next=>{
          remember({setupReturn:{id:s.id,group:key}});
          try{save(next)}catch(err){remember({setupReturn:null});throw err}
        }));
        if(cache.setupReturn?.id===s.id&&cache.setupReturn.group===key)inspect.dataset.setupReturn="true";
        const edit=ctx.readOnly?null:short("Edit "+s.name,"Edit","pen",()=>editService(ctx,s.id,save),"plain");
        body.append(el("article",{class:"catalogue-service","aria-label":s.name},
          block(row(el("strong",{},s.label),s.archived?tag("Archived"):null),
            note([s.name===s.label?"":s.name,names.length+" "+(names.length===1?"module":"modules"),s.owner].filter(Boolean).join(" · "))),
          block(note([mode==="unit"?"":s.unit,mode==="domain"?"":s.domains.join(", ")].filter(Boolean).join(" · ")||"—")),
          tools(edit,inspect,show)));
      }
    }
 }
 search.oninput=paint;
 content.append(el("div",{class:"catalogue-filter"},responsiveChoices(choices),search),summary,results);
 paint();
 if(cache.setupReturn){
   const target=results.querySelector("[data-setup-return]")||search;
   remember({setupReturn:null});
   target.focus({preventScroll:true});
   target.scrollIntoView({block:"nearest"});
 }
}

function editRequirement(ctx,original,save){
 const {a}=ctx;
 const req=original?{...original}:{id:"",service:"",module:"",operation:"",workflow:"",rule:"",test:"",owner:"",criteria:""};
 const id=input(req.id,{maxlength:80,placeholder:"REQ-001"});
 if(original)id.readOnly=true;
 const owner=input(req.owner,{maxlength:120,placeholder:"Team or role"});
 const criteria=el("textarea",{rows:4,maxlength:2000,placeholder:"What must be true for this requirement to pass?"});
 criteria.value=req.criteria;
 const reason=el("textarea",{rows:3,maxlength:600});
 reason.value=req.reason||"";
 let disposition=req.disposition||"";
 const explanation=block();
 const assessment=picker("Assessment",{"":"Assess from evidence",...requirementDispositions},disposition,value=>{
    if(disposition===value)return;
    disposition=value;
    attempt++;
    drawDetails();
 });
 const modules=block(),details=block(),evidence=block();
 const service=picker("Service",Object.fromEntries(a.services.map(s=>[s.name,s.name])),req.service,v=>{
    if(v===req.service)return;
    req.service=v;
    req.module="";
    resetLinks();
    drawModules();
 });
 if(original?.implementation)service.disabled=true;
 const belongs=m=>(m.service||ctx.services[0].name)===req.service;
 let library,attempt=0;
 function resetLinks(){
   req.test=req.workflow=req.operation=req.rule="";
   library=null;
   attempt++;
 }
 function drawModules(){
    const names=ctx.modules.filter(belongs).map(m=>m.name);
    modules.replaceChildren();
    if(original?.implementation)modules.append(field("Module",req.module||"Entire service"),
      note("Unlink source on the Source links page before changing this service or module."));
    else if(req.service && names.length)modules.append(label("Module",picker("Module",Object.fromEntries([["","Entire service"],...names.map(n=>[n,n])]),req.module,v=>{
       if(v===req.module)return;
       req.module=v;resetLinks();drawDetails();
    })));
    drawDetails();
 }
 function drawDetails(){
    assessment.disabled=!!req.test;
    explanation.replaceChildren();
    if(req.test)explanation.append(note("Unlink the saved test before recording an exception."));
    if(disposition)explanation.append(label("Reason",reason),
      note("Provide an owner and reason for the report. Keep credentials and private data out of this description."));
    details.replaceChildren();
    evidence.replaceChildren();
    if(!req.module)return;
    const m=ctx.modules.find(m=>belongs(m)&&m.name===req.module);
    const {workflows,operations,rules}=optionsFor(m);
    const choose=(title,prop,values)=>label(title,picker(title,Object.fromEntries([["","None"],...values.map(n=>[n,n])]),req[prop],v=>{
       req[prop]=v;
    }));
    if(workflows.length||req.workflow)details.append(choose("Transition","workflow",workflows));
    if(rules.length||req.rule)details.append(choose("Business rule","rule",rules));
    if(!req.test && (operations.length||req.operation))details.append(choose("API operation","operation",operations));
    if(req.test)details.append(field("Tested endpoint",req.operation),field("Test ID",req.test),
      button("Unlink test",null,()=>{req.test=req.operation="";drawDetails();evidence.querySelector("button")?.focus()}));
    if(disposition)return;
    if(!ctx.evidence){
      evidence.append(note("Open the source workspace to link saved API Studio tests."));
      return;
    }
    const status=el("p",{role:"status",class:"link-note"});
    const load=button("Load API tests","refresh",async()=>{
      const current=++attempt;
      load.disabled=true;status.textContent="Loading saved checks for "+req.service+"…";
      try{
         const result=await ctx.evidence(req.service);
         if(ctx.signal.aborted||current!==attempt||!load.isConnected)return;
         library=result.tests.filter(t=>t.module===req.module);
         drawDetails();
         evidence.querySelector("button")?.focus();
      }catch(error){
         if(current===attempt&&load.isConnected){
            load.disabled=false;status.textContent=error.message;
         }
      }
    });
    if(!library)evidence.append(load,status);
    else if(!library.length)evidence.append(note("No saved GET checks for this module. Save a check in API Studio for "+req.service+"."),load,status);
    else {
       const choices=Object.fromEntries([["","No linked test"],...library.map(t=>[t.id,t.collection+" / "+t.name])]);
       const tests=picker("API Studio test",choices,req.test,v=>{
         if(req.test===v)return;
         req.test=v;req.operation=library.find(t=>t.id===v)?.route||"";
         drawDetails();
         evidence.querySelector(".picker")?.focus();
       });
       evidence.append(label("API Studio test",tests));
       const selected=library.find(t=>t.id===req.test);
       if(req.test&&(!selected||selected.stale||!selected.result))evidence.append(note("Run this check in API Studio on the current source revision before preparing a report."));
       else evidence.append(note("A linked test supplies the endpoint. Loading tests does not run requests."));
    }
 }
 drawModules();
 const d=edit(ctx,original?"Edit "+original.id:"Add requirement","Save requirement",[
   row(label("Requirement ID",id),label("Owner",owner)),
   label("Acceptance criteria",criteria),label("Service",service),modules,details,evidence,
   label("Assessment",assessment),explanation
 ],()=>{
    req.id=id.value.trim(); req.owner=owner.value.trim(); req.criteria=criteria.value.trim();
    if(!req.id)throw Error("Enter a requirement ID.");
    if(!req.criteria)throw Error("Describe the acceptance criteria.");
    if(!req.service)throw Error("Choose the service responsible for this requirement.");
    if(req.test&&library&&!library.some(t=>t.id===req.test&&t.route===req.operation))throw Error("Select a current test or unlink the saved test.");
    const next={...req};
    if(disposition){
      if(!req.owner)throw Error("Enter the owner responsible for this decision.");
      if(!reason.value.trim())throw Error("Explain the reason for this decision.");
      next.disposition=disposition;
      next.reason=reason.value.trim();
    }else{
      delete next.disposition;
      delete next.reason;
    }
    save({...a,requirements:original?a.requirements.map(r=>r.id===original.id?next:r):[...a.requirements,next]},req.id);
 });
 d.classList.add("link-studio","requirement-editor");
 d.addEventListener("close",()=>attempt++,{once:true});
 (original?owner:id).focus();
}
function removeRequirement(ctx,req,save){
 const {a}=ctx;
 const error=el("p",{role:"alert"});
 const d=inScope(ctx,"Remove 1 requirement?",el("div",{class:"body"},
   el("strong",{},req.id),field("Responsible service",[req.service,req.module].filter(Boolean).join(" / ")),
   field("Acceptance criteria",req.criteria),req.test?field("Test link",req.test):null,
   req.disposition?field(requirementDispositions[req.disposition],req.reason):null,
   req.implementation?field("Source links to remove ("+req.implementation.files.length+")",req.implementation.files.map(f=>f.path).join(", ")):null,
   note("This removes the requirement from the project and future reports. Saved API tests and previous results remain available."),error));
 d.classList.add("catalogue-form");
 const cancel=button("Cancel",null,()=>d.close());
 d.append(el("footer",{},cancel,button("Remove 1 requirement",null,()=>{
    try{save({...a,requirements:a.requirements.filter(r=>r.id!==req.id)});d.close()}
    catch(e){error.textContent=e.message}
 },"danger")));
 cancel.focus();
}
const countLabel=(n,noun)=>n+" "+noun+(n===1?"":"s");

// A read-only review keeps the original filter when hidden. A later edit or
// workspace switch disposes of the review instead of reusing another source.
function reviewControl(ctx,fallback){
 let ids=[],job,drawer,body;
 const trigger=button("Review evidence","checklist",open);
 const progress=el("p",{class:"link-note",role:"status"});
 function refresh(){
   const label=job?"Show evidence review":"Review evidence";
   trigger.setAttribute("aria-label",label);
   trigger.querySelector("span").textContent=label;
   trigger.disabled=!ids.length&&!job;
   progress.hidden=!job||!!drawer?.open;
   progress.textContent=!job?"":job.review?"Evidence review ready for "+countLabel(job.ids.length,"requirement")+"."
      :job.failed?"Evidence review needs attention.":"Checking saved tests for "+countLabel(job.ids.length,"requirement")+"…";
 }
 function discard(){
   job?.controller.abort();
   job=undefined;
   refresh();
 }
 ctx.signal.addEventListener("abort",()=>{
   discard();
   if(drawer?.open)drawer.close();
 },{once:true});
 function open(){
   if(drawer?.open||ctx.signal.aborted||(!ids.length&&!job))return;
   const fresh=!job;
   if(fresh)job={ids:ids.slice(),total:ctx.a.requirements.length,profile:ctx.a.project.profile,controller:new AbortController()};
   const current=job;
   body=el("div",{class:"body"});
   const panel=drawer=modal("Evidence review",body);
   panel.classList.add("link-studio","catalogue-form","evidence-review");
   panel.addEventListener("close",()=>{
     if(drawer!==panel)return;
     drawer=undefined;
     if(job===current&&!current.hidden)discard();
     refresh();
     if(trigger.isConnected)(trigger.disabled?fallback:trigger)?.focus({preventScroll:true});
   },{once:true});
   current.hidden=false;
   if(fresh)load(current);
   else paint();
 }
 async function load(current){
   current.failed=false;
   current.review=undefined;
   paint();
   try{
     current.review=await evidenceReview({...ctx,signal:current.controller.signal},current.ids);
   }catch{
     current.failed=true;
   }
   if(job===current&&!ctx.signal.aborted)paint();
 }
 function paint(){
   refresh();
   if(!job||!drawer?.open)return;
   const current=job;
   body.replaceChildren(note(profiles[current.profile]+" · "+current.ids.length+" of "+
     countLabel(current.total,"requirement")));
   if(current.failed){
     body.append(workflowState("error","Review unavailable",
       "Check the selected workspace and your access before trying again. No evidence was exported.",
       [button("Retry lookup","refresh",()=>load(current))]));
   }else if(!current.review){
     body.append(workflowState("loading","Reading saved checks",
       "No tests will run. Hiding keeps this review open while you work on this page.",[
         button("Hide review",null,()=>{current.hidden=true;drawer.close()}),
         button("Cancel review",null,()=>{discard();drawer.close()}),
       ]));
   }else{
     results(current);
   }
 }
 function results(current){
   const review=current.review;
   const {counts}=review;
   let scope=counts.gaps?"gaps":"all";
   const list=el("div",{class:"catalogue-results"});
   const notice=el("p",{role:"status",class:"link-note"});
   const issue=el("p",{role:"alert"});
   const choices=el("div",{class:"catalogue-choices",role:"group","aria-label":"Evidence rows"});
   const gaps=button("Gaps",null,()=>{scope="gaps";show()});
   const all=button("All",null,()=>{scope="all";show()});
   choices.append(gaps,all);
   const download=(label,type)=>button("Download "+label,"download",()=>{
     if(job!==current||current.review!==review||!drawer?.open||ctx.signal.aborted)return;
     try{
       const format=label.toLowerCase();
       downloadFile("kimepop-evidence-"+scope+"-"+review.id+"."+format,type,serializeEvidence(review,scope,format));
       issue.textContent="";
     }catch{issue.textContent="Download failed. Retry from this review."}
   });
   const unavailable=review.rows.some(r=>r.state==="Lookup unavailable");
   const excluded=counts.notApplicable===counts.reviewed;
   const heading=excluded?"No applicable requirements":counts.gaps?countLabel(counts.gaps,"evidence gap"):"No evidence gaps";
   body.append(row(el("h3",{},heading),
     counts.responses?tag(countLabel(counts.responses,"response")):null,
     counts.notApplicable?tag(counts.notApplicable+" not applicable"):null));
   if(unavailable)body.append(button("Retry lookup","refresh",()=>load(current)));
   if(counts.gaps&&counts.gaps<counts.reviewed)body.append(responsiveChoices(choices));
   body.append(notice,tools(download("CSV","text/csv"),download("JSON","application/json")),issue,list,
     note(excluded?"Every selected requirement was marked not applicable by its owner. This review includes no test results.":
       "Saved checks as of "+new Date(review.created).toLocaleString()+
       ". A recorded response can include a failed assertion. Use the full report for requirement status."));
   function show(){
     gaps.setAttribute("aria-pressed",String(scope==="gaps"));
     all.setAttribute("aria-pressed",String(scope==="all"));
     const rows=scope==="all"?review.rows:review.rows.filter(r=>r.gap);
     notice.textContent="Downloads include "+countLabel(rows.length,scope==="all"?"reviewed requirement":"gap")+".";
     const records=group();
     list.replaceChildren(records);
     let offset=0;
     function more(){
       const start=offset;
       for(const r of rows.slice(offset,offset+50)){
         const title=row(el("strong",{},r.id),tag(r.state));
         const detail=note([r.service,r.module,r.operation].filter(Boolean).join(" · "));
         const evidence=r.runId?note([r.status===null?"No response":"HTTP "+r.status,"Assertion · "+r.assertion].join(" · ")):null;
         const ids=r.test?el("details",{class:"catalogue-slice"},el("summary",{},"Evidence IDs",icon("down")),
           block(field("Test ID",r.test),r.runId?field("Run ID",r.runId):null,
             r.source?field("Source revision",r.source):null,r.at?field("Recorded",r.at):null)):null;
         records.append(el("article",{class:"link-section","aria-label":r.id,tabindex:-1},title,detail,evidence,el("p",{},r.next),ids));
         offset++;
       }
       if(offset<rows.length){
         const next=button("Show more evidence","down",()=>{next.remove();more()});
         list.append(next);
       }
       if(start)records.children[start].focus();
     }
     more();
   }
   show();
 }
 return {trigger,progress,select(rows){ids=rows.map(r=>r.id);refresh()}};
}
function requirements(ctx,content,cache,remember,save){
 const {a}=ctx;
 const update=(next,id,anchor)=>{
   const position=anchor?{top:anchor.getBoundingClientRect().top,shown:anchor.closest(".link-group").childElementCount}:null;
   save(next);
   remember({reqReturn:id,reqPosition:position});
 };
 const add=ctx.readOnly?null:button("Add requirement","plus",()=>editRequirement(ctx,null,update),"primary");
 if(!a.requirements.length){
   content.append(workflowState("empty","No requirements yet","Link acceptance criteria to a service, module or saved API test.",add?[add]:[]));
   return;
 }
 const search=input(cache.reqFilter||"",{type:"text",role:"searchbox",maxlength:200,"aria-label":"Find requirements",placeholder:"ID or text"});
 const review=reviewControl(ctx,search);
 const area=block();
 const summary=el("p",{class:"link-note",role:"status"});
 const restore=cache.reqReturn,position=cache.reqPosition;
 if(restore)remember({reqReturn:null,reqPosition:null});
 function paint(returnTo){
   const query=search.value.trim().toLowerCase();
   remember({reqFilter:search.value});
   const state=r=>requirementDispositions[r.disposition]||(r.test?"Test linked":"Not verified");
   const found=a.requirements.filter(r=>[state(r),...Object.values(r),...(r.implementation?.files.map(f=>f.path)||[])].some(v=>typeof v==="string"&&v.toLowerCase().includes(query)));
   review.select(found);
   summary.textContent=found.length+" of "+countLabel(a.requirements.length,"requirement");
   // Keep the saved row in context, even if it was beyond the first page.
   const target=returnTo?found.findIndex(r=>r.id===returnTo):-1;
   const focus=(node,top)=>queueMicrotask(()=>{
     if(ctx.signal.aborted||!node.isConnected)return;
     node.focus();
     const main=node.closest("#editor"),bounds=main?.getBoundingClientRect();
     if(bounds&&Number.isFinite(top)&&top>=bounds.top&&top+node.offsetHeight<=bounds.bottom)
       main.scrollTop+=node.getBoundingClientRect().top-top;
   });
   const shown=returnTo&&Number.isSafeInteger(position?.shown)?position.shown:0;
   if(returnTo&&target<0&&a.requirements.some(r=>r.id===returnTo)){
     summary.textContent=returnTo+" no longer matches this search. "+summary.textContent;
     focus(search);
   }else if(returnTo&&!shown&&target>=50){
     summary.textContent="Added "+returnTo+". Search for its ID to find the new requirement. "+summary.textContent;
     focus(search);
   }
   if(!found.length){
      area.replaceChildren(workflowState("empty","No matching requirements","Try a different ID, service, owner or rule.",[
         button("Clear search",null,()=>{search.value="";paint();search.focus()})
      ]));return;
   }
   const list=group();
   area.replaceChildren(list);
   let offset=0;
   function more(){
     for(const r of found.slice(offset,Math.max(offset+50,shown))){
       const links=[r.workflow,r.rule,r.operation,r.implementation&&countLabel(r.implementation.files.length,"source file")].filter(Boolean);
       const copy=action("Copy ID for "+r.id,"copy",async()=>{
         try{await navigator.clipboard.writeText(r.id);notify("ID copied.")}catch{notify("Select the ID to copy it.")}
       });
       const edit=ctx.readOnly?null:short("Edit "+r.id,"Edit","pen",()=>editRequirement(ctx,r,(next,id)=>update(next,id,edit)));
       list.append(el("article",{class:"catalogue-requirement","aria-label":r.id},
         block(row(el("strong",{},r.id),tag(state(r)),copy),
           note([r.service,r.module,r.owner].filter(Boolean).join(" · ")),el("p",{},r.criteria),
           r.disposition?field("Owner-declared reason",r.reason):null,
           links.length?note(links.join(" · ")):null),
         ctx.readOnly?null:tools(edit,short("Remove "+r.id,"Remove",null,()=>removeRequirement(ctx,r,save),"plain"))));
       if(offset===target&&edit)focus(edit,position?.top);
       offset++;
     }
     if(offset<found.length){
       const next=button("Show more requirements","down",()=>{next.remove();more()});
       list.append(next);
     }
   }
   more();
 }
 search.oninput=()=>paint();
 content.append(el("div",{class:"catalogue-filter"},search,tools(review.trigger,add)),summary,review.progress,area);
 paint(restore);
}

// Local review is available only with a saved requirement and its exact,
// current API Studio run. Keep only the random receipt in this tab.
function acceptance(ctx,report,r,refresh){
 const version=reviewVersion(report,r.id);
 if(!version)return null;
 const key=["kimepop.acceptance",report.project.id,r.runId,r.id].join(".");
 const withdraw=r.review&&r.review.basis!=="withdraw";
 const title=withdraw?"Withdraw acceptance":"Review acceptance";
 const error=el("p",{role:"alert"});
 let pending,busy=false;
 try{pending=sessionStorage.getItem(key)}catch{}
 const trigger=short(title+" for "+r.id,title,null,open);
 const check=short("Check status for "+r.id,"Check status",null,()=>send(null));
 const unresolved=note("Outcome unknown. Check the saved decision before trying again.");
 const controls=tools(trigger,check);
 const sync=()=>{
    trigger.hidden=!!pending;
    check.hidden=!pending;
    unresolved.hidden=!pending;
    check.disabled=trigger.disabled=busy;
 };
 sync();
 const details=r.review?el("details",{class:"catalogue-slice"},
    el("summary",{},"Local review · "+reviewBasis[r.review.basis],icon("down")),
    field("Recorded",new Date(r.review.at).toLocaleString()),copyKey("review for "+r.id,r.review.id)):null;
 return block(details,unresolved,controls,error);

 function open(){
   if(busy||pending)return;
   let basis=withdraw?"withdraw":"inspection",checked=false;
   const status=el("p",{role:"alert"});
   const commit=button(withdraw?title:"Record acceptance",null,()=>send(d,basis),withdraw?"danger":"primary");
   commit.disabled=!withdraw;
   const lookup=button("Check status",null,()=>send(d),"primary");
   lookup.hidden=true;
   const close=button("Cancel",null,()=>d.close());
   const form=block(
     field("Acceptance criteria",r.criteria),field("Owner",r.owner),
     field("Saved check",r.service+" · "+r.operation+" · HTTP "+r.status),
     withdraw?note("This returns one requirement, "+r.id+", to Partially met. The saved test and previous review stay in the local history."):
        note("The saved check covers one assertion. This local review does not approve a release."),
     withdraw?null:label("How did you verify the remaining criteria?",picker("Verification method",
       {inspection:reviewBasis.inspection,execution:reviewBasis.execution},basis,value=>{basis=value})),
     withdraw?null:checkbox("I checked all acceptance criteria for "+r.id+".",false,value=>{
       checked=value;
       commit.disabled=!value||busy;
     },true));
   const d=inScope(ctx,withdraw?title+" for "+r.id+"?":"Review "+r.id,
     el("div",{class:"body"},form,status),el("footer",{},close,commit,lookup));
   d.classList.add("catalogue-form","acceptance-dialog");
   guardDialog(d,()=>r.id,()=>!pending&&!withdraw&&(checked||basis!=="inspection"),()=>busy);
   d.onProgress=message=>{
      form.inert=busy;
      commit.disabled=busy||!withdraw&&!checked;
      lookup.disabled=close.disabled=busy;
      commit.hidden=!!pending&&!busy||lookup.hidden===false;
      if(!busy&&pending){
         lookup.hidden=false;
         form.hidden=true;
         close.querySelector("span").textContent="Close";
         close.setAttribute("aria-label","Close review");
         lookup.focus();
      }
      status.textContent=message;
      if(message)status.scrollIntoView({block:"nearest"});
   };
 }
 async function send(d,basis){
   if(busy||ctx.signal.aborted||!!basis===!!pending)return;
   if(basis){
     const id=crypto.randomUUID();
     try{sessionStorage.setItem(key,id)}catch{
       d.onProgress("Allow tab storage to keep a receipt before recording this review.");
       return;
     }
     pending=id;
   }
   const id=pending;
   const update=message=>{
     sync();
     if(d?.open)d.onProgress(message);
     else error.textContent=message;
   };
   busy=true;
   update(basis?"Saving review…":"Checking status…");
   try{
     const receipt=await ctx.assess(r.service,{id,requirement:r.id,...basis?
       {verb:"record",version,basis,confirmed:true}:{verb:"status"}});
     if(ctx.signal.aborted)return;
     const complete=receipt?.state==="complete"&&receipt.decision?.id===id
       &&Object.hasOwn(reviewBasis,receipt.decision.basis)&&typeof receipt.current==="boolean";
     if(!complete&&(basis||receipt?.state!=="unconfirmed"))throw Error("Unknown receipt");
     forget();
     d?.close();
     refresh(r.id,complete?receipt.decision:null);
   }catch(err){
     busy=false;
     if(ctx.signal.aborted)return;
     if(basis&&err.httpStatus>=400&&err.httpStatus<500){
       forget();
       update("Review was not saved. "+err.message);
     }else update("Outcome unknown. Check status before attempting another review.");
   }
 }
 function forget(){
   try{if(sessionStorage.getItem(key)===pending)sessionStorage.removeItem(key)}catch{}
   pending=null;
 }
}

function documentation(ctx,content,show){
 let receipt;
 function refresh(id,decision){
   receipt={id,decision};
   prepare.click();
 }
 const {a}=ctx;
 const area=el("div",{class:"catalogue-results","aria-live":"polite"});
 const issue=el("p",{role:"alert"});
 if(!a.requirements.length){
   content.append(workflowState("empty","No requirements yet","Record at least one requirement to include a traceability matrix.",[
      button("Open requirements",null,()=>show("requirements"))
   ]));return;
 }
 const review=reviewControl(ctx);
 review.select(a.requirements);
 const prepare=button("Prepare report","checklist",async()=>{
    if(prepare.disabled||ctx.signal.aborted)return;
    prepare.disabled=true;
    const job=new AbortController();
    const stop=()=>job.abort();
    ctx.signal.addEventListener("abort",stop,{once:true});
    const cancel=button("Cancel report",null,()=>{
      if(job.signal.aborted)return;
      stop();
      area.replaceChildren(note("Report cancelled. No file was prepared."));
      prepare.disabled=false;
      prepare.focus();
    });
    const progress=el("span",{},"Checking ownership, route catalogues and saved API results.");
    area.replaceChildren(workflowState("loading","Preparing report",progress,[cancel]));
    try{
       const report=await prepareReport({...ctx,signal:job.signal,referenceProgress(index,total,name){
         progress.textContent="Reading API routes for "+name+" · "+index+" of "+total;
       }});
       if(job.signal.aborted)return;
       issue.textContent="";
       area.replaceChildren(summary(report),issue);
       if(receipt){
         const {id,decision}=receipt;
         receipt=null;
         const current=report.rows.find(r=>r.id===id)?.review;
         const msg=!decision?"No saved decision found for "+id+". Check the refreshed report.":
           decision.id!==current?.id?"A different review is now current for "+id+". See the refreshed result.":
             "Acceptance "+(decision.basis==="withdraw"?"withdrawn":"recorded")+" for "+id+".";
         const notice=el("p",{role:"status",tabindex:-1},msg);
         const result=[...area.querySelectorAll("[data-requirement]")].find(node=>node.dataset.requirement===id);
         (result||area).prepend(notice);
         notice.focus();
       }
    }catch(e){
       if(!job.signal.aborted)area.replaceChildren(workflowState("error","Report unavailable",e.message,[
          button("Review requirements",null,()=>show("requirements"))
       ]));
    }finally{
      ctx.signal.removeEventListener("abort",stop);
      if(!job.signal.aborted)prepare.disabled=false;
    }
 },"primary");
 function summary(report){
    const {counts,sections,rows}=report;
    const download=(name,format,type)=>button("Download "+name,null,()=>{
      try{
         downloadFile("kimepop-"+report.id+"."+format,type,serializeReport(report,format));
         issue.textContent="";
      }catch(error){issue.textContent="Could not prepare "+name+". "+error.message}
    });
    const list=group();
    for(const r of rows){
       const result=r.test?block(
          note([r.operation,r.status===null?"No HTTP response":"HTTP "+r.status,r.assertion].join(" · ")),
          el("details",{class:"catalogue-slice"},el("summary",{},"Test evidence",icon("down")),
            field("Test ID",r.test),field("Run ID",r.runId),field("Source revision",r.source),field("Recorded",r.at))):null;
       const entry=block(row(el("strong",{},r.id),tag(r.verdict)),note([r.service,r.module,r.owner].filter(Boolean).join(" · ")),
         r.disposition?field("Owner-declared reason",r.reason):null,result,acceptance(ctx,report,r,refresh));
       entry.dataset.requirement=r.id;
       list.append(entry);
    }
    return block(
      row(el("h3",{},"Report ready"),tag(report.basis)),
      note(countLabel(counts.endpoints,ctx.apiReference?"generated route":"projected route"),
        ctx.apiReference?" from local service catalogues. Confirm live paths in each service’s API documentation.":
          " from the design. Check generated documentation for configured paths and additional operations."),
      note(el("span",{},countLabel(counts.requirements,"requirement"))," · ",
        el("span",{},countLabel(counts.observations,"linked result"))," · ",
        el("span",{},countLabel(counts.checks,"distinct check"))),
      copyKey("report",report.id),note("Prepared "+new Date(report.created).toLocaleString()+". A passing assertion covers only part of the acceptance criteria."),
      tools(download("HTML","html","text/html"),download("Markdown","md","text/markdown"),download("CSV","csv","text/csv"),download("JSON","json","application/json")),
      note("CSV contains the requirements matrix. HTML, Markdown and JSON include all sections. Open HTML and choose Print to save a PDF."),
      el("details",{class:"catalogue-slice"},el("summary",{},"Included sections",icon("down")),
        group(...sections.map(s=>row(el("strong",{},s.title),tag(String(s.body.length)))))),
      el("h3",{},"Requirement results"),list);
 }
 content.append(el("div",{class:"catalogue-requirement"},
    block(el("h3",{},"Project report"),note([countLabel(a.services.length,"service"),countLabel(a.resources.length,"module")].join(" · "))),
    tools(review.trigger,prepare)),review.progress,
    note("Includes all services, archived items and current design edits. Saved checks are read from API Studio without making new API calls. Review the files before sharing."),area);
}
function catalogueTabs(tab,show){
 const tabs={services:"Catalogue",requirements:"Requirements",implementations:"Source links",documentation:"Documentation"};
 const choices=el("div",{class:"catalogue-choices",role:"group","aria-label":"Project catalogue view"});
 for(const [key,title] of Object.entries(tabs)){
   const btn=button(title,null,()=>{if(tab!==key)show(key)});
   btn.setAttribute("aria-pressed",String(tab===key));
   choices.append(btn);
 }
 return el("div",{role:"navigation",class:"catalogue-tabs","aria-label":"Project records"},responsiveChoices(choices));
}

export function projectCatalogue(ctx,tab,show){
 const {a}=ctx;
 const state=history.state?.graph?.catalogue;
 const cache=state?.id===a.project.id?state:{id:a.project.id};
 const remember=patch=>{
   Object.assign(cache,patch);
   history.replaceState({...history.state,graph:{...history.state?.graph,catalogue:cache}},"");
 };
 const save=next=>ctx.update(next,null,null,tab);
 const back=button("Service map","layers",()=>ctx.route("architecture",{projectId:a.project.id}));
 const head=tools(back,ctx.save?button("Review architecture","save",ctx.save,"primary"):null);
 const shell=el("section",{class:"project-catalogue"});
 const content=el("div",{class:"catalogue-page"});
 shell.append(el("header",{},block(el("h2",{},"Project catalogue"),note(a.project.name+" · "+profiles[a.project.profile]+" · v"+a.project.version)),head),content);
 ctx.root.append(shell);
 content.append(catalogueTabs(tab,show));
 if(tab==="requirements")requirements(ctx,content,cache,remember,save);
 else if(tab==="implementations")implementationLinks(ctx,content,cache,remember,save,update=>editRequirement(ctx,null,update));
 else if(tab==="documentation")documentation(ctx,content,show);
 else serviceList(ctx,content,cache,remember,save);
}
