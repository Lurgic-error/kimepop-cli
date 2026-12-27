// Every row is an executable event binding. No decorative relationships.
// Owner 99 has two effects for approvals, one for returns, and a catch-all
// on the same receiver. Only the catch-all may overlap both decisions.
const decisions = [
  ["draft", "submitted"],
  ["submitted", "approved"],
  ["submitted", "returned"],
  ["returned", "draft"],
];
const owners = Array.from({length:100}, (_, i) => "owner" + String(i).padStart(3, "0"));
const eventId = (i, index) => "delivery-" + i + "-" + index;
const topic = (i, index) => "claim.v1.owner" + i + ".event" + index;
const uuid = i => "00000000-0000-4000-8000-" + String(i).padStart(12, "0");
const payload = {reference:"case-a", quantity:3};

async function workflowNetwork() {
  const { blank, moduleSpec, field } = await import("../../gui/web/design.mjs");
  const { architectureFor, ownersOf } = await import("../../gui/web/project-model.mjs");
  const { connection } = await import("../../gui/web/project-links.mjs");
  const design = { ...blank(), name:owners[0], runtime:"go", database:"sqlite", nodeDatabase:"sqlite",
    modules:[], serviceProfiles:[] };
  for (const [i, name] of owners.entries()) {
    if (i%2) design.serviceProfiles.push({name, runtime:"node", database:"sqlite"});
    const mod = moduleSpec("claim");
    if (i) mod.service = name;
    mod.fields = [field("reference","string",true), field("quantity","integer",true), field("verified","boolean")];
    mod.statuses = ["draft","submitted","approved","returned"];
    mod.behavior = {
      transitions:{draft:["submitted"], submitted:["approved","returned"], approved:[], returned:["draft"]},
      workflowPolicy:{
        version:1, rules:[
          {id:"positive",onWrite:true,condition:{field:"quantity",op:"gt",value:"0"}},
          {id:"eligible",condition:{field:"verified",op:"eq",value:"true"}},
        ],
        guards:[
          {from:"draft",to:"submitted",required:["reference"]},
          {from:"submitted",to:"approved",rule:"eligible",permission:"claims:approve",independent:true,reason:true},
        ],
      },
    };
    design.modules.push(mod);
  }
  const services = ownersOf(design);
  const a = design.architecture = architectureFor(design,services);
  a.project.id = uuid(1);
  a.services.forEach((s,i)=>{s.id=uuid(100+i)});
  a.resources.forEach((m,i)=>{m.id=uuid(1000+i)});
  const ctx = { a, services, modules:design.modules };
  const base = connection(ctx, owners[0], owners[1]);
  for (const [i, source] of owners.entries()) {
    for (let j=0;j<50;j++) {
      const special = i===99 && j>=46;
      const target = owners[special ? 98 : (i+j+1)%owners.length];
      const transition = special ? [1,1,2,null][j-46] : j%decisions.length;
      a.integrations.push({
        ...base, id:eventId(i,j), source, target, enabled:true, protocol:"event", topic:topic(i,j),
        trigger:"changeStatus", ...(transition===null?{}:{transition:[...decisions[transition]]}),
        mappings:[
          {from:"reference",to:"reference",type:"string",required:true,transform:"uppercase"},
          {from:"quantity",to:"quantity",type:"integer",required:true,transform:"copy"},
        ],
      });
    }
  }
  return design;
}

module.exports = { workflowNetwork, decisions, owners, eventId, topic, payload };
