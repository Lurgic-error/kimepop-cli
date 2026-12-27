// The editor models one scoped, versioned create request on a module event.
// Runtime code, credentials and approval belong to the service, never the draft.
import { moduleNaming } from "./design.mjs";
import { integrationDocs } from "./integration-documents.mjs";
import { defaultOperations } from "./domain.mjs";
import { triggerNames, validateArchitecture, checkContractRevision, linkable, moduleGrant, targetParent, targetRoute } from "./project-model.mjs";

export function endpoints(ctx, owner, side) {
  const archived=new Set(ctx.a.resources.filter(r=>r.service===owner&&r.archived).map(r=>r.name));
  return ctx.modules.filter(m=>(m.service||ctx.services[0]?.name)===owner &&
    !m.name.split("/").some(k=>/^(iam|users?|roles?|auth|sessions?|admins?)$/i.test(k)) &&
    (side!=="target" || !m.name.split("/").some((_,i,parts)=>archived.has(parts.slice(0,i+1).join("/")))) &&
    m.fields.some(linkable) &&
    !archived.has(m.name));
}
export function endpoint(ctx, link, side) {
  return endpoints(ctx,link[side],side).find(m=>m.name===link[side+"Module"]);
}
function receivingParent(ctx,link) {
  return targetParent(link.targetModule,key=>ctx.modules.find(m=>m.name===key &&
    (m.service||ctx.services[0]?.name)===link.target));
}
export function fieldsFor(ctx, link, side) {
  const m=endpoint(ctx,link,side);
  const fields=m?.fields.filter(f=>linkable(f) && (side!=="target" || !Object.hasOwn(m.behavior?.computed||{},f.name)))||[];
  const parent=side==="target" && m && receivingParent(ctx,link);
  if(parent)fields.unshift({name:parent,type:"string",required:true,receiverParent:true});
  return fields;
}
export function triggers(m) {
  if(!m)return [];
  const standard=(m.behavior?.actions||defaultOperations(m)).filter(op=>triggerNames.includes(op));
  return standard.concat(Object.keys(m.behavior?.customActions||{}).map(key=>"action:"+key));
}
export const requiredField=f=>f.required&&!Object.hasOwn(f.options||{},"default")&&!f.options?.dynamicDefault;
export function destination(m,ctx) {
  if(!m)return {path:"",permission:""};
  const segment=targetRoute(m,key=>ctx?.modules.find(item=>item.name===key &&
    (item.service||ctx.services[0]?.name)===(m.service||ctx.services[0]?.name)),moduleNaming);
  const permission=moduleGrant(m,"create");
  return {path:segment?"/api/v1/"+segment:"",permission};
}
export function connection(ctx,source="",target="") {
  const from=endpoints(ctx,source,"source")[0];
  const to=endpoints(ctx,target,"target")[0];
  return {id:"link-"+crypto.randomUUID(),version:1,enabled:false,
    source,sourceModule:from?.name||"",trigger:triggers(from)[0]||"",
    target,targetModule:to?.name||"",method:"POST",...destination(to,ctx),protocol:"rest",
    tenant:"default",organization:"",topic:"",timeoutMs:3000,retries:2,backoffMs:100,
    breakerThreshold:5,cooldownMs:30000,mappings:[]};
}

export function checkEndpoints(ctx, link) {
  const from=endpoint(ctx,link,"source"),to=endpoint(ctx,link,"target");
  if(!from||!to||link.source===link.target||ctx.a.services.some(s=>s.archived&&[link.source,link.target].includes(s.name)))
    throw Error("Choose public business modules in two different active services.");
  if(!triggers(from).includes(link.trigger))throw Error("Choose an enabled source operation.");
  if(link.transition && !from.behavior?.transitions?.[link.transition[0]]?.includes(link.transition[1]))
    throw Error("Choose a declared transition in the source module.");
  if(!triggers(to).includes("create"))throw Error("Enable create on the target module first.");
  const spec=destination(to,ctx);
  if(!spec.path||!link.path.endsWith(spec.path.slice("/api/v1".length))||
     !/^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)+$/.test(link.path))
    throw Error("Use the target collection route "+spec.path+" or its configured API prefix.");
  if(link.permission!==spec.permission)throw Error("Use the target's create permission "+spec.permission+".");
  if(link.synchronize){
    if(!triggers(from).includes("update"))throw Error("Enable updates on the source module.");
    for(const [name,type] of [["sourceStream","string"],["sourceSequence","integer"]]){
      if(!fieldsFor(ctx,link,"target").some(f=>f.name===name&&f.type===type&&!f.unique&&!f.options?.unique))
        throw Error("Add a public "+type+" field named "+name+" to the receiving module.");
    }
  }
  if(link.protocol==="event"&&!link.topic)throw Error("Name the event topic.");
  if(link.protocol==="queue"&&!link.topic)throw Error("Enter a queue name.");
  if(!["event","queue"].includes(link.protocol)&&link.topic)throw Error("Only events and queues may have a topic.");
}

export function checkMap(ctx, link) {
  if(!link.mappings.length)throw Error("Map at least one field.");
  const targets=new Set();
  const fields=new Map(fieldsFor(ctx,link,"target").map(f=>[f.name,f]));
  const source=new Map(fieldsFor(ctx,link,"source").map(f=>[f.name,f]));
  for(const m of link.mappings) {
    const f=fields.get(m.to);
    if(!f||f.type!==m.type||source.get(m.from)?.type!==m.type)throw Error("Select public fields with matching types.");
    if(f.receiverParent && m.transform!=="copy")throw Error("Copy the receiving parent ID without changing it.");
    if(targets.has(m.to))throw Error("Map "+m.to+" only once.");
    if(requiredField(f)&&!m.required)throw Error("Keep "+m.to+" required.");
    targets.add(m.to);
  }
  const parent=receivingParent(ctx,link);
  if(parent && !targets.has(parent))throw Error("Map the receiving parent ID "+parent+".");
  for(const f of endpoint(ctx,link,"target").fields) {
    if(link.synchronize&&["sourceStream","sourceSequence"].includes(f.name))continue;
    if(requiredField(f)&&f.type!=="sequence"&&!targets.has(f.name))
      throw Error("Map the required target field "+f.name+" or configure its default.");
  }
}
export function checkedProject(ctx, link, existing="") {
  checkEndpoints(ctx,link);
  checkMap(ctx,link);
  const next={...ctx.a,integrations:ctx.a.integrations.slice()};
  if(existing) {
    const i=next.integrations.findIndex(l=>l.id===existing);
    if(i<0||link.id!==existing)throw Error("The original integration ID must remain the same.");
    checkContractRevision([next.integrations[i]],[link]);
    next.integrations[i]=structuredClone(link);
  } else next.integrations.push(structuredClone(link));
  validateArchitecture(next,ctx.services,ctx.modules,moduleNaming,ctx.a);
  return next;
}

export const linkTitle=link=>link.source+"."+link.sourceModule+" → "+link.target+"."+link.targetModule;

// A monitor snapshot is bounded. The absence of a retained match says
// nothing about whether the delivery committed, especially after a retry.
export function deliveryReceipt(link,attempt,receiver){
  const contract=receiver?.integrations?.find(item=>item.id===link.id);
  if(receiver?.service!==link.target||!link.enabled||!contract?.enabled||contract.version!==link.version||
     attempt.id!==link.id||attempt.operation!==link.protocol||!attempt.traceId||!attempt.spanId)
    throw Error("The receiver and the selected integration do not match.");
  const matches=receiver.traces.filter(span=>span.id===link.id&&span.operation==="receive"&&
    span.traceId===attempt.traceId&&span.parentSpanId===attempt.spanId&&span.spanId!==attempt.spanId&&
    span.status>=200&&span.status<300);
  return matches.length===1?matches[0]:null;
}

export function deliveryHealth(info){
  if(!info.enabled)return "Disabled";
  if(info.breaker==="open")return "Circuit open";
  if(info.breaker==="half-open")return "Recovery trial";
  if(info.dead)return "Failed deliveries";
  if(info.pending)return "Delivery pending";
  if(!info.sent)return "No attempts yet";
  if(info.succeeded&&info.succeeded+info.failed===info.sent)return "Last delivery succeeded";
  return "Outcome unconfirmed";
}

export function attemptFailureRate({failed,succeeded}){
  const finished=failed+succeeded;
  if(!finished)return "—";
  const percentage=failed*100/finished;
  const value=failed&&percentage<.1?"<0.1":succeeded&&percentage>99.9?">99.9":Math.round(percentage*10)/10;
  return value+"% ("+failed+" of "+finished+")";
}

export function matchingIntegrations(records,search){
  const query=search.trim().toLowerCase();
  return records.filter(l=>[l.id,l.source,l.target,l.path,l.topic,l.trigger,l.protocol,linkTitle(l)]
    .some(word=>word.toLowerCase().includes(query)));
}

export function exportIntegration(ctx,owner,query,format){
  if(ctx.readOnly)throw Error("Open the project workspace to export a contract.");
  if(!["openapi","asyncapi"].includes(format))throw Error("Choose a document format.");
  if(!ctx.services.some(service=>service.name===owner))throw Error("Choose an existing service.");
  validateArchitecture(ctx.a,ctx.services,ctx.modules,moduleNaming,ctx.a);
  const integrations=matchingIntegrations(ctx.a.integrations,query).filter(l=>l.source===owner||l.target===owner);
  if(!integrations.length)throw Error("No matching integrations for this service.");
  if(format==="asyncapi"&&!integrations.some(l=>["event","queue"].includes(l.protocol)))throw Error("No matching event channels.");
  for(const link of integrations){
    checkEndpoints(ctx,link);
    checkMap(ctx,link);
  }
  const docs=integrationDocs({service:owner,integrations},type=>["integer","number","boolean"].includes(type)?type:"string");
  return JSON.stringify(docs[format],null,2)+"\n";
}

export function simulate(link,json) {
  if(new TextEncoder().encode(json).length>65536)throw Error("Use at most 64 KiB of test data.");
  let data;
  try {data=JSON.parse(json)}catch{throw Error("Enter a valid JSON object.")}
  if(!data||typeof data!=="object"||Array.isArray(data))throw Error("Enter one JSON object.");
  if(Object.keys(data).some(k=>!link.mappings.some(m=>m.from===k)))throw Error("Use only mapped source fields.");
  const result={};
  for(const {from,to,type,transform,required} of link.mappings) {
    if(!Object.hasOwn(data,from)||data[from]===null){
      if(required)throw Error("Include the required field "+from+".");
      continue;
    }
    const v=data[from];
    const valid=type==="integer"?Number.isSafeInteger(v):type==="number"?Number.isFinite(v):
      type==="boolean"?typeof v==="boolean":typeof v==="string";
    if(!valid)throw Error("Use "+type+" for "+from+".");
    result[to]=transform==="uppercase"?v.toUpperCase():transform==="lowercase"?v.toLowerCase():
      transform==="trim"?v.trim():v;
  }
  return result;
}

// A caller can reuse a trace across several changes. Match the sender's
// per-event group when present. Never mix an older ungrouped attempt into
// newer evidence, or use correlation alone to confirm a receiver's write.
export function traceAttempts(links,selected,attempt,source) {
  const contracts=new Map(source.integrations.map(item=>[item.id,item]));
  const peers=new Map();
  for(const link of links){
    const saved=contracts.get(link.id);
    if(link.enabled&&saved?.enabled&&saved.version===link.version&&
       link.source===selected.source&&link.sourceModule===selected.sourceModule&&
       link.trigger===selected.trigger&&link.organization===selected.organization&&link.tenant===selected.tenant&&
       (!link.transition||!selected.transition||link.transition.every((status,i)=>status===selected.transition[i])))
      peers.set(link.id,link);
  }
  const rows=[];
  for(const span of source.traces){
    const link=peers.get(span.id);
    if(link&&span.traceId===attempt.traceId&&span.eventGroup===attempt.eventGroup&&span.operation===link.protocol)
      rows.push({link,attempt:span});
  }
  if(source.service!==selected.source||!attempt.traceId||!attempt.spanId||attempt.id!==selected.id||
    rows.filter(row=>row.link.id===selected.id&&row.attempt.spanId===attempt.spanId).length!==1)
    throw Error("The selected attempt is no longer available. Refresh activity and select a current attempt.");
  return rows;
}
