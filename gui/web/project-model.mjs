// Shared by the editor and the local Node host. Display names are never paths.
// Service slugs continue to identify physical source folders in services.json.
import inflection from "../../templates/core/utils/inflection.js";
import { checkImplementation, kinds as implementationKinds } from "./implementation-map.mjs";

// Keep review names in step with the files emitted by the workspace builder.
export function integrationTemplates(runtime, outgoing=false) {
  if (runtime === "go") return ["README.md", "client.go", "client_test.go", ...(outgoing ? ["senders.go"] : [])];
  if (runtime === "node") return ["README.md", "client.js", "client.d.ts", "client.test.cjs", ...(outgoing ? ["senders.d.ts"] : [])];
  throw Error("Review the service runtime before generating integrations.");
}
export const integrationDocuments = Object.freeze(["contracts", "openapi", "asyncapi"]);

// Both generators scope implicit grants to the entity, including for children.
// Collection names and custom routes have no effect on this permission.
export function moduleGrant(m,operation) {
  const explicit=m.behavior?.permissions?.[operation];
  if(explicit)return explicit;
  return entityOf(m)+":"+operation;
}

function entityOf(m) {
  const leaf=m.name.split("/").at(-1);
  return m.generatedId?.slice(0,-2) || inflection.normalizeEntityName(leaf,{singular:m.singular}).camelSingular;
}

// Older drafts used the unnormalized target name as their create grant. Only
// this exact default is eligible for review. Never replace an authored grant.
export function legacyCreateCorrection(m,link) {
  if(!m||m.name!==link.targetModule||own(m.behavior?.permissions||{},"create")||
     link.permission!==m.name+":create")return "";
  const expected=moduleGrant(m,"create");
  return expected===link.permission?"":expected;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const serviceKey = /^[A-Za-z][A-Za-z0-9-]{0,62}$/;
const moduleKey = /^[A-Za-z][A-Za-z0-9]{0,62}(?:\/[A-Za-z][A-Za-z0-9]{0,62})*$/;
const property = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)*$/;
const secretPattern = /-----BEGIN .*PRIVATE KEY|bearer\s+\S+|(password|secret|api[_-]?key|access[_-]?token|authorization)\s*[:=]|:\/\/[^/\s]+:[^/\s]+@|eyJ[\w-]+\.eyJ[\w-]+\./i;
const allowed = (value, choices) => typeof value === 'string' && choices.includes(value);
const own = (value, key) => Object.hasOwn(value,key);
const check = (ok, msg) => { if (!ok) throw new Error(msg); };
const integer = (number, min, max) => Number.isSafeInteger(number) && number >= min && number <= max;
const record = (value) => value && typeof value === "object" && !Array.isArray(value);
function exact(object, keys, label) {
  const expected = keys.split(' ');
  check(record(object) && Object.keys(object).length === expected.length && expected.every(k => own(object,k)),
    "Check the " + label + " fields. Only the documented settings are accepted.");
}
function text(value, limit, label, optional = false) {
  check(typeof value === "string" && (optional || value.trim()) && value.length <= limit && !/[\u0000-\u0008\u000b-\u001f\u007f]/.test(value),
    "Enter " + label + " using up to " + limit + " characters.");
  check(!secretPattern.test(value),"Keep credentials in the service environment. Remove private values from " + label + ".");
}
export const profiles = {simple:"Simple API",business:"Business application",monolith:"Modular monolith",distributed:"Distributed services"};
// Portable declarations hold names only. Never forward a host's environment,
// saved test library, command arguments or credentials with a service.
export const setupEnvironments = Object.freeze({
  development:"Development", testing:"Testing", staging:"Staging", production:"Production",
});
export const setupTasks = Object.freeze({tests:"Run tests",integration:"Run integration tests"});
export function setupSettings(owner) {
  const database = owner.runtime==="node" && owner.database==="mongodb" ? "MONGO_URI" : "DATABASE_URL";
  return {[database]:"Database connection",API_PREFIX:"API prefix",PORT:"Port",LOG_LEVEL:"Log level",AUTH_MODE:"Authentication mode"};
}
export function serviceSetup(owner, environments) {
  const setup={version:1,generator:owner.runtime==="node"?"kimepop":"kimepop-go",database:owner.database,environments};
  validateSetup(setup,owner);
  return setup;
}
function validateSetup(setup, owner) {
  exact(setup,"version generator database environments","portable setup");
  check(setup.version===1&&["kimepop","kimepop-go"].includes(setup.generator),"Choose a supported setup version and generator.");
  const runtime=setup.generator==="kimepop"?"node":"go";
  const supported=runtime==="node"?["mongodb","mysql","postgres","sqlite"]:["mongodb","mysql","postgres","sqlite","oracle","sqlserver"];
  check(supported.includes(setup.database)&&(!owner?.runtime||runtime===owner.runtime)&&
    (!owner?.database||setup.database===owner.database),"The portable setup belongs to a different generator or database. Review this service first.");
  const profiles=setup.environments;
  check(Array.isArray(profiles)&&profiles.length&&profiles.length<=4,"Choose at least one setup environment.");
  const names=new Set();
  const allowed=setupSettings({runtime,database:setup.database});
  for(const p of profiles){
    exact(p,"name settings checks","setup environment");
    check(typeof p.name==="string"&&own(setupEnvironments,p.name)&&!names.has(p.name),"Choose each supported environment once.");
    names.add(p.name);
    const local=p.name==="development"||p.name==="testing";
    for(const [list,options] of [[p.settings,allowed],[p.checks,local?setupTasks:{}]])
      check(Array.isArray(list)&&list.length<=Object.keys(options).length&&new Set(list).size===list.length&&
        list.every(key=>typeof key==="string"&&own(options,key)),
        "Choose distinct setting names and local test tasks. Leave credentials and values out of portable setup.");
  }
}
export const requirementDispositions = Object.freeze({
  notApplicable:"Not applicable",externalBlock:"Blocked by external dependency",
});
export const scalarTypes = ["string","text","email","url","uuid","integer","number","boolean"];
const protectedKey = /password|passphrase|secret|token|keymaterial|credential|privatekey|apikey|verifier|^otp$|^authorization$|^cookie$|^permissions?$|^userroles?$|^prototype$|^constructor$|^createdby$|^updatedby$|^archivedby$|^deletedby$/i;
export function linkable(f) {
  return !!f && scalarTypes.includes(f.type) && !f.array && !f.options?.sensitive && !f.internal &&
    !f.inputOnly && !f.parent && !f.readPermission && !f.writePermission && !f.classification &&
    !f.mask && !f.visibleWhen && !f.options?.visibleWhen && !f.conditionalVisibility && !f.copyOf &&
    !protectedKey.test(f.name.replaceAll("_",""));
}
export const triggerNames = ["create","update","archive","restore","delete","changeStatus"];
export const fieldTransforms = {copy:"Copy",trim:"Trim spaces",uppercase:"Uppercase",lowercase:"Lowercase"};
export const protocols = {rest:"REST request",event:"Event",webhook:"Webhook",queue:"Message queue"};
export const generatedNames = s => s.identity ? [...s.owns,"users","roles","sessions"] : s.owns;
// IAM presets are generated after the business module manifest is written.
// Reopening a source tree must not create three new project resources.
export const projectModules = d => d.modules.filter(m=>m.domain!=="iam");
export function issuerDefault(runtime, consumerDatabase) {
  return runtime === "node" ? "mongodb" : consumerDatabase === "sqlite" ? "sqlite" : "postgres";
}
export function ownersOf(design) {
  const profiles = new Map((design.serviceProfiles || []).map(p=>[p.name,p]));
  const rows = new Map();
  function add(name) {
    const current = profiles.get(name);
    const runtime = current?.runtime || design.runtime;
    const database = current?.database || (runtime === "node" ? design.nodeDatabase || design.database : design.database);
    const row = {name,runtime,database,owns:[],identity:name===design.name && design.iam==="embedded"};
    rows.set(name,row);
    return row;
  }
  add(design.name);
  for (const m of projectModules(design)) {
    const key = m.service || design.name;
    (rows.get(key) || add(key)).owns.push(m.name);
  }
  if(["users","roles","sessions"].every(name=>design.modules.some(m=>m.domain==="iam"&&m.name===name)))
    rows.get(design.name).identity=true;
  if (design.iam==="standalone") {
    const consumerDatabase=rows.get(design.name).database;
    const row=add("identity");
    row.identity=true;
    row.runtime=design.iamRuntime||design.runtime;
    row.database=design.iamDatabase??issuerDefault(row.runtime,consumerDatabase);
  }
  return [...rows.values()];
}

function fieldKeys(fields, prefix="", entries=[]) {
  for(const f of fields||[]) {
    entries.push(prefix+f.name);
    if(f.type==="object") fieldKeys(f.properties,prefix+f.name+".",entries);
  }
  return entries;
}

// Architecture paths describe the definition, so an object array has the
// same children as a single object. Never guess among duplicate draft names.
export function resolveFieldPath(module, name) {
  if (typeof name !== "string" || !property.test(name)) return null;
  let fields = module?.fields;
  const path = [];
  for (const part of name.split(".")) {
    if (!Array.isArray(fields)) return null;
    const index = fields.findIndex(f => f?.name === part);
    if (index < 0 || fields.some((f, i) => i !== index && f?.name === part)) return null;
    path.push(index);
    fields = fields[index].type === "object" ? fields[index].properties : undefined;
  }
  return path;
}

export function position(index, columns=3) {
  return {x:36+(index%columns)*326,y:36+Math.floor(index/columns)*195};
}
export function architectureFor(d, manifest=ownersOf(d)) {
  const previous = d.architecture;
  const existing=new Map(previous?.services.map(s=>[s.name,s]));
  const resources=new Map(previous?.resources.map(m=>[m.service+"/"+m.name,m]));
  const project=previous?.project || {id:crypto.randomUUID(),name:d.name,description:"",version:"1.0.0",
    profile:manifest.length>1?"distributed":d.enterprise?"business":"simple"};
  const services=manifest.map(({name},i)=>existing.get(name) || {id:crypto.randomUUID(),name,label:name,unit:name,owner:"",domains:[],...position(i),archived:false});
  const modules=projectModules(d).map(m=>{
    const prior=resources.get((m.service||d.name)+"/"+m.name);
    const fields=Object.create(null), used=new Set(Object.values(prior?.fields||{}));
    // Keep the initial table small. New fields on an existing module need
    // fresh IDs even if a different field was removed and saved earlier.
    let serial=0;
    for(const key of fieldKeys(m.fields)) {
      if (!property.test(key)) continue;
      if(prior && own(prior.fields,key)) fields[key]=prior.fields[key];
      else {
        let id;
        do {id="f"+(prior ? crypto.randomUUID().replaceAll("-","").slice(0,16) : (++serial).toString(36))} while(used.has(id));
        used.add(id);
        fields[key]=id;
      }
    }
    return {id:prior?.id||crypto.randomUUID(),name:m.name,service:m.service||d.name,fields:{...fields},archived:prior?.archived||false,
      ...(prior && own(prior,"logicalDomain") ? {logicalDomain:prior.logicalDomain} : {})};
  });
  return {version:1,project,services,resources:modules,...(previous?.relations?{relations:previous.relations}:{}),integrations:previous?.integrations||[],requirements:previous?.requirements||[]};
}
export function resourceId(a,name,field,service) {
  const matches=a.resources.filter(m=>m.name===name&&(!service||m.service===service));
  if(matches.length>1)throw Error("Choose the service that owns this module.");
  const m=matches[0];
  if(!m || field && !own(m.fields,field)) throw Error("This resource is unavailable.");
  return field?m.id+"/"+m.fields[field]:m.id;
}
// The generated parent reference does not appear in the user field list.
// It accepts only an unchanged ID owned and checked by the receiving service.
export function targetParent(name,lookup){
  const part=name.split("/").at(-2);
  const owner=part && lookup?.(name.slice(0,name.lastIndexOf("/")));
  return owner ? entityOf(owner) : part && inflection.normalizeEntityName(part).camelSingular;
}
export function routeFor(m) {
  const leaf=m.name.split("/").at(-1);
  const base=inflection.normalizeEntityName(leaf,{singular:m.singular});
  const plural=m.plural || (!m.singular&&base.singular===base.plural ? leaf+"Entries" : "");
  return {path:(plural?inflection.normalizeEntityName(leaf,{singular:m.singular,plural}):base).kebabPlural};
}
export function targetRoute(module,lookup,naming=routeFor){
  const parts=module.name.split("/");
  return parts.map((_,i)=>{
    const key=parts.slice(0,i+1).join("/");
    const m=key===module.name?module:lookup(key);
    check(m,"Choose an existing parent module in the receiving service.");
    return m.behavior?.basePath||naming?.(m)?.path;
  }).join("/");
}
function sourceTarget(services,resources) {
  const slots = new Map(services.map(s=>[s.name,new Set(s.owns)]));
  const f = new Map(resources.map(r=>[r.service+"/"+r.name,r.fields]));
  return {slots,f};
}
function validateConnection(link,{slots,f,modMap},ids) {
  exact(link,"id version enabled source sourceModule trigger target targetModule method path permission protocol tenant organization topic timeoutMs retries backoffMs breakerThreshold cooldownMs mappings"+(record(link)&&own(link,"externalWebhook")?" externalWebhook":"")+(record(link)&&own(link,"synchronize")?" synchronize":"")+(record(link)&&own(link,"compensates")?" compensates":"")+(record(link)&&own(link,"afterDelivery")?" afterDelivery":"")+(record(link)&&own(link,"clientCredentials")?" clientCredentials":"")+(record(link)&&own(link,"auditReceipts")?" auditReceipts":"")+(record(link)&&own(link,"transition")?" transition":"")+(record(link)&&own(link,"deliverAt")?" deliverAt":"")+(record(link)&&own(link,"ordered")?" ordered":"")+(record(link)&&own(link,"receiptField")?" receiptField":""),"connection");
  const {id,source,sourceModule,target,targetModule,protocol} = link;
  check(!own(link,"receiptField") || protocol==="rest" && typeof link.receiptField==="string" &&
    /^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(link.receiptField) && !protectedKey.test(link.receiptField.replaceAll("_","")) && !/^(status|duplicate|success)$/i.test(link.receiptField),"Choose a distinct, public receipt field name.");
  const edge=link.transition;
  check(!own(link,"transition") || link.trigger==="changeStatus" && Array.isArray(edge) && edge.length===2 &&
    edge[0]!==edge[1] && edge.every(status=>typeof status==="string" && /^[A-Za-z][A-Za-z0-9_-]{0,127}$/.test(status)),
    "Choose a source status transition.");
  check(!own(link,"deliverAt") || protocol!=="rest" && typeof link.deliverAt==="string" &&
    /^(minute|hour|([01][0-9]|2[0-3]):[0-5][0-9])$/.test(link.deliverAt),
    "Enter a daily UTC time from 00:00 to 23:59 or choose a delivery interval.");
  check(!own(link,"externalWebhook") || link.externalWebhook===true && protocol==="webhook","Choose a webhook for an external receiver.");
  check(!own(link,"synchronize") || link.synchronize===true && link.ordered===true && !link.afterDelivery && link.trigger==="create" &&
    Array.isArray(link.mappings) && !link.mappings.some(m=>/^(sourceStream|sourceSequence)$/i.test(m?.to)),
    "Synchronize ordered creates and updates without mapping the stream or sequence.");
  check(!own(link,"compensates") || edge && typeof link.compensates==="string" &&
    /^[A-Za-z][A-Za-z0-9_-]{0,127}@[1-9][0-9]{0,9}$/.test(link.compensates),"Choose an original effect for this transition.");
  check(!own(link,"afterDelivery") || link.trigger==="create" && protocol!=="rest" && typeof link.afterDelivery==="string" &&
    /^[A-Za-z][A-Za-z0-9_-]{0,127}@[1-9][0-9]{0,9}$/.test(link.afterDelivery),"Choose an incoming contract for an asynchronous create.");
  check(!own(link,"clientCredentials") || link.clientCredentials===true,"Select client credentials or omit the setting.");
  check(!own(link,"auditReceipts") || link.auditReceipts===true,"Enable delivery receipts or omit the setting.");
  check(link.ordered===undefined || link.ordered===true && protocol==="event","Record ordering requires an event contract.");
  check(typeof id==="string" && /^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/.test(id),"Use a short connection ID.");
  const unique=id.toLowerCase().replaceAll("-","_");
  check(!ids.has(unique),"Two connections share an environment name.");
  ids.add(unique);
  check(typeof link.enabled==="boolean" && integer(link.version,1,999999),"Use an explicit enabled state and a positive version.");
  check(slots.has(source) && slots.has(target) && source!==target,"Choose two different services from this project.");
  check(slots.get(source).has(sourceModule) && slots.get(target).has(targetModule),"Select modules owned by the two services.");
  check(own(protocols,protocol) && (allowed(link.trigger,triggerNames) || typeof link.trigger==="string" && /^action:[a-zA-Z][a-zA-Z0-9_-]{0,127}$/.test(link.trigger)),"Choose a supported protocol and trigger.");
  check(![...sourceModule.split("/"),...targetModule.split("/")].some(name=>/^(iam|users?|roles?|auth|sessions?|admins?)$/i.test(name)),
    "Choose business modules owned by these services.");
  check(link.method==="POST" && typeof link.path==="string" && /^\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)+$/.test(link.path) && link.path.length<=512,
    "Use a local POST collection path without a host, query or credentials.");
  check(typeof link.permission==="string" && /^[a-zA-Z][a-zA-Z0-9_.-]*(?::[a-zA-Z0-9_.-]+)*:create$/.test(link.permission)&&link.permission.length<=192,"Choose the target create permission.");
  for(const key of ["topic","tenant","organization"]) {
    text(link[key],120,key,key!=="topic"||!["event","queue"].includes(protocol));
    check(!link[key]||/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(link[key]),"Check the "+key+" identifier.");
  }
  for(const [key,min,max] of [["timeoutMs",50,60000],["retries",0,10],["backoffMs",10,60000],["breakerThreshold",1,1000],["cooldownMs",100,3600000]])
    check(integer(link[key],min,max), "Check "+key+" in the delivery policy.");
  check(Array.isArray(link.mappings)&&link.mappings.length&&link.mappings.length<=256,"Map between 1 and 256 fields.");
  const targets=new Set();
  const parent=targetParent(targetModule,key=>modMap?.get(target+"/"+key));
  if(parent) check(link.mappings.some(m=>m?.to===parent && m.required===true && m.type==="string" && m.transform==="copy"),
    "Map the receiving parent ID as a required, unchanged string.");
  for(const m of link.mappings){
    exact(m,"from to type required transform","field mapping");
    check(allowed(m.type,scalarTypes)&&typeof m.required==="boolean"&&own(fieldTransforms,m.transform),
      "Map supported scalar fields.");
    check(m.transform==="copy"||["string","text"].includes(m.type),"Use text for case and whitespace transformations.");
    check(typeof m.to==="string"&&!targets.has(m.to.toLowerCase()),"Map each target field only once.");
    targets.add(m.to.toLowerCase());
    for(const [k,s,n] of [["from",source,sourceModule],["to",target,targetModule]]) {
      const implicit=k==="to" && parent && m.to===parent;
      check(typeof m[k]==="string"&&/^[A-Za-z][A-Za-z0-9_]{0,127}$/.test(m[k])&&(implicit||own(f.get(s+"/"+n)||{},m[k]))&&!protectedKey.test(m[k].replaceAll("_","")),
        "Map an existing, non-sensitive field from "+n+".");
    }
  }
}
// A contract ID names a versioned interface. Retry settings, labels and the
// delivery switch may change without changing its wire format.
function contractKey(link) {
  return JSON.stringify([link.source,link.sourceModule,link.trigger,link.target,link.targetModule,
    link.path,link.permission,link.protocol,link.transition,link.deliverAt,link.ordered,link.receiptField,link.auditReceipts,link.clientCredentials,link.afterDelivery,link.compensates,link.synchronize,link.externalWebhook,link.topic,link.tenant,link.organization,
    link.mappings.map(m=>[m.from,m.to,m.type,m.required,m.transform]).sort()]);
}
export function checkContractRevision(before,after) {
  const previous=new Map(before.map(l=>[l.id,l]));
  for(const link of after) {
    const old=previous.get(link.id);
    if(old && (link.version<old.version || link.version===old.version && contractKey(link)!==contractKey(old)))
      throw Error("Increase the version for a changed contract.");
  }
}
export function validateArchitecture(a,services,modules,naming,savedDraft,ownerIdentities) {
  exact(a,"version project services resources integrations requirements"+(own(a,"relations")?" relations":""),"architecture");
  check(a.version===1 && ["services","resources","integrations","requirements"].every(k=>Array.isArray(a[k])),
    "Use a supported project version and lists.");
  const ids=new Set();
  function identify(obj) {
    check(typeof obj.id==="string" && uuid.test(obj.id) && !ids.has(obj.id),"Choose a unique identity for each project resource.");
    ids.add(obj.id);
  }
  const p=a.project;
  exact(p,"id name description version profile","project");
  identify(p);
  text(p.name,120,"a project name");
  text(p.description,2000,"a project description",true);
  text(p.version,64,"a release version");
  check(own(profiles,p.profile),"Choose a project profile.");
  const {slots,f}=sourceTarget(services,a.resources);
  const owners=new Map(services.map(s=>[s.name,s]));
  const seen=new Set();
  check(slots.size===services.length&&a.services.length===services.length,"Review service ownership before saving the architecture.");
  for(const s of a.services){
    exact(s,"id name label owner unit domains x y archived"+(own(s,"setup")?" setup":""),"service");
    identify(s);
    check(slots.has(s.name)&&serviceKey.test(s.name)&&!seen.has(s.name),"Choose one entry per generated service.");
    seen.add(s.name);
    if(own(s,"setup"))validateSetup(s.setup,owners.get(s.name));
    text(s.label,120,"a service name");
    text(s.owner,120,"a service owner",true);
    text(s.unit,120,"a deployment unit");
    check(typeof s.archived==="boolean" && integer(s.x,0,1000000) && integer(s.y,0,1000000),
      "Move the service within the drawing area.");
    check(Array.isArray(s.domains)&&new Set(s.domains).size===s.domains.length,"Use distinct logical domains.");
    for(const domain of s.domains) text(domain,120,"a domain");
  }
  const expected=new Set(services.flatMap(s=>s.owns.map(n=>s.name+"/"+n)));
  // Logical ownership is explicit metadata. It must never change a module's
  // code namespace or create a service dependency based on a name prefix.
  const domains=new Map(a.services.map(s=>[s.name,new Set(s.domains)]));
  const modMap=modules&&new Map(modules.map(m=>[(m.service||services[0].name)+"/"+m.name,m]));
  for(const m of a.resources){
    exact(m,"id service name fields archived"+(own(m,"logicalDomain")?" logicalDomain":""),"module identity");
    identify(m);
    const key=m.service+"/"+m.name;
    check(moduleKey.test(m.name)&&m.name.length<=127&&expected.delete(key)&&record(m.fields)&&typeof m.archived==="boolean",
      "A module identity is missing, repeated or assigned to the wrong service.");
    if(own(m,"logicalDomain"))
      check(domains.get(m.service)?.has(m.logicalDomain),
        "Assign "+m.name+" to a logical domain declared by "+m.service+" or clear the assignment.");
    const fieldIDs=new Set();
    for(const [path,id] of Object.entries(m.fields)) {
      check(property.test(path)&&typeof id==="string"&&/^f[A-Za-z0-9]{1,32}$/.test(id)&&!fieldIDs.has(id),"Review field identities in "+m.name+".");
      fieldIDs.add(id);
    }
    const fields=modMap?.get(key)?.fields;
    if(Array.isArray(fields)){
      const names=fieldKeys(fields).filter(key=>property.test(key));
      check(names.length===fieldIDs.size&&names.every(n=>own(m.fields,n)),"Field identities do not match "+m.name+".");
    }
  }
  check(!expected.size,"Review missing module identities.");
  if(own(a,"relations"))validateRelations(a,ids);
  const retired=new Set([...a.services.filter(s=>s.archived).map(s=>s.name),
    ...a.resources.filter(m=>m.archived).map(m=>m.service+"/"+m.name)]);
  const links=new Set(),queues=new Set(),compensated=new Set();
  const incoming=new Map(a.integrations.map(l=>[l?.id+"@"+l?.version,l]));
  // Draft readers may show a legacy link for correction while the user works
  // through others. Generation and source review never pass a saved draft.
  const saved=savedDraft?.project?.id===a.project.id&&Array.isArray(savedDraft.integrations)
    ?new Map(savedDraft.integrations.map(l=>[l?.id,l])):null;
  for(const link of a.integrations) {
    // Structural reads of a saved manifest still need the parent's actual ID.
    // A full contract check always uses the verified modules in preference.
    validateConnection(link,{slots,f,modMap:modMap||ownerIdentities},links);
    if(link.compensates){
      const first=incoming.get(link.compensates);
      check(first&&first.externalWebhook===link.externalWebhook&&!first.compensates&&!compensated.has(link.compensates)&&first.source===link.source&&
        first.sourceModule===link.sourceModule&&first.target===link.target&&first.transition?.[0]===link.transition[1]&&
        (!link.enabled||first.enabled)&&(first.tenant||"default")===(link.tenant||"default")&&first.organization===link.organization&&
        first.mappings?.length===link.mappings.length&&link.mappings.every((m,i)=>
          ["from","to","type","required","transform"].every(key=>first.mappings[i]?.[key]===m[key])),
        "Match the original contract’s version, service, scope, mapping order and starting status. Each effect can have one compensation.");
      compensated.add(link.compensates);
    }
    if(link.afterDelivery){
      const before=incoming.get(link.afterDelivery);
      check(before&&!before.externalWebhook&&!before.afterDelivery&&before.target===link.source&&before.targetModule===link.sourceModule&&
        (!link.enabled||before.enabled)&&(before.tenant||"default")===(link.tenant||"default")&&before.organization===link.organization,
        "Check the incoming version, module, tenant and organization. Enable the incoming contract before its follow-up.");
    }
    if(link.protocol==="queue") {
      const name=link.source+"/"+link.topic;
      check(!queues.has(name),"Use a unique queue name on the sender.");
      queues.add(name);
    }
    check(!link.enabled||![link.source,link.target,link.source+"/"+link.sourceModule,link.target+"/"+link.targetModule].some(k=>retired.has(k)),
      "Disable delivery before archiving a linked service or module.");
    if(targetParent(link.targetModule)){
      const names=link.targetModule.split("/");
      for(let i=1;i<names.length;i++){
        const name=names.slice(0,i).join("/");
        check(slots.get(link.target).has(name) && !retired.has(link.target+"/"+name),
          "Choose an active parent in the receiving service.");
      }
    }
    const command=link.trigger.startsWith("action:");
    if(link.ordered) check([link.source,link.target].every(name=>services.find(s=>s.name===name)?.runtime==="go"),"Ordered events require Go on both services.");
    if(command) check([link.source,link.target].every(name=>services.find(s=>s.name===name)?.runtime==="go"),
      "Command triggers require Go on both services.");
    if(!modMap) continue;
    const source=modMap.get(link.source+"/"+link.sourceModule);
    const target=modMap.get(link.target+"/"+link.targetModule);
    if(link.transition)check(source?.behavior?.transitions?.[link.transition[0]]?.includes(link.transition[1]),
      "Choose a declared transition in the source module.");
    if(!Array.isArray(source?.fields)||!Array.isArray(target?.fields)) continue;
    if(link.synchronize){
      check(!source.behavior?.actions || source.behavior.actions.includes("update"),"Enable updates on the source module.");
      for(const [name,type] of [["sourceStream","string"],["sourceSequence","integer"]]){
        const field=target.fields.find(f=>f.name===name);
        check(field?.type===type && linkable(field) && !field.unique && !field.options?.unique && !own(target.behavior?.computed||{},name),
          "Add a public "+type+" field named "+name+" to the receiving module.");
      }
    }
    if(link.enabled){
      const active=(mod,op)=>mod.behavior?.actions?.includes(op) ?? (op!=="changeStatus" || !!mod.statuses?.length);
      check(command ? own(source.behavior?.customActions||{},link.trigger.slice(7)) : active(source,link.trigger),"Choose an enabled source operation on "+source.name+".");
      check(target.behavior?.recordScope !== "assigned", "Delivery to " + link.target + "." + target.name + " requires a human assignment. Choose a service intake module or disable delivery.");
      check(active(target,"create"),"Enable create on "+target.name+" before enabling delivery.");
      const permission=moduleGrant(target,"create");
      if(link.permission!==permission){
        const previous=saved?.get(link.id);
        check(previous&&legacyCreateCorrection(target,link)&&
          (link===previous||JSON.stringify(link)===JSON.stringify(previous)),
          "Review "+link.id+" in Integrations. Use the create permission "+permission+" for "+target.name+".");
      }
      const route=targetRoute(target,key=>modMap.get(link.target+"/"+key),naming);
      check(!route||link.path.endsWith("/"+route),"Check the collection route for "+target.name+".");
    }
    for(const m of link.mappings) for(const [list,key] of [[source.fields,m.from],[target.fields,m.to]]) {
      if(list===target.fields && key===targetParent(target.name,name=>modMap.get(link.target+"/"+name)))continue;
      const field=list.find(item=>item.name===key);
      check(field?.type===m.type&&linkable(field),"Check the field type and privacy of "+key+".");
      if(list===target.fields){
        check(!own(target.behavior?.computed||{},key),"Do not write to the computed field "+key+".");
        check(m.required||!field.required||own(field.options||{},"default")||field.options?.dynamicDefault,"Keep "+key+" required.");
      }
    }
    if(link.enabled) for(const field of target.fields) {
      if(link.synchronize&&["sourceStream","sourceSequence"].includes(field.name))continue;
      if(field.required && !own(field.options||{},"default") && !field.options?.dynamicDefault && field.type!=="sequence")
        check(link.mappings.some(m=>m.to===field.name),"Map the required target field "+field.name+".");
    }
  }
  const requirements=new Set();
  for (const r of a.requirements) {
    const declared=record(r)&&(own(r,"disposition")||own(r,"reason"));
    const linked=record(r)&&own(r,"implementation");
    exact(r,"id service module operation workflow rule test owner criteria"+(declared?" disposition reason":"")+(linked?" implementation":""),"requirement");
    check(typeof r.id==="string"&&/^[A-Za-z][a-zA-Z0-9_.-]{0,79}$/.test(r.id)&&!requirements.has(r.id),"Enter a unique requirement ID.");
    requirements.add(r.id);
    check(slots.has(r.service)&&(!r.module||slots.get(r.service).has(r.module)),"Check the requirement's service and module.");
    if(linked)checkImplementation(r,a,owners.get(r.service).runtime,slots.get(r.service));
    text(r.owner,120,"an owner",!declared);
    if(declared){
      check(allowed(r.disposition,Object.keys(requirementDispositions)),"Choose a supported requirement status.");
      check(r.test==="","Unlink the saved test before recording an exception.");
      text(r.reason,600,"a reason");
    }
    text(r.criteria,2000,"acceptance criteria");
    for(const key of ["operation","workflow","rule","test"]) text(r[key],180,key,true);
  }
  return a;
}

// Iterative traversals avoid a call-stack limit even on a very long chain.
function graph(a) {
  const upstream = new Map(), downstream = new Map();
  for(const s of a.services) { upstream.set(s.name,new Set()); downstream.set(s.name,new Set()); }
  for(const e of a.integrations) {
    if(!e.enabled)continue;
    downstream.get(e.source)?.add(e.target);
    upstream.get(e.target)?.add(e.source);
  }
  return {upstream,downstream};
}
function visit(from,edges) {
  const seen=new Set([from]);
  for(const key of seen) for(const item of edges.get(key)||[]) seen.add(item);
  seen.delete(from);
  return seen;
}
export function impact(a,name) {
  const {upstream,downstream}=graph(a);
  check(upstream.has(name),"Select a service from this architecture.");
  const direct=upstream.get(name);
  return {direct:[...direct].sort(),transitive:[...visit(name,upstream)].filter(n=>!direct.has(n)).sort(),
    downstream:[...visit(name,downstream)].sort(),
    integrations:a.integrations.filter(e=>e.source===name||e.target===name).map(e=>e.id),
    requirements:a.requirements.filter(r=>r.service===name).map(r=>r.id)};
}
// Model a hard dependency at each declared synchronous hop. A queued
// delivery can be delayed, but it cannot roll back the sender's write.
export function outageImpact(a, unavailable) {
  const names = new Map(a.services.map(s => [s.id, s.name]));
  const upstream = new Map(a.services.map(s => [s.name, new Set()]));
  check(upstream.has(unavailable), "Select a service from this architecture.");
  for (const edge of a.relations || []) {
    if (edge.proposal || !["http", "rpc"].includes(edge.kind)) continue;
    const caller = names.get(edge.from);
    if (caller) upstream.get(names.get(edge.to))?.add(caller);
  }
  // Breadth first gives one shortest path per caller, even through cycles.
  const paths = new Map([[unavailable, unavailable]]);
  for (const [provider, path] of paths) {
    for (const caller of upstream.get(provider)) {
      if (!paths.has(caller)) paths.set(caller, caller + " → " + path);
    }
  }
  const queued = [];
  for (const link of a.integrations) {
    if (!link.enabled || !paths.has(link.target) || link.source === unavailable) continue;
    const attempts = link.retries ? "up to " + (1 + link.retries) + " attempts" : "1 attempt";
    queued.push(link.source + " → " + link.target + " · " + link.id + " · " + attempts);
  }
  paths.delete(unavailable);
  return { callers: [...paths.values()], queued };
}

export function graphAnalysis(a) {
  const {upstream,downstream}=graph(a);
  const cycles=[],isolated=[],shared=[],hubs=[],seen=new Set(),order=[];
  for(const [name,edges] of downstream) {
    const callers=upstream.get(name);
    if(!callers.size&&!edges.size)isolated.push(name);
    if(callers.size>1)shared.push(name);
    if(edges.size>Math.max(5,a.services.length/2))hubs.push(name);
    if(seen.has(name))continue;
    const stack=[[name,false]];
    while(stack.length){
      const [key,post]=stack.pop();
      if(post){order.push(key);continue}
      if(seen.has(key))continue;
      seen.add(key);stack.push([key,true]);
      for(const v of downstream.get(key)||[])if(!seen.has(v))stack.push([v,false]);
    }
  }
  seen.clear();
  for(const name of order.reverse()) {
    if(seen.has(name))continue;
    const component=new Set([name]);seen.add(name);
    for(const key of component) for(const v of upstream.get(key)||[]) if(!seen.has(v)){component.add(v);seen.add(v)}
    if(component.size>1)cycles.push([...component].sort());
  }
  return {cycles,isolated,shared,hubs};
}

// If removing a service breaks a directed path, at least one immediate
// predecessor loses a path to an immediate successor. Show one such pair
// per service. This checks the design, never infers runtime forwarding.
export function singleRelays(a) {
  const {upstream,downstream}=graph(a);
  // A dense graph can require thousands of searches. Index once and
  // reuse the same buffers instead of allocating sets in the inner loop.
  const names=[...downstream.keys()], relays=[];
  const index=new Map(names.map((name,i)=>[name,i]));
  const outgoing=names.map(name=>Array.from(downstream.get(name),target=>index.get(target)));
  const queue=new Uint32Array(names.length), seen=new Uint8Array(names.length);
  const isTarget=new Uint8Array(names.length);
  for(const [via,targets] of outgoing.entries()){
    if(!targets.length)continue;
    isTarget.fill(0);
    for(const target of targets)isTarget[target]=1;
    for(const source of upstream.get(names[via])){
      const start=index.get(source);
      seen.fill(0);
      seen[start]=seen[via]=1;
      queue[0]=start;
      let missing=targets.length-isTarget[start];
      for(let head=0,tail=1;head<tail&&missing;head++){
        for(const next of outgoing[queue[head]]){
          if(seen[next])continue;
          seen[next]=1;
          queue[tail++]=next;
          missing-=isTarget[next];
        }
      }
      if(missing){
        const target=targets.find(id=>!seen[id]);
        relays.push({source,via:names[via],target:names[target]});
        break;
      }
    }
  }
  return relays;
}

// The compiler emits one operation per line. Keep its exact text beside the
// display metadata, including unrecognised operations on other engines.
export function operation(service,sql) {
 const index=/^CREATE (UNIQUE )?INDEX/i.test(sql);
 const logical=sql.match(/^(add|require|retire unused) (?:module:)?([\w/]+)(?:\.(\w+))?/i);
 const module=sql.match(/\bmodule\s*=\s*'([^']+)'/)?.[1]||logical?.[2]||"Shared";
 const fields=[...sql.matchAll(/->>\s*'([^']+)'\s*\)*\s*(ASC|DESC)?/gi)].map(m=>m[1]+(m[2]==="DESC"?" ↓":" ↑"));
 if(logical?.[3])fields.push(logical[3]);
 const table=sql.match(/(?: ON |TABLE (?:IF NOT EXISTS )?)(\w+)/i)?.[1]||"";
 const verb=index?(/^CREATE UNIQUE/i.test(sql)?"Create unique index":"Create index"):logical?logical[1]:sql.split(/\s+/).slice(0,2).join(" ");
 const risk=/^(require|drop|retire|alter|delete|create unique)/i.test(sql)?"Check data":index?"Index build":"Review";
 const label=[service,module,verb,logical?.[3]?module+"."+logical[3]:fields.join(", ")||table||sql].filter(Boolean).join(" · ");
 return {label,service,module,fields,table,verb,risk,sql};
}

// Documentation only. Runtime delivery remains exclusively in integrations.
export const relationKinds={http:"HTTP",rpc:"RPC",event:"Event",identifier:"Identifier",data:"Data access",external:"External"};
export const safeguards = {
  authentication: {unknown:"Not documented", none:"None", bearer:"Bearer token", mtls:"Mutual TLS", signed:"Signed request"},
  failure: {unknown:"Not documented", none:"No handler", reject:"Reject request", retry:"Retry", queue:"Queue for recovery", fallback:"Use fallback"},
  access: {unknown:"Not documented", denied:"Access denied", permitted:"Access permitted", database:"Direct database access"},
};
const dependencyKey = r =>
  JSON.stringify([r.from,r.to,r.kind,r.contract,r.version,r.method,r.path,r.resource,r.field]);

// Both the draft inspector and host validation must use the same ownership
// and input checks. A form can report a conflict without saving the draft.
function checkDependency(r,services,resources) {
  const documented = record(r) && own(r, "safeguards");
  exact(r,"id from to kind contract version proposal resource field method path permission description evidence" +
    (documented ? " safeguards" : ""),"relation");
  if (documented) {
    exact(r.safeguards, "authentication failure access", "safeguard");
    for (const [key, values] of Object.entries(safeguards)) {
      check(typeof r.safeguards[key] === "string" && own(values,r.safeguards[key]), "Choose a documented safeguard.");
    }
  }
  check(services.has(r.from),"Choose a known caller.");
  check(r.from!==r.to && (services.has(r.to) || /^external:[A-Za-z][\w-]{0,62}$/.test(r.to)),
    "Choose a different, known provider or an external ID.");
  check(own(relationKinds,r.kind)&&typeof r.proposal==="boolean","Check the relationship kind and evidence.");
  for(const k of ["contract","version","method","path","permission","description","evidence","resource","field"])
    text(r[k],k==="description"?512:160,k,true);
  check(!r.method || /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(r.method),"Choose an HTTP method.");
  check(!r.path || /^\/[A-Za-z0-9_{}\/-]*$/.test(r.path),"Use a path without host or query.");
  check(!r.evidence || /^[\w./#-]+$/.test(r.evidence)&&!r.evidence.includes("..")&&!r.evidence.startsWith("/"),
    "Use a project-relative evidence reference.");
  const owner=resources.get(r.resource);
  check(!r.resource || !!owner && owner.service===services.get(r.to),"Choose a module owned by the target.");
  check(!r.field || owner && Object.values(owner.fields).includes(r.field),"Choose a field on the target module.");
}

function validateRelations(a,ids) {
  const services=new Map(a.services.map(s=>[s.id,s.name])), resources=new Map(a.resources.map(r=>[r.id,r]));
  const seen=new Set();
  check(Array.isArray(a.relations)&&a.relations.length<=10000,"Choose up to 10,000 documented relationships.");
  for(const r of a.relations){
    checkDependency(r,services,resources);
    check(uuid.test(r.id)&&!ids.has(r.id),"Choose a unique relationship ID.");
    ids.add(r.id);
    const key=dependencyKey(r);
    check(!seen.has(key),"This contract is already recorded.");
    seen.add(key);
  }
}

// Two versions can legitimately coexist. Compare the same named operation
// on the same provider, including its other callers, without inferring a
// breaking change from adjacent operations, a module or a shared URL.
export function otherVersions(graph, edge) {
  if(!edge.contract || !edge.version)return [];
  return (graph.inbound.get(edge.to)||[]).filter(e =>
    e.id!==edge.id && e.kind===edge.kind && e.contract===edge.contract &&
    (e.method||"")===(edge.method||"") && (e.path||"")===(edge.path||"") &&
    !!e.version && String(e.version)!==String(edge.version));
}

export function dependencyReview(a,replacing) {
  const relations=(a.relations||[]).filter(e=>e.id!==replacing);
  const graph=topology({...a,relations});
  const known=new Set(relations.map(dependencyKey));
  const services=new Map(a.services.map(s=>[s.id,s.name])), resources=new Map(a.resources.map(r=>[r.id,r]));
  let from,to,cycle;
  return draft => {
    try {
      checkDependency(draft,services,resources);
      check(!known.has(dependencyKey(draft)),"This contract is already recorded.");
    } catch(e) {
      return {error:e.message,versions:[],cycle:[]};
    }
    // The path depends on the endpoints alone. Typing a long description
    // must not traverse the network on every keystroke.
    if(from!==draft.from || to!==draft.to){
      from=draft.from;
      to=draft.to;
      cycle=graph.path(to,from)||[];
    }
    return {versions:otherVersions(graph,draft),cycle};
  };
}
export function topology(a){
 const names=new Map(a.services.map(s=>[s.name,s.id]));
 const edges=(a.relations||[]).map(e=>({...e,status:!e.contract?"Unresolved":e.proposal?"Proposed":"Declared"}));
 for(const link of a.integrations){
   const resource=a.resources.find(r=>r.name===link.targetModule&&r.service===link.target);
   edges.push({...link,from:names.get(link.source),to:names.get(link.target),kind:["event","queue"].includes(link.protocol)?"event":"http",contract:link.topic||link.path,resource:resource?.id,
    mapped:link.mappings.map(m=>resource?.fields[m.to]),status:link.enabled?"Source definition":"Disabled",derived:true});
 }
 const inbound=new Map(),outbound=new Map();
 for(const e of edges)for(const [map,id] of [[inbound,e.to],[outbound,e.from]]){
   if(!map.has(id))map.set(id,[]);
   map.get(id).push(e);
 }
 const unverified=e=>["Unresolved","Proposed","Disabled"].includes(e.status);
 function matches(e,target){
   if(!target)return true;
   if(target.edge&&e.id!==target.edge)return false;
   if(target.resource&&e.resource!==target.resource)return false;
   // Compact field IDs are local to one resource.
   return !target.id || (!!target.resource && (e.field===target.id || e.mapped?.includes(target.id)));
 }
 function walk(start,direction="out",target,includeProposals=false){
   const found=new Map([[start,{id:start,via:[],depth:0}]]),incoming=direction==="in";
   const next=incoming?inbound:outbound;
   for(const item of found.values()){
     for(const e of next.get(item.id)||[]){
       if(!includeProposals&&unverified(e))continue;
       if(item.id===start&&!matches(e,target))continue;
       const id=incoming?e.from:e.to;
       if(id===start)continue;
       if(!found.has(id))found.set(id,{id,via:[],depth:item.depth+1,previous:item.id});
       found.get(id).via.push(e);
     }
   }
   found.delete(start);return [...found.values()];
 }
 function path(start,end){
   const reached=new Map(walk(start).map(n=>[n.id,n])),steps=[];
   for(let k=end;k!==start;){
     const node=reached.get(k);if(!node)return null;
     steps.push(node.via[0]);k=node.previous;
   }
   return steps.reverse();
 }
 function trace(start,target){
   const changes=walk(start,"in",target);
   const reached=new Map(changes.map(item=>[item.id,item]));
   const boundary=[],unmapped=[];
   const parents=new Map();
   for(const item of changes){
     // Only shortest paths can decrease distance at each hop. Keep parallel
     // operations and alternative parents, without revisiting a cycle.
     parents.set(item.id,item.via.filter(e=>
       (e.to===start?0:reached.get(e.to)?.depth)===item.depth-1));
   }
   for(const id of [start,...reached.keys()]){
     for(const e of inbound.get(id)||[]){
       if(id===start&&!matches(e,target)){
         if(!target.edge&&(!e.resource||
           (e.resource===target.resource&&target.id&&!e.field&&!e.mapped?.some(Boolean))))unmapped.push(e);
         continue;
       }
       if(unverified(e))boundary.push(e);
     }
   }
   function paths(id,limit=12){
     if(!Number.isSafeInteger(limit)||limit<1||limit>12)throw new RangeError("Show between 1 and 12 paths.");
     const items=[];
     if(!reached.has(id))return {items,limited:false};
     // Enumerate only on demand. A small graph can have exponentially many
     // equally short paths, so never build their Cartesian product.
     const chain=[];
     function visit(next){
       if(next===start){
         if(items.length===limit)return true;
         items.push([...chain]);
         return false;
       }
       for(const edge of parents.get(next)){
         chain.push(edge);
         if(visit(edge.to))return true;
         chain.pop();
       }
       return false;
     }
     return {items,limited:visit(id)};
   }
   return {changes,boundary,unmapped,links:[...parents.values()].flat(),paths};
 }
 return {edges,inbound,outbound,walk,path,trace};
}

// Both source review surfaces show the same draft-to-disk metadata changes.
export function catalogueChanges(before,after) {
  if(!after)return [];
  const rows=[];
  function compare(table,label,describe) {
    const previous=new Map((before?.[table]||[]).map(r=>[r.id,r]));
    for(const item of after[table]){
      const old=previous.get(item.id);
      previous.delete(item.id);
      if(!old)rows.push("Add "+label+" · "+describe(item));
      else if(JSON.stringify(old)!==JSON.stringify(item)){
        const from=describe(old),to=describe(item);
        rows.push("Update "+label+" · "+(from===to?to:from+" → "+to));
      }
    }
    for(const item of previous.values())rows.push("Remove "+label+" · "+describe(item));
  }
  if(JSON.stringify(before?.project)!==JSON.stringify(after.project)){
    const title=p=>[p.name,p.version,profiles[p.profile],p.description].filter(Boolean).join(" · ");
    rows.push(before?"Update project · "+title(before.project)+" → "+title(after.project):"Create project record · "+title(after.project));
  }
  compare("services","service",s=>{
    const setup=s.setup?[s.setup.generator,s.setup.database,...s.setup.environments.map(p=>
      [setupEnvironments[p.name],...p.settings,...p.checks.map(key=>setupTasks[key])].join(" · "))]:[];
    return [s.name,s.label,s.owner,s.unit,...s.domains,s.archived?"Archived":"Active",s.x+", "+s.y,...setup].filter(Boolean).join(" · ");
  });
  if(before)compare("resources","module",m=>m.service+" / "+m.name+" · "+(m.archived?"Archived":"Active")+
    (m.logicalDomain?" · Domain "+m.logicalDomain:""));
  compare("requirements","requirement",r=>[r.id,r.service,r.module,r.owner,r.workflow,r.rule,r.operation,r.test,r.criteria,
    requirementDispositions[r.disposition],r.reason,...(r.implementation?
      [implementationKinds[r.implementation.kind],r.implementation.dependency,
       ...r.implementation.files.map(f=>f.path+" ("+f.sha256.slice(0,12)+")")]:[])].filter(Boolean).join(" · "));
  return rows;
}

// Review only declared facts. A matching path cannot attest to a deployed
// route, and an empty permission field cannot prove anonymous access.
export function contractReview(architecture, describe = text => text) {
  const names = new Map(architecture.services.map(s => [s.id, s.name]));
  const ids = new Map(architecture.services.map(s => [s.name, s.id]));
  const label = id => names.get(id) || (ids.has(id.slice(9)) ? id : id.replace(/^external:/, ""));
  const owners = new Map(), versions = new Map(), routes = new Map(), duplicates = new Map();
  const operations = new Map();
  const result = {noContract: [], noPermission: [], grantMismatch: [], unbound: [], data: [], disabled: [],
    anonymous: [], noHandler: [], denied: [], database: [], unprotected: [], undocumented: []};
  function add(index, key, value) {
    if (!index.has(key)) index.set(key, new Set());
    index.get(key).add(value);
  }
  const route = (from, to, method, path) => JSON.stringify([from, to, method, path]);
  for (const link of architecture.integrations) {
    if (!link.enabled) {
      result.disabled.push(link.id);
      continue;
    }
    const provider=ids.get(link.target), caller=ids.get(link.source);
    add(owners, provider, link.source);
    const target = route(caller, provider, link.method, link.path);
    add(routes,target,link.permission);
    const key = JSON.stringify([target,link.sourceModule,link.targetModule,link.trigger,link.tenant,link.organization]);
    if (!duplicates.has(key)) duplicates.set(key, { any: new Set(), transitions: new Map() });
    const group = duplicates.get(key);
    if (link.transition) add(group.transitions, JSON.stringify(link.transition), link.id);
    else group.any.add(link.id);
  }
  for (const edge of architecture.relations || []) {
    if (edge.proposal) continue;
    const from = label(edge.from), to = label(edge.to);
    const pair = from + " → " + to;
    const detail = pair + (edge.contract ? " · " + edge.contract : "");
    const policy = edge.safeguards;
    if (policy?.access === "denied") result.denied.push(describe(detail,edge));
    if (policy?.access === "database") result.database.push(describe(detail,edge));
    if (edge.kind !== "identifier") {
      if (policy?.authentication === "none") {
        result.anonymous.push(describe(detail,edge));
        if (["http","rpc","external"].includes(edge.kind) && !edge.permission?.trim())
          result.unprotected.push(describe(detail,edge));
      }
      if (policy?.failure === "none") result.noHandler.push(describe(detail,edge));
      const missing = Object.keys(safeguards).filter(key => !policy || policy[key] === "unknown");
      if (missing.length) result.undocumented.push(describe(detail + " · " +
        missing.map(key => ({authentication:"authentication",failure:"error handling",access:"data access"})[key]).join(", "),edge));
    }
    if (!edge.contract?.trim()) result.noContract.push(describe(pair,edge));
    if (edge.kind === "data") result.data.push(describe(detail,edge));
    if (edge.kind !== "http" && edge.kind !== "rpc") continue;
    if (!edge.permission?.trim()) result.noPermission.push(describe(detail,edge));
    if (edge.kind === "http") {
      const grants=routes.get(route(edge.from,edge.to,edge.method,edge.path));
      if(!grants)result.unbound.push(describe(detail,edge));
      else if(edge.permission?.trim()&&!grants.has(edge.permission))
        result.grantMismatch.push(describe(detail+" · "+edge.permission+" ≠ "+[...grants].sort().join(", "),edge));
    }
    if (!edge.contract?.trim()) continue;
    add(owners,edge.to,from);
    if (edge.version?.trim() && names.has(edge.to)) {
      add(operations, JSON.stringify([edge.contract, edge.version, edge.kind, edge.method, edge.path]), to);
    }
    if (edge.version?.trim()) add(versions,JSON.stringify([edge.to,edge.kind,edge.contract,edge.method,edge.path]),edge.version);
  }
  const multiple = index => [...index].filter(([,values]) => values.size > 1);
  const list = values => [...values].sort().join(", ");
  // Unrestricted status links run on every completed edge. Keep each
  // edge separate so an approval and its reversal never appear as a pair.
  const overlaps = [];
  for (const { any, transitions } of duplicates.values()) {
    if (!transitions.size && any.size > 1) overlaps.push(list(any));
    for (const exact of transitions.values()) {
      if (any.size + exact.size > 1) overlaps.push(list([...any, ...exact]));
    }
  }
  return {
    ...result,
    duplicates: overlaps,
    sameOperation: multiple(operations).map(([key, providers]) => {
      const [contract, version, kind, method, path] = JSON.parse(key);
      const operation = kind === "http" ? method + " " + path : "RPC";
      return [contract, version, operation, list(providers)].join(" · ");
    }),
    versions: multiple(versions).map(([key,values])=>{
      const [owner,,name] = JSON.parse(key);
      return label(owner) + " · " + name + " · " + list(values);
    }),
    shared: multiple(owners).map(([owner,callers])=>label(owner)+" · "+list(callers)),
  };
}

// Compare the actual old and new bindings. A version increment alone does
// not break a client. Ignore presentation order and operational retry knobs.
export function contractChanges(before,after) {
  if(!before)return [];
  const changes=[];
  for(const [key,label] of Object.entries({
    source:"Sender",sourceModule:"Source module",target:"Receiver",targetModule:"Target module",
    protocol:"Protocol",trigger:"Operation",transition:"Transition",method:"Method",path:"Collection path",
    topic:"Event topic",permission:"Permission",tenant:"Tenant",organization:"Organization",
    receiptField:"Receipt field",ordered:"Record ordering",synchronize:"Versioned snapshots",afterDelivery:"Incoming version",compensates:"Compensates",clientCredentials:"OAuth client credentials",auditReceipts:"Delivery receipts",externalWebhook:"External webhook receiver"
  })){
    const show=v=>Array.isArray(v)?v.join(" → "):v===true?"Enabled":v||"None";
    if(JSON.stringify(before[key])!==JSON.stringify(after[key]))
      changes.push(label+" · "+show(before[key])+" → "+show(after[key]));
  }
  const next=new Map(after.mappings.map(field=>[field.to,field]));
  for(const old of before.mappings){
    const field=next.get(old.to);
    if(!field){changes.push(old.to+" was removed");continue}
    next.delete(old.to);
    if(old.type!==field.type)changes.push(old.to+" changed type · "+old.type+" → "+field.type);
    if(!old.required&&field.required)changes.push(old.to+" is now required");
    if(old.required&&!field.required)changes.push(old.to+" can now be omitted");
    if(old.from!==field.from)changes.push(old.to+" now uses "+field.from+" instead of "+old.from);
    if(old.transform!==field.transform)changes.push(old.to+" transformation · "+old.transform+" → "+field.transform);
  }
  for(const field of next.values())if(field.required)changes.push(field.to+" is a new required field");
  return changes;
}
