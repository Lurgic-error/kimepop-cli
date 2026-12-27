// A report is a snapshot of the design plus checks observed in API Studio.
// One endpoint assertion cannot establish every acceptance criterion.
import {validateArchitecture, profiles, moduleGrant, requirementDispositions, generatedNames} from "./project-model.mjs";
import {fileIndex, compareImplementation, kinds as sourceKinds} from "./implementation-map.mjs";
import {defaultOperations, documentOperations, permissionName, permissionOf, transitionsFor} from "./domain.mjs";
import {moduleNaming} from "./design.mjs";

const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const sourceRevision=/^[a-f0-9]{64}$/;
const requireValue=(ok,detail)=>{if(!ok)throw Error(detail)};
const arrow=" → ";
const key=(owner,name)=>owner+"/"+name;
// API Studio stores a GET route template. Query strings and request values
// are not part of its identity and must never enter diagnostic exports.
const savedRoute=/^GET \/(?:[A-Za-z0-9_-]+|\{[A-Za-z0-9_]+\})(?:\/(?:[A-Za-z0-9_-]+|\{[A-Za-z0-9_]+\}))*$/;
function checkedModules({a,services,modules}){
 validateArchitecture(a,services,modules,moduleNaming);
 const map=new Map(modules.map(m=>[key(m.service||services[0].name,m.name),m]));
 // A count alone cannot detect a substituted module or a repeated ownership.
 requireValue(map.size===modules.length&&a.resources.length===modules.length&&
   services.every(s=>new Set(s.owns).size===s.owns.length)&&
   a.resources.every(r=>Array.isArray(map.get(key(r.service,r.name))?.fields)),
   "Reconcile service ownership and module totals before preparing a report.");
 // A repeated field can otherwise displace a different path while preserving
 // the total. Consume each registered path exactly once, including children.
 for(const r of a.resources){
   const paths=new Set(Object.keys(r.fields));
   const matches=(fields,prefix="")=>Array.isArray(fields)&&fields.every(f=>{
     if(typeof f.name!=="string"||f.name.includes(".")||!paths.delete(prefix+f.name))return false;
     return f.type!=="object"||matches(f.properties??[],prefix+f.name+".");
   });
   requireValue(matches(map.get(key(r.service,r.name)).fields)&&!paths.size,
     "Reconcile field identities in "+r.service+" / "+r.name+" before preparing a report.");
 }
 return map;
}
// Older saved designs locked the endpoint editor without serializing an
// empty action list. Match the import and generation defaults for those.
const actionsFor=m=>m.behavior?.actions??(m.lockedViews?.includes("endpoints")?[]:defaultOperations(m));
export function optionsFor(m){
 if(!m)return {operations:[],workflows:[],rules:[]};
 const policy=m.behavior?.workflowPolicy||{};
 const ops=actionsFor(m);
 return {
  operations:[...ops,...documentOperations(m).map(r=>r.name),...Object.keys(m.behavior?.customActions||{})],
  workflows:Object.entries(transitionsFor(m)).flatMap(([from,list])=>list.map(to=>from+arrow+to)),
  rules:(policy.rules||[]).map(r=>r.id)
 };
}
// Count the same declared business operations as the project report. These
// are definitions, not observations about a running API or granted access.
export function designCounts(design) {
 const result={fields:0,refs:0,children:0,workflows:0,transitions:0,rules:0,
   operations:0,explicit:0,defaults:0,unresolved:0};
 function visit(fields) {
   for(const f of fields){
     result.fields++;
     if(f.type==="ref"||f.type==="polymorphicRef")
       result.refs+=(f.arg||"").split(",").filter(Boolean).length;
     if(f.type==="object"&&Array.isArray(f.properties))visit(f.properties);
   }
 }
 for(const m of design.modules){
   if(m.name.includes("/")){
     result.children++;
     result.refs++; // A submodule has an implicit link to its parent in the diagram.
   }
   visit(m.fields);
   const {operations,workflows,rules}=optionsFor(m);
   if(m.statuses.length||rules.length)result.workflows++;
   result.transitions+=workflows.length;
   result.rules+=rules.length;
   for(const op of operations){
     result.operations++;
     const grant=permissionOf(op);
     const custom=m.behavior?.customActions?.[op];
     const specified=custom?custom.permission:m.behavior?.permissions?.[grant];
     const value=custom?specified:moduleGrant(m,grant);
     if(typeof value!=="string"||!permissionName.test(value))result.unresolved++;
     else if(specified)result.explicit++;
     else result.defaults++;
   }
 }
 return result;
}
// Keep one decision path for the strict report and the diagnostic review.
// A gap may be listed for repair without turning it into accepted evidence.
function libraryIndex(library) {
 if(!Array.isArray(library?.tests)) return null;
 const byId=new Map();
 for(const item of library.tests) {
   if(!item || typeof item.id!=="string")continue;
   if(byId.has(item.id)){byId.set(item.id,null);continue}
   const {module,route,stale,result}=item;
   // Each service may return at a different time. Retain just the reviewed
   // scalar fields, isolated from later updates to the caller's library.
   byId.set(item.id,{module,route,stale,result:result?{
     runId:result.runId,source:result.source,at:result.at,status:result.status,passed:result.passed,
   }:null});
 }
 return {byId,revision:library.revision};
}
function observation(req,options,library) {
 const {id,module,operation,workflow,rule,test}=req;
 const fail=(state,why)=>({state,error:id+" · "+why});
 if(module&&!options)return fail("Module unavailable","Module is unavailable.");
 if(workflow&&!options?.workflows.includes(workflow))return fail("Workflow changed","Review the selected workflow.");
 if(rule&&!options?.rules.includes(rule))return fail("Rule changed","Review the selected business rule.");
 const pending={runId:"",source:"",at:"",status:null,assertion:"Not verified",verdict:"Not verified"};
 if(!test){
   if(operation&&!options?.operations.includes(operation))return fail("Operation changed","Review the selected API operation.");
   if(req.disposition){
     const verdict=requirementDispositions[req.disposition];
     return {state:verdict,row:{...pending,verdict}};
   }
   return {state:"No linked test",row:pending};
 }
 if(!uuid.test(test))return fail("Invalid link","Link a saved API Studio test from the same workspace.");
 if(!library)return fail("Source required","Link a saved API Studio test from the same workspace.");
 if(library.unavailable)return fail("Lookup unavailable","Refresh the source workspace and try again.");
 const input=library.byId.get(test);
 if(!input)return fail(input===null?"Repeated test":"Missing test","The linked test is missing or repeated. Choose a current test.");
 if(!options||input.module!==module||input.route!==operation||!savedRoute.test(operation))
   return fail("Endpoint changed","The endpoint or its owning module has changed.");
 const {result}=input;
 const rerun="Run the linked test on the current source revision, then refresh.";
 if(input.stale!==false)return fail("Stale evidence",rerun);
 if(!result)return fail("No run",rerun);
 if(typeof library.revision!=="string"||!sourceRevision.test(library.revision)||result.source!==library.revision)return fail("Stale evidence",rerun);
 if(typeof result.runId!=="string"||!uuid.test(result.runId)||typeof result.at!=="string"||
    !Number.isFinite(Date.parse(result.at))||new Date(result.at).toISOString()!==result.at||
    typeof result.passed!=="boolean")
   return fail("Invalid result",rerun);
 const available=Number.isInteger(result.status)&&result.status>=100&&result.status<=599;
 // An unavailable listener cannot establish the cause of a missing response.
 if(!available&&(result.status!==null||result.passed))return fail("Invalid result","Missing or invalid response evidence.");
 return {state:available?"Response recorded":"No HTTP response",row:{
   source:result.source,at:result.at,runId:result.runId,status:result.status,
   assertion:available?(result.passed?"Met":"Not met"):"Not verified",
   verdict:available?(result.passed?"Partially met":"Not met"):"Not verified",
 }};
}
function requirementRows(selection,indexes){
 return selection.map(({req,options})=>{
   const result=observation(req,options,indexes.get(req.service));
   if(result.error)throw Error(result.error);
   return {...req,...result.row};
 });
}
function dictionary(modules) {
 const fields=[];
 function visit(s,m,list,parent=""){
   for(const f of list){
     const path=parent+f.name;
     const restricted=f.internal||f.updatable===false||f.options?.sensitive||["secret","encrypted"].includes(f.type)||
       f.mask||f.classification||f.readPermission||f.writePermission||f.inputOnly||f.visibleWhen||f.options?.visibleWhen||f.conditionalVisibility;
     fields.push([s,m,path,f.type+(f.array?"[]":""),f.required?"Yes":"No",restricted?"Restricted":f.type==="ref"?f.arg||"—":"—"]);
     if(!restricted&&f.type==="object")visit(s,m,f.properties||[],path+".");
   }
 }
 for(const m of modules)visit(m.service,m.name,m.fields);
 return fields;
}
const requirementColumns=["ID","Service","Module","Owner","Acceptance criteria","Workflow","Business rule","API operation","Test ID","Run ID","Source revision","Time (UTC)","HTTP","Assertion","Requirement status"];
const projection=r=>[r.id,r.service,r.module,r.owner,r.criteria,r.workflow,r.rule,r.operation,r.test,r.runId,r.source,r.at,r.status,r.assertion,r.verdict];
const section=(title,head,body)=>({title,head,body});
// Capture only identifiers needed for the reference. Never copy an admin
// response, schema defaults, example payloads or connection details into it.
const privateName=/password|credential|token|secret|authorization|privatekey|api[_-]?key|otp|passkey|recoverycodes|mfakey|deliverykey|sessioncookie|^_/i;
const fieldName=/^[A-Za-z][A-Za-z0-9_]{0,95}$/;
const apiPath=/^\/(?:[A-Za-z0-9_-]+|\{[A-Za-z][A-Za-z0-9_]*\})(?:\/(?:[A-Za-z0-9_-]+|\{[A-Za-z][A-Za-z0-9_]*\}))*$/;
const prefixPath=/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;
const routeMethods=new Set(["GET","POST","PATCH","PUT","DELETE"]);
const apiCheck=ok=>requireValue(ok,"Check the API reference, route ownership and permissions before exporting.");
const restrictedInput=f=>f.internal||f.inputOnly||f.updatable===false||f.mask||f.classification||f.classified||
  f.visibleWhen||f.options?.visibleWhen||f.conditionalVisibility||f.readPermission||f.writePermission||f.options?.sensitive||f.computed||f.numbering||
  ["secret","encrypted","numbering"].includes(f.type)||privateName.test(f.name);
function draftRoutes(m,base,id){
 const routes=[],actions=actionsFor(m);
 const add=(method,suffix,permission,contract)=>routes.push({
   method,path:base+suffix,id:method+" "+base+suffix,module:m.name,permission,contract
 });
 const item="/{"+id+"}";
 if(actions.includes("list"))add("GET","",moduleGrant(m,"read"));
 if(actions.includes("find"))add("GET",item,moduleGrant(m,"read"));
 if(actions.includes("find")||actions.includes("list"))add("GET","/lookup",moduleGrant(m,"read"));
 for(const [op,method,suffix] of [["create","POST",""],["update","PATCH",""],["archive","PATCH","/archive"],
   ["restore","PATCH","/restore"],["delete","DELETE",""],["changeStatus","PATCH","/status"]]){
   if(!actions.includes(op))continue;
   add(method,(op==="create"?"":item)+suffix,moduleGrant(m,op));
   if(m.behavior?.bulk!==false&&op!=="changeStatus")add(method,"/bulk"+suffix,moduleGrant(m,op));
 }
 for(const action of Object.values(m.behavior?.customActions||{})){
   // Summaries from older workspaces sometimes contain only the grant.
   if(!action.method||!action.path||!action.permission)continue;
   const record=!action.target||action.target==="record";
   const params=Object.entries(action.input||{}).map(([name,s])=>({name,type:s.type,required:s.required}));
   add(action.method,(record?item:"")+"/"+action.path,action.permission,action.method==="GET"?{query:params}:{body:params});
 }
 return routes;
}
function apiPlan(services,map,source,resources){
 const identities=new Map(resources.map(m=>[key(m.service,m.name),m.id]));
 const plan={source,size:0,services:[],operationIds:new Set(),coverage:section("API coverage",
   ["Service","Source","Prefix","Routes","Modules with routes","Source revision"],[]),
   reference:section("API reference",["Service","Module","Method","Path","Path parameters","Query","Body","Authentication","Permission","Source"],[])};
 for(const s of services){
   const service={name:s.name,runtime:s.runtime,modules:new Map()};
   const routes=[];
   for(const name of generatedNames(s)){
     const m=map.get(key(s.name,name));
     const hidden=new Set(),inputs=[];
     for(const f of m?.fields||[]){
       if(restrictedInput(f)||m.behavior?.computed?.[f.name])hidden.add(f.name);
       else inputs.push({name:f.name,type:f.type,array:!!f.array,required:!!f.required&&
         !Object.hasOwn(f.options||{},"default")&&!f.options?.dynamicDefault});
     }
     service.modules.set(name,{name,hidden,inputs,status:!!m?.statuses.length,resourceId:identities.get(key(s.name,name))});
     if(source||!m)continue;
     const mount=name.split("/").map((_,i,parts)=>{
       const owner=map.get(key(s.name,parts.slice(0,i+1).join("/")));
       return owner&&(owner.behavior?.basePath||moduleNaming(owner).path);
     });
     const {key:id}=moduleNaming(m);
     if(!mount.every(Boolean)||!id)continue;
     routes.push(...draftRoutes(m,"/api/v1/"+mount.join("/"),id));
   }
   plan.services.push(service);
   if(!source)appendReference(plan,service,{reportSource:{name:s.name,runtime:s.runtime,prefix:"/api/v1"},
     modules:[...service.modules.values()],routes});
 }
 return plan;
}
function parameterList(params,hidden){
 if(params==null)return "";
 apiCheck(Array.isArray(params)&&params.length<=1024);
 const seen=new Set(),names=[];
 for(const p of params){
   apiCheck(typeof p?.name==="string"&&fieldName.test(p.name)&&!seen.has(p.name));
   seen.add(p.name);
   if(hidden.has(p.name)||privateName.test(p.name)||p.sensitive||p.classified||["secret","encrypted"].includes(p.type))continue;
   const type=["string","number","integer","boolean","enum","date","datetime","decimal","uuid","text"].includes(p.type)?p.type:"value";
   names.push(p.name+" ("+type+(p.array?"[]":"")+(p.required===true?", required":"")+")");
 }
 return names.join(", ");
}
function bodyFor(r,m,suffix,runtime){
 if(r.method==="GET")return "";
 const go=runtime==="go";
 if(go&&r.method==="POST"&&/^\/\{\w+\}\/files$/.test(suffix))return "multipart/form-data · file (required)";
 const record=/^\/\{\w+\}$/.test(suffix);
 if(!r.contract&&r.method==="PATCH"&&/^\/\{\w+\}\/restore$/.test(suffix))
   return go?"Optional JSON · version (integer)":"";
 let params=r.contract?.body;
 if(!r.contract){
   if(!suffix&&r.method==="POST")params=m.inputs;
   else if(record&&r.method==="PATCH"){
     params=m.inputs.map(p=>({...p,required:false}));
     if(go)params.push({name:"version",type:"integer"});
   }else if((record&&r.method==="DELETE")||(r.method==="PATCH"&&/^\/\{\w+\}\/archive$/.test(suffix)))
     params=[{name:"reason",type:"string",required:true}];
   else if(r.method==="PATCH"&&/^\/\{\w+\}\/status$/.test(suffix))
     params=[{name:"status",type:"string"}];
 }
 const inputs=parameterList(params,m.hidden);
 return inputs?"JSON · "+inputs:"JSON";
}
function appendReference(plan,service,info,linked=[]){
 const {name,runtime,modules}=service;
 const {reportSource:owner,revision,routes}=info;
 const prefix=owner?.prefix;
 apiCheck(owner?.name===name&&owner.runtime===runtime&&typeof prefix==="string"&&prefix.length<=1024&&prefixPath.test(prefix)&&
   (!plan.source||(typeof revision==="string"&&sourceRevision.test(revision)&&typeof info.dev==="boolean"))&&
   Array.isArray(routes)&&Array.isArray(info.modules)&&info.modules.length===modules.size);
 const seen=new Set(),mounts=new Map(),owners=new Map(),index=new Map();
 for(const m of info.modules){
   apiCheck(modules.has(m.name)&&!seen.has(m.name));
   seen.add(m.name);
   const captured=modules.get(m.name);
   if(m.base!==undefined)captured.base=m.base;
   if(m.idField!==undefined)captured.idField=m.idField;
   for(const f of m.writeOnly||[])captured.hidden.add(f.name);
   if(plan.source){
     // Only document a writable property when the captured design and the
     // caller's public service projection both include the same field.
     const allowed=new Map();
     for(const f of m.fields||[]){
       if(restrictedInput(f))captured.hidden.add(f.name);
       else allowed.set(f.name,f.type);
     }
     captured.inputs=captured.inputs.filter(p=>allowed.get(p.name)===p.type&&!captured.hidden.has(p.name));
   }
 }
 for(const r of routes){
   const m=modules.get(r.module);
   apiCheck(m&&routeMethods.has(r.method)&&typeof r.path==="string"&&r.path.length<=2048&&apiPath.test(r.path)&&
     r.path.startsWith(prefix+"/")&&r.id===r.method+" "+r.path&&!index.has(r.id));
   const depth=m.name.split("/").length;
   const root=r.path.slice(prefix.length+1).split("/").slice(0,depth);
   apiCheck(root.length===depth&&root.every(s=>!s.includes("{")));
   const base=prefix+"/"+root.join("/");
   apiCheck((m.base===undefined||m.base===base)&&(!mounts.has(m.name)||mounts.get(m.name)===base)&&
     (!owners.has(base)||owners.get(base)===m.name));
   mounts.set(m.name,base);
   owners.set(base,m.name);
   index.set(r.id,r);
 }
 const source=plan.source?"Generated catalogue":"Design projection";
 for(const r of routes){
   const m=modules.get(r.module),base=mounts.get(r.module),suffix=r.path.slice(base.length);
   const params=[...r.path.matchAll(/\{(\w+)\}/g)].map(match=>match[1]);
   apiCheck(params.length===new Set(params).size&&params.every(id=>fieldName.test(id)&&!privateName.test(id)&&!m.hidden.has(id)));
   if(params.length&&m.idField!==undefined)apiCheck(params[0]===m.idField);
   const parent=m.name.includes("/")&&mounts.get(m.name.slice(0, m.name.lastIndexOf("/")));
   if(parent)apiCheck(base.startsWith(parent+"/"));
   const permissions=new Set([r.permission]);
   if(r.contract?.read!==undefined)permissions.add(r.contract.read);
   if(r.synthetic){
     const find=index.get("GET "+base+"/{"+params[0]+"}");
     apiCheck(runtime==="node"&&find?.module===r.module&&r.method==="GET");
     permissions.add(find.permission);
     if(r.permission==="console:downloadFile")permissions.add("console:listFiles");
     if(r.permission==="console:auditExport")permissions.add("console:audit");
   }
   apiCheck([...permissions].every(p=>typeof p==="string"&&p.length<=256&&permissionName.test(p)));
   let query=parameterList(r.contract?.query,m.hidden);
   if(!query&&r.method==="GET"&&!suffix)
     query=["page (integer)","limit (integer)","sort","includeArchived (boolean)",
       ...(runtime==="go"?["q","isArchived (boolean)"]:[]),...(m.status?["status"]:[])].join(", ");
   if(r.method==="GET"&&suffix==="/lookup")query="ids, q";
   const body=bodyFor(r,m,suffix,runtime);
   const row=[name,r.module,r.method,r.path,params.join(", "),query,body,
     info.dev?"Development mode":"Authenticated account",[...permissions].join(" + "),r.synthetic?"Managed extension":source];
   // Match the workspace operation directory using the captured module ID
   // and the checked suffix. Neither an API prefix nor a renamed parameter
   // is a new operation. Keep the full current route for requests and grants.
   const operationId=m.resourceId && m.resourceId+"/"+r.method+suffix.replace(/\{\w+\}/g,"{}");
   if(operationId){
     apiCheck(!plan.operationIds.has(operationId));
     if(!plan.operationIds.size){
       plan.reference.head.push("Operation ID");
       for(const prior of plan.reference.body)prior.push("");
     }
     plan.operationIds.add(operationId);
   }
   if(plan.operationIds.size)row.push(operationId||"");
   // Bound text before building the HTML and Markdown versions. A report
   // that exceeds the local document budget must never look complete.
   plan.size+=row.reduce((size,v)=>size+v.length,0);
   requireValue(plan.size<=16*1024*1024,"The API reference exceeds the local report size limit. Review the service catalogues separately.");
   plan.reference.body.push(row);
 }
 for(const entry of linked)
   requireValue(entry.source===revision&&index.get(entry.operation)?.module===entry.module,
     "The linked check and API reference no longer identify the same source route. Refresh the project.");
 plan.coverage.body.push([name,source,prefix,routes.length,mounts.size+" of "+modules.size,revision||""]);
}
function traceability(rows){
 const declared=rows.some(r=>r.disposition),reviewed=rows.some(r=>r.review);
 const columns=[...requirementColumns,...declared?["Owner-declared reason"]:[],
   ...reviewed?["Local review","Review ID","Reviewed (UTC)"]:[]];
 return section("Requirements traceability",columns,rows.map(r=>[
   ...projection(r),...declared?[r.reason||""]:[],
   ...reviewed?[r.review?reviewBasis[r.review.basis]:"",r.review?.id||"",r.review?.at||""]:[],
 ]));
}
function serviceChecks(services){
 const identity=services.find(s=>s.identity);
 const checks=services.map(s=>{
   const node=s.runtime==="node";
   const cli=node?"kimepop":"kimepop-go";
   const scope=s.database==="mongodb"?"Review document fields and collection indexes.":
     node?"Review the document model and separate physical indexes.":"Review SQL where the compiler supplies it.";
   const signIn=s.identity?"Check signing and account settings. For an empty directory use Users & authentication → Set up administrator.":
     identity?"Check issuer, audience and trust settings with "+identity.name+" before sign-in.":"Confirm the configured sign-in provider and required grants.";
   return [s.name,s.database,cli+" doctor",node?"npm test":"kimepop-go test",cli+" migrate diff --json",scope,signIn];
 });
 return section("Service checks",["Service","Database","Setup check","Local tests","Offline preview","Review","Access"],checks);
}
function sections(ctx) {
 const a=ctx.a;
 const modules=ctx.modules.map(m=>({...m,service:m.service||ctx.services[0].name}));
 const services=new Map(ctx.services.map(s=>[s.name,s]));
 const serviceNames=new Map(a.services.map(s=>[s.id,s.name]));
 const serviceIds=new Map(a.services.map(s=>[s.name,s.id]));
 const withDomain=a.resources.some(m=>m.logicalDomain);
 const resources=section("Module catalogue",["Service","Module","Module status","Service ID","Module ID",...(withDomain?["Logical domain"]:[])],
   a.resources.map(m=>[m.service,m.name,m.archived?"Archived":"Active",serviceIds.get(m.service),m.id,
     ...(withDomain?[m.logicalDomain||"—"]:[])]));
 const boundaries=a.services.map(s=>{
    const spec=services.get(s.name);
    return [s.name,s.label,s.owner,s.unit,s.domains.join(", "),spec.runtime,spec.database,spec.owns.length,
      spec.identity?generatedNames(spec).slice(spec.owns.length).join(", "):"",s.archived?"Archived":"Active"];
 });
 const workflow=[],permissions=[],routes=[],delivery=[],relations=[];
 for(const m of modules){
    const name=m.service+" / "+m.name;
    const {operations,workflows,rules}=optionsFor(m);
    const collection=m.behavior?.basePath||moduleNaming(m).path;
    routes.push([name,collection||"—",operations.join(", ")]);
    for(const op of operations){
       const grant=permissionOf(op);
       permissions.push([name,op,m.behavior?.customActions?.[op]?.permission||moduleGrant(m,grant)]);
    }
    if(m.statuses.length||rules.length)workflow.push([name,m.statuses.join(", "),workflows.join(", "),rules.join(", ")]);
 }
 for(const r of a.relations||[]){
   relations.push([serviceNames.get(r.from),serviceNames.get(r.to)||r.to,r.kind,r.contract,r.version,
     r.proposal?"Proposed":r.contract?"Declared":"Unresolved"]);
 }
 for(const l of a.integrations){
   delivery.push([l.id,l.source+" / "+l.sourceModule,l.target+" / "+l.targetModule,l.protocol,l.trigger,
     l.topic||l.path,l.permission,l.version,l.enabled?"Enabled":"Disabled"]);
 }
 const guidance=[
   ["Environment setup","Open a trusted service. In Database connections, test its dedicated profile. In Environment, configure authentication and local settings. Keep private values outside the design. Initialize only an empty database."],
   ["Administration","Check the service’s access instructions below. Sign in with an authorized account. Verify role assignments and the selected tenant before opening records or changing access."],
   ["Development","Run each check from the selected service folder using isolated test settings. Review schema changes and affected files before saving. Preserve authored work and inspect skipped tests. The service checks below are suggested commands. See Test results for recorded outcomes."],
   ["API documentation","API coverage names each source and prefix. Design projections use the default prefix and omit generated extensions and IAM presets. Generated routes follow local documentation and settings. Managed extensions require the console. Check /docs on the running service for live mounts and detailed schemas. Path parameters are required. Record, field and tenant policies still apply."],
   ["Migration","Preview source changes offline. In Migrations & backfills → Review schema, compare the intended database. Resolve drift, inspect affected rows and verify a backup before approving changes. Check Migration history after applying."],
   ["Source recovery","After an interrupted save, use Check source status before retrying. For an eligible change choose Review source restore. Compare the files and preserve later edits. Database records require separate recovery."],
   ["Data recovery","Pause writes and check pending receipts. Use Backups & restore → Restore copy with an authorized backup and a separate target. Verify counts, schema, later writes and audit history before switching back."],
 ];
 return {catalogue:[
   section("Service catalogue",["Service","Display name","Owner","Unit","Domains","Runtime","Database","Business modules","IAM modules","Catalogue status"],boundaries),
   section("System architecture",["From","To","Kind","Contract","Version","Status"],relations),
   section("Integration catalogue",["ID","Source","Target","Protocol","Trigger","Contract","Permission","Version","Delivery"],delivery),
   section("Database dictionary",["Service","Module","Field","Type","Required","Reference or access"],dictionary(modules)),
   section("API operations",["Service / module","Collection segment","Operations"],routes),
   section("Workflow definitions",["Service / module","States","Transitions","Rule IDs"],workflow),
   section("Operation permissions",["Service / module","Operation","Declared or default grant"],permissions),
 ],resources,guide:section("Project guide",["Topic","Instructions"],guidance),instructions:serviceChecks(ctx.services)};
}
const reports=new WeakSet();
// Keep concurrency tokens out of every report and diagnostic export.
const reviewVersions=new WeakMap();
export const reviewBasis=Object.freeze({inspection:"Source inspection",execution:"Manual test",withdraw:"Withdrawn"});
export const reviewVersion=(report,id)=>reviewVersions.get(report)?.get(id);

function attachReviews(name,rows,data,assessments){
 const message="The requirement review and saved check no longer match. Refresh the report.";
 const eligible=new Map(rows.filter(r=>r.assertion==="Met"&&r.owner?.trim()).map(r=>[r.id,r]));
 requireValue(Array.isArray(data?.rows)&&data.rows.length===eligible.size,message);
 for(const item of data.rows){
   const row=eligible.get(item?.id),d=item?.decision;
   requireValue(row&&row.service===name&&item.test===row.test&&item.run===row.runId&&item.source===row.source
     &&typeof item.version==="string"&&sourceRevision.test(item.version)&&!assessments.has(row.id),message);
   eligible.delete(row.id);
   if(d!==null)requireValue(d&&typeof d.id==="string"&&uuid.test(d.id)&&typeof d.basis==="string"&&Object.hasOwn(reviewBasis,d.basis)
     &&typeof d.at==="string"&&Number.isFinite(Date.parse(d.at))&&new Date(d.at).toISOString()===d.at,message);
   assessments.set(row.id,{version:item.version,review:d&&{id:d.id,at:d.at,basis:d.basis}});
 }
}
function freeze(value){
 if(!value||typeof value!=="object"||Object.isFrozen(value))return value;
 for(const item of Object.values(value))freeze(item);
 return Object.freeze(value);
}
// Capture only the projection used by the report. No request bodies, private
// test libraries, credentials or draft objects are retained in the manifest.
function capture(ctx,source=false){
 const map=checkedModules(ctx);
 const {project,requirements}=ctx.a;
 requireValue(requirements.length,"Add at least one requirement to prepare a traceability report.");
 const definitions=new Map(),selected=new Set();
 const selection=requirements.map(r=>{
   const k=key(r.service,r.module);
   if(!definitions.has(k))definitions.set(k,r.module?optionsFor(map.get(k)):null);
   if(r.test)selected.add(r.service);
   return {req:structuredClone(r),options:definitions.get(k)};
 });
 return {project:{...project},selection,selected,...sections(ctx),api:apiPlan(ctx.services,map,source,ctx.a.resources)};
}
function compile({project,selection,catalogue,resources,guide,instructions,api,files},indexes,assessments=new Map()){
 const rows=requirementRows(selection,indexes);
 const references=[];
 for(const {req} of selection){
   if(!req.implementation)continue;
   const result=compareImplementation(req,files);
   requireValue(["unchecked","matched"].includes(result.status),req.id+" · Review changed or missing source files in Source links before preparing the report.");
   for(const f of result.files)references.push([req.id,req.service,req.module,sourceKinds[req.implementation.kind],
     req.implementation.dependency,f.path,f.sha256,result.status==="matched"?"Matched":"Unchecked"]);
 }
 const links=references.length?[section("Source links",["Requirement","Service","Module","Behavior","Dependency","Relative file","SHA-256","File check"],references)]:[];
 for(const row of rows){
   const review=assessments.get(row.id)?.review;
   if(review){
     row.review=review;
     if(review.basis!=="withdraw")row.verdict="Met";
   }
 }
 const tests=rows.filter(r=>r.test);
 const checks=new Set(tests.map(r=>key(r.service,r.test))).size;
 const results=section("Test results",["Requirement","Operation","Run ID","Source revision","Time (UTC)","HTTP","Assertion"],
   tests.map(r=>[r.id,r.operation,r.runId,r.source,r.at,r.status,r.assertion]));
 const report=freeze({
   id:crypto.randomUUID(),created:new Date().toISOString(),
   project,profile:profiles[project.profile],basis:checks?"Design with saved API checks":api.source?"Design with generated routes":"Design only",
   counts:{services:catalogue[0].body.length,modules:resources.body.length,
     requirements:rows.length,observations:tests.length,checks,endpoints:api.reference.body.length},
   rows,sections:[traceability(rows),...catalogue,...links,api.coverage,api.reference,results,resources,guide,instructions],
 });
 reports.add(report);
 reviewVersions.set(report,new Map([...assessments].map(([id,d])=>[id,d.version])));
 return report;
}
export function projectReport(ctx,evidence=new Map()){
 const plan=capture(ctx),indexes=new Map();
 for(const service of plan.selected)indexes.set(service,libraryIndex(evidence.get(service)));
 return compile(plan,indexes);
}
export async function prepareReport(ctx){
 const check=()=>requireValue(!ctx.signal?.aborted,"Report closed.");
 check();
 const plan=capture(ctx,!!ctx.apiReference),indexes=new Map(),assessments=new Map();
 if(ctx.sourceInventory && plan.selection.some(({req})=>req.implementation)){
   plan.files=fileIndex(await ctx.sourceInventory());
   check();
 }
 if(plan.selected.size&&!ctx.evidence)throw Error("Open the source workspace to check the linked tests.");
 for(const service of plan.selected){
   try {
     indexes.set(service,libraryIndex(await ctx.evidence(service)));
   } catch {
     check();
     throw Error("Could not load saved checks for "+service+". Check your access and reopen the current source workspace.");
   }
   check();
 }
 if(plan.api.source){
   const linked=new Map();
   for(const row of requirementRows(plan.selection,indexes))if(row.test){
     if(!linked.has(row.service))linked.set(row.service,[]);
     linked.get(row.service).push(row);
   }
   for(const service of plan.api.services){
     let catalogue;
     try{
       ctx.referenceProgress?.(plan.api.coverage.body.length+1,plan.api.services.length,service.name);
       catalogue=await ctx.apiReference(service.name);
     }catch{
       check();
       throw Error("Could not load the API reference for "+service.name+". Check access and reopen the source workspace.");
     }
     check();
     appendReference(plan.api,service,catalogue,linked.get(service.name));
     const entries=linked.get(service.name);
     if(ctx.assess&&entries?.some(r=>r.assertion==="Met"&&r.owner?.trim())){
       const data=await ctx.assess(service.name,{verb:"list"});
       check();
       attachReviews(service.name,entries,data,assessments);
     }
   }
   try{
     await ctx.confirmReference?.();
   }catch{
     check();
     throw Error("The API reference could not be confirmed. Refresh the source workspace.");
   }
   check();
 }
 return compile(plan,indexes,assessments);
}
function string(v){return v===null||v===undefined||v===""?"—":String(v)}
const html=v=>string(v).replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;").replaceAll("\n","<br>");
const md=v=>string(v).replace(/([\\|\x60_*[\]<>!#])/g,"\\$1").replace(/\s*\n\s*/g," ");
function csv(v){
 const value=string(v);
 return '"'+(/^[\s\uFEFF]*[=+\-@]/.test(value)?"'":"")+value.replaceAll('"','""')+'"';
}
function visibleColumns({head,body}){return head.flatMap((_,i)=>body.some(row=>string(row[i])!=="—")?[i]:[])}
const reviews=new WeakSet();
const nextSteps={
 "Not applicable":"Review the owner’s scope decision if the project changes.",
 "Blocked by external dependency":"Follow up with the owner about the dependency before testing.",
 "No linked test":"Link a saved API Studio check for this requirement.",
 "Invalid link":"Unlink this reference and choose a saved test.",
 "Source required":"Open the source workspace for this project.",
 "Lookup unavailable":"Check access to the service and retry the lookup.",
 "Missing test":"Choose a test in this service or restore the saved check.",
 "Repeated test":"Resolve the repeated test ID in API Studio.",
 "Endpoint changed":"Review the module and endpoint, then relink the test.",
 "No run":"Run the saved test in API Studio.",
 "Stale evidence":"Run the current test on the current source revision.",
 "Invalid result":"Check the local run history and run the test again.",
 "No HTTP response":"Check service readiness and inspect the saved run.",
 "Workflow changed":"Review the selected workflow transition.",
 "Rule changed":"Review the selected business rule.",
 "Operation changed":"Select a current API operation.",
 "Module unavailable":"Review the owning module.",
};
function reviewRow(req,options,index){
 const {state,row}=observation(req,options,index);
 const observed=state==="Response recorded";
 // This diagnostic export deliberately omits free text, owner names,
 // test definitions, approval data, response bodies and transport errors.
 return {
   id:req.id,service:req.service,module:req.module,
   operation:savedRoute.test(req.operation)||options?.operations.includes(req.operation)?req.operation:"",
   test:uuid.test(req.test)?req.test:"",
   runId:row?.runId||"",source:row?.source||"",
   at:row?.at?new Date(row.at).toISOString():"",status:row?.status??null,
   state,assertion:row?.assertion||"Not verified",gap:!observed&&state!=="Not applicable",
   next:observed
     ?row.assertion==="Met"?"Review the remaining acceptance criteria.":"Inspect the failed assertion in API Studio."
     :nextSteps[state],
 };
}
export async function evidenceReview(ctx,ids){
 const {a}=ctx;
 const byModule=checkedModules(ctx);
 const byId=new Map(a.requirements.map(req=>[req.id,req]));
 requireValue(Array.isArray(ids)&&ids.length&&ids.length===new Set(ids).size&&ids.every(id=>byId.has(id)),
   "Choose current requirements from this project.");
 const project={id:a.project.id,profile:a.project.profile};
 const requirements=byId.size;
 // Capture the filter result and endpoint definitions before the first read.
 const definitions=new Map();
 const selection=ids.map(id=>{
   const req=structuredClone(byId.get(id));
   const name=key(req.service,req.module);
   if(!definitions.has(name)){
     const m=byModule.get(name);
     definitions.set(name,m?optionsFor(m):null);
   }
   return {req,options:definitions.get(name)};
 });
 const check=()=>requireValue(!ctx.signal?.aborted,"Evidence review closed.");
 const indexes=new Map();
 check();
 for(const {req} of selection){
   if(!req.test||!uuid.test(req.test)||!ctx.evidence||indexes.has(req.service))continue;
   let library;
   try{
     library=await ctx.evidence(req.service);
   }catch(error){
     check();
     requireValue(!error?.httpStatus||error.httpStatus>=500,
       "The service selection or access changed. Reopen the workspace before reviewing evidence.");
   }
   check();
   indexes.set(req.service,libraryIndex(library)||{unavailable:true});
 }
 const files=ctx.sourceInventory&&selection.some(({req})=>req.implementation)?fileIndex(await ctx.sourceInventory()):null;
 check();
 const rows=selection.map(({req,options})=>{
   const row=reviewRow(req,options,indexes.get(req.service));
   const issue={missing:"Source file missing",changed:"Source changed",unchecked:"Source unchecked"}[compareImplementation(req,files).status];
   return issue?{...row,state:issue,gap:true,next:"Review the linked files in the source workspace."}:row;
 });
 const gaps=rows.filter(row=>row.gap).length;
 const notApplicable=rows.filter(row=>row.state==="Not applicable").length;
 const responses=rows.filter(row=>row.state==="Response recorded").length;
 const review=freeze({id:crypto.randomUUID(),created:new Date().toISOString(),project,
   counts:{requirements,reviewed:rows.length,gaps,responses,...(notApplicable&&{notApplicable})},rows});
 reviews.add(review);
 return review;
}
export function serializeEvidence(review,scope,format){
 requireValue(reviews.has(review),"Use an original evidence review.");
 requireValue(scope==="gaps"||scope==="all","Choose gaps or all reviewed requirements.");
 const rows=scope==="gaps"?review.rows.filter(row=>row.gap):review.rows;
 const counts={...review.counts,exported:rows.length};
 if(format==="json")return JSON.stringify({...review,scope,counts,rows},null,2);
 requireValue(format==="csv","Choose CSV or JSON for this review.");
 const head=["Requirement","Project ID","Profile","Review ID","Captured (UTC)","Scope","Service","Module",
   "Operation","Test ID","Run ID","Source revision","Recorded (UTC)","HTTP","Evidence","Assertion","Next action"];
 const body=rows.map(r=>[r.id,review.project.id,review.project.profile,review.id,review.created,scope,r.service,r.module,
   r.operation,r.test,r.runId,r.source,r.at,r.status,r.state,r.assertion,r.next]);
 const columns=body.length?visibleColumns({head,body}):[0,14,16];
 return [head,...body].map(row=>columns.map(i=>csv(row[i])).join(",")).join("\r\n")+"\r\n";
}
export function serializeReport(report,format){
 const {project,counts,rows,sections}=report;
 const total=title=>sections.find(s=>s.title===title)?.body.length;
 requireValue(counts.services===total("Service catalogue")&&counts.services===total("Service checks")&&
   counts.services===total("API coverage")&&counts.endpoints===total("API reference")&&
   counts.modules===total("API operations")&&counts.modules===total("Module catalogue")&&
   counts.requirements===rows.length&&counts.observations===total("Test results")&&
   counts.checks===new Set(rows.filter(r=>r.test).map(r=>key(r.service,r.test))).size,
   "The report totals changed. Prepare a new report.");
 requireValue(reports.has(report),"Use an original report manifest. Verification claims cannot be edited.");
 if(format==="json")return JSON.stringify(report,null,2);
 if(format==="csv"){
   const matrix=sections[0],visible=visibleColumns(matrix);
   const line=(row)=>visible.map(i=>row[i]);
   return "\ufeff"+[["Report ID",...line(matrix.head),"Project ID","Scope","Linked results","Distinct checks"],
     ...matrix.body.map(row=>[report.id,...line(row),project.id,report.basis,counts.observations,counts.checks])]
     .map(row=>row.map(csv).join(",")).join("\r\n")+"\r\n";
 }
 const title=project.name+" · "+project.version;
 const count=(n,label)=>n+" "+label+(n===1?"":"s");
 const caption=[report.profile,count(counts.services,"service"),count(counts.modules,"business module"),
   count(counts.requirements,"requirement"),count(counts.observations,"linked result"),count(counts.checks,"distinct check")].join(" · ");
 const time="Prepared "+report.created+" · Report "+report.id+" · Project "+project.id+" · "+report.basis;
 const context="Each result refers to the recorded source revision. A passing API assertion covers only part of a requirement. Review the other acceptance criteria separately."+
   (rows.some(r=>r.review)?" A Met requirement also has an explicit local developer review for this revision and test run. It grants no deployment or workflow approval.":"")+
   (rows.some(r=>r.disposition)?" The owner declares exceptions and blockers. These entries carry no test result.":"");
 if(format==="md"){
    const out=["# "+md(title),md(caption),md(time),md(context)];
    for(const s of sections){
      const ids=visibleColumns(s);
      const line=row=>"| "+ids.map(i=>md(row[i])).join(" | ")+" |";
      out.push("## "+s.title,s.body.length?[line(s.head),line(s.head.map(()=>"---")),...s.body.map(line)].join("\n"):"None recorded.");
    }
    return out.join("\n\n")+"\n";
 }
 requireValue(format==="html","Choose a report format.");
 const list=sections.map(s=>{
   const ids=visibleColumns(s);
   const line=(row,t)=>"<tr>"+ids.map(i=>"<"+t+(t==="th"?' scope="col"':"")+">"+html(row[i])+"</"+t+">").join("")+"</tr>";
   return "<section><h2>"+html(s.title)+"</h2>"+(s.body.length?'<div role="region" tabindex="0" aria-label="'+html(s.title)+'"><table><thead>'+line(s.head,"th")+"</thead><tbody>"+s.body.map(row=>line(row,"td")).join("")+"</tbody></table></div>":"<p>None recorded.</p>")+"</section>";
 }).join("");
 return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; style-src &#39;unsafe-inline&#39;"><title>'+html(title)+'</title><style>body{margin:clamp(12px,3vw,48px);font:1rem/1.5 system-ui;overflow-wrap:anywhere;color-scheme:light dark;background:Canvas;color:CanvasText}h1,h2{letter-spacing:-.025em;line-height:1.25}h2{margin-top:2rem}div{overflow:auto;border:1px solid color-mix(in srgb,CanvasText 24%,Canvas);border-radius:12px}table{border-collapse:collapse;width:100%;font-size:.9rem;font-variant-numeric:tabular-nums}th,td{text-align:left;padding:.75rem;min-width:7rem;max-width:27rem;vertical-align:top}tr:nth-child(even),th{background:color-mix(in srgb,CanvasText 6%,Canvas)}@media print{table{font-size:8pt;table-layout:fixed}th,td{padding:2pt;min-width:0}div{overflow:visible}tr{break-inside:avoid}}</style><main><h1>'+html(title)+'</h1><p>'+html(caption)+'</p><p>'+html(time)+'</p><p>'+html(context)+'</p>'+list+"</main></html>";
}
