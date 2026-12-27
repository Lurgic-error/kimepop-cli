// Only the trusted workspace session may inspect or review the project record.
// A generated member's model stays with that service. Project metadata never
// chooses a filesystem path, grants permissions or contains connection strings.
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual: same } = require("node:util");
const { UserError } = require("../utils/project");
const { architectureFiles } = require("./architecture");
const { architectureFor, validateArchitecture, checkContractRevision, routeFor, topology } = require("./web/project-model.mjs");

const filename = "project.kimepop.json";
const invalid = () => new UserError("Check the workspace project record and ownership before editing the architecture.");
const limit = 16 << 20;
function readFile(root, rel) {
  let file=root;
  const parts=rel.split("/");
  for(const [i,part] of parts.entries()){
    if(part==="."||part===".."||!part||part.includes("\\"))throw invalid();
    file=path.join(file,part);
    const info=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!info)return;
    if(i<parts.length-1){
      if(!info.isDirectory())throw invalid();
    }else{
      if(!info.isFile()||info.size>limit||info.nlink!==1)throw invalid();
      const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
      try{
        const stat=fs.fstatSync(fd);
        if(stat.dev!==info.dev||stat.ino!==info.ino||stat.size!==info.size)throw invalid();
        const data=fs.readFileSync(fd);
        if(data.length!==info.size)throw invalid();
        return {data,mode:stat.mode&0o777};
      }finally{fs.closeSync(fd)}
    }
  }
}

// Identity is taken from the verified member sources, never from a proposed
// mapping or inferred from the destination path.
function parentIdentities(sources) {
  const identities=new Map();
  for(const [service,{snap}] of sources||[]) {
    for(const m of snap.design.modules)if(m.generatedId)identities.set(service+"/"+m.name,m);
  }
  return identities;
}
function record(root,services,hash,sources){
  const old=readFile(root,filename);
  if(!old)return {};
  try{
    const architecture=JSON.parse(old.data);
    // Validate the previous membership first. An external service or module
    // change must be visible as drift and cannot silently erase prior settings.
    const profiles=new Map(services.map(s=>[s.name,s]));
    const previous=architecture.services.map(({name})=>({
      name,runtime:profiles.get(name)?.runtime,database:profiles.get(name)?.database,owns:[],
    }));
    const owners=new Map(previous.map(s=>[s.name,s.owns]));
    for(const m of architecture.resources)owners.get(m.service).push(m.name);
    validateArchitecture(architecture,previous,undefined,undefined,undefined,
      architecture.integrations?.length ? parentIdentities(sources) : undefined);
    const drift=previous.length!==services.length||services.some(s=>{
      const keys=new Set(owners.get(s.name));
      return !owners.has(s.name)||s.owns.length!==keys.size||s.owns.some(n=>!keys.has(n));
    });
    hash.update("\0architecture\0").update(old.data).update(String(old.mode));
    return {old,architecture,drift};
  }catch{throw invalid()}
}

function publicField(f){
  const value={name:f.name,type:f.type,required:!!f.required,array:!!f.array};
  if(f.type==="ref" && typeof f.arg==="string")value.arg=f.arg;
  if(f.type==="object" && f.properties)value.properties=f.properties.map(publicField);
  if(f.options?.sensitive || f.internal || f.updatable===false || ["secret","encrypted"].includes(f.type))value.options={sensitive:true};
  if(f.options && Object.hasOwn(f.options,"default"))value.options={...value.options,default:true};
  if(f.options?.dynamicDefault)value.options={...value.options,dynamicDefault:true};
  return value;
}

function publicBehavior(model) {
  const {actions,basePath,permissions,computed,transitions,workflowPolicy,customActions}=model||{};
  const grants=Object.fromEntries(Object.entries(permissions||{}).filter(([op,value])=>
    ["create","read","update","archive","restore","delete","changeStatus"].includes(op)&&typeof value==="string"));
  const behavior={...(actions?{actions}:{}),...(model?.bulk===false?{bulk:false}:{}),...(basePath?{basePath}:{}),
    ...(["assigned","creator"].includes(model?.recordScope)?{recordScope:model.recordScope}:{}),
    ...(Object.keys(grants).length?{permissions:grants}:{}),
    ...(transitions?{transitions}:{}),
    ...(workflowPolicy?.rules?{workflowPolicy:{rules:workflowPolicy.rules.map(({id})=>({id}))}}:{}),
    ...(customActions?{customActions:Object.fromEntries(Object.entries(customActions).map(([name,action])=>
      [name,typeof action.permission==="string"?{permission:action.permission}:{}]))}:{}),
    ...(computed?{computed:Object.fromEntries(Object.keys(computed).map(name=>[name,true]))}:{})};
  return Object.keys(behavior).length?{behavior}:{};
}
function modulesOf(sources, fresh=false){
  const modules=[];
  for(const [service,{snap,dir}] of sources){
    const projection=fresh&&dir?require("./project").workspaceSummary(dir):snap;
    if(projection.revision!==snap.revision)throw invalid();
    for(const m of projection.design.modules){
      if(m.domain==="iam")continue;
      modules.push({name:m.name,service,domain:m.domain||"",fields:m.fields.map(publicField),
        ...(m.generatedId?{generatedId:m.generatedId}:{}),
        ...(m.impactIndexes?.length ? {impactIndexes:m.impactIndexes} : {}),
        ...publicBehavior(m.behavior),
        ...(m.plural?{plural:m.plural}:{}),statuses:m.statuses||[]});
    }
  }
  return modules;
}
function projectView({view,sources,metadata},previous){
  const modules=modulesOf(sources);
  const candidate=architectureFor({name:view.services[0].name,modules,architecture:previous||metadata.architecture},view.services);
  // The generator orders modules by dependency. Preserve the project record's
  // order for existing IDs so sorting the same owners is not a source change.
  if(metadata.architecture) {
    for (const key of ["resources","services"]) {
      const order=new Map(metadata.architecture[key].map((item,i)=>[item.id,i]));
      candidate[key].sort((a,b)=>(order.get(a.id)??order.size)-(order.get(b.id)??order.size));
    }
  }
  const drift=!!metadata.architecture&&!same(candidate,metadata.architecture);
  return {revision:view.revision,modules,services:view.services,architecture:candidate,persisted:!!metadata.old,drift};
}


function checkIdentities(prior,proposed) {
  if(prior){
    // Changing a display label is fine. Replacing an installed project's
    // identity or assigning another service's ID is never an ordinary save.
    if(prior.project.id!==proposed.project.id)throw invalid();
    const byService=new Map(prior.services.map(s=>[s.name,s.id]));
    const byModule=new Map(prior.resources.map(m=>[m.service+"/"+m.name,m]));
    for(const s of proposed.services)if(byService.has(s.name)&&byService.get(s.name)!==s.id)throw invalid();
    for(const m of proposed.resources){
      const prev=byModule.get(m.service+"/"+m.name);
      if(!prev)continue;
      if(prev.id!==m.id)throw invalid();
      for(const key of Object.keys(m.fields))
        if(Object.hasOwn(prev.fields,key)&&prev.fields[key]!==m.fields[key])throw invalid();
    }
  }
}
// Derive the old bytes from the trusted generator output only. Even a
// one-character change to the saved document must remain an authored edit.
function previousResponseDocument(generated){
  if(!generated)return;
  const doc=JSON.parse(generated);
  for(const {post} of Object.values(doc.paths)){
    for(const status of [200,201]){
      const response=post.responses[status];
      delete response.headers;
      delete response.content;
    }
  }
  return Buffer.from(JSON.stringify(doc,null,2)+"\n");
}

function architectureReview(root, snapshot, proposed){
  const {view,sources,metadata}=snapshot;
  const services=view.services;
  try{
    validateArchitecture(proposed,services,modulesOf(sources,!!proposed.integrations?.length),routeFor);
    checkContractRevision(metadata.architecture?.integrations||[],proposed.integrations);
  }catch{throw invalid()}
  const prior=metadata.architecture;
  checkIdentities(prior,proposed);
  if(same(prior,proposed))return [];
  require("./implementation-map").assertLinked(snapshot,proposed);
  const ownerIdentities=parentIdentities(sources);
  const next=architectureFiles(services,proposed,{ownerIdentities});
  if(next[filename].length>limit)throw invalid();
  const changes=[{rel:filename,old:metadata.old,next:{data:next[filename],mode:metadata.old?.mode??0o644}}];
  if(!same(prior?.integrations||[],proposed.integrations)){
    const before=prior?.integrations.length?architectureFiles(services,prior,{ownerIdentities}):{};
    let previous;
    const paths=new Set([...Object.keys(before),...Object.keys(next)]);
    for(const rel of paths){
      if(rel===filename)continue;
      const old=readFile(root,rel);
      if(old && next[rel]?.equals(old.data))continue;
      // Protect any file that cannot be proven to be the previously
      // generated output. Never treat an authored file as replaceable.
      if(old && !before[rel]?.equals(old.data)) {
        let recognized;
        if(prior?.integrations.length && /\/integrations\/client(?:_test)?\.go$/.test(rel)){
          previous ??= architectureFiles(services,prior,{previousGo:true,ownerIdentities});
          recognized=previous[rel];
        }else if(rel.endsWith("/integrations/openapi.json")){
          recognized=previousResponseDocument(before[rel]);
        }
        if(!recognized?.equals(old.data))
          throw new UserError("An integration file has local edits. Reconcile it before reviewing the contract.");
      }
      if(next[rel]||old)changes.push({rel,old,next:next[rel]?{data:next[rel],mode:old?.mode??0o644}:undefined});
    }
  }
  return changes;
}
// Check the saved model against both owners. Reconstruct each member's
// document with the generator so a stale receiver cannot look up to date.
function contractInventory({ view, sources }) {
  const { architecture: model, services } = view;
  if (!model || view.drift || view.architectureDrift) throw invalid();
  validateArchitecture(model, services, modulesOf(sources, true), routeFor);
  const { integrationFiles } = require("./integrations");
  const file = "integrations/contracts.json";
  for (const [name, { dir }] of sources) {
    const expected = integrationFiles(services, model.integrations, name)[file];
    const actual = readFile(dir, file)?.data;
    if (!same(expected, actual)) throw invalid();
  }
  const names = new Map(model.services.map(s => [s.id, s.name]));
  const resources = new Map(model.resources.map(m => [m.id, m.name]));
  // Contract labels, versions on handwritten relations and evidence are
  // free text. Only project IDs, validated keys and fixed states leave here.
  return topology(model).edges.map(edge => ({
    id: edge.id,
    source: names.get(edge.from),
    target: names.get(edge.to) ?? edge.to,
    ...(edge.resource ? { targetModule: resources.get(edge.resource) } : {}),
    kind: edge.derived ? edge.protocol : edge.kind,
    status: edge.status,
    ...(edge.derived ? { sourceModule: edge.sourceModule, version: edge.version } : {}),
  }));
}
module.exports={record,projectView,architectureReview,publicField,publicBehavior,routeFor,checkIdentities,contractInventory};
