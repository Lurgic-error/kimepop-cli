// Portable source references are inert data. No file is looked up by a
// supplied path. The host indexes files in a checked service snapshot.
export const kinds = Object.freeze({
  policy: "Access policy",
  rule: "Business rule",
  workflow: "Workflow",
  action: "Business action",
  integration: "Integration",
  startup: "Service startup",
  other: "Other behavior",
});

const safe = /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*(?:\/[a-zA-Z0-9_][a-zA-Z0-9_.-]*)*$/;
const go = /^(?:(?:internal|cmd|pkg)\/.+|main)\.go$/;
const node = /^(?:src\/.+|app|index|server)\.(?:js|mjs|cjs|ts)$/;
const code = /^(?:internal\/(?:modules|domain|application)|src\/modules)\/(.+)$/;

// Match the nearest module, including a child whose directory lies inside
// the parent. Application entry points and service helpers have no module.
export function sourceOwner(path, runtime, modules) {
  if (typeof path !== "string" || path.length > 512 || !safe.test(path) || path.includes("..") ||
      !(runtime === "go" ? go : runtime === "node" ? node : null)?.test(path) ||
      /(?:^|\/)(?:_generated|node_modules|vendor|coverage|dist|build|fixtures)(?:\/|$)|^(?:internal|src)\/core\/|(?:_gen(?:_test)?\.go|\.d\.ts)$/.test(path))
    return null;
  const match = code.exec(path);
  if (!match || !match[1].includes("/")) return "";
  let dir = match[1].slice(0,match[1].lastIndexOf("/"));
  while (dir) {
    if (modules.has(dir)) return dir;
    if (!dir.includes("/")) break;
    dir = dir.slice(0,dir.lastIndexOf("/"));
  }
  // Unknown module paths must never be treated as common helpers.
  return /^(?:internal|src)\/modules\//.test(path) || path.startsWith("internal/domain/") ? null : "";
}

export function dependencies(a, service) {
  const names = new Map(a.services.map(s=>[s.id,s.name]));
  const result = new Map();
  for (const r of a.relations||[]) {
    const from=names.get(r.from), to=names.get(r.to)||r.to;
    if (service===from || service===to)
      result.set("relation:"+r.id,[from+" → "+to,r.contract||r.kind,r.version,r.proposal?"Proposed":!r.contract?"Unresolved":""].filter(Boolean).join(" · "));
  }
  for (const link of a.integrations) {
    if (service===link.source || service===link.target)
      result.set("integration:"+link.id+"@"+link.version,link.source+" → "+link.target+" · "+link.id+" v"+link.version+(link.enabled?"":" · Disabled"));
  }
  return result;
}

function shape(value,keys) {
  return value && typeof value==="object" && !Array.isArray(value) &&
    keys.length===Object.keys(value).length && keys.every(key=>Object.hasOwn(value,key));
}

export function checkImplementation(r, a, runtime, modules) {
  const spec = r.implementation;
  if (!shape(spec,["kind","dependency","files"]) || typeof spec.kind!=="string" || !Object.hasOwn(kinds,spec.kind) ||
      typeof spec.dependency!=="string" || spec.dependency && !dependencies(a,r.service).has(spec.dependency) ||
      !Array.isArray(spec.files) || !spec.files.length)
    throw Error("Check the implementation, connected service and files for "+r.id+".");
  const paths = new Set();
  for (const f of spec.files) {
    if (!shape(f,["path","sha256"]) || typeof f.sha256!=="string" || !/^[a-f0-9]{64}$/.test(f.sha256) || paths.has(f.path))
      throw Error("Choose distinct files with a complete source digest for "+r.id+".");
    const owner=sourceOwner(f.path,runtime,modules);
    if (owner===null || owner && r.module && r.module!==owner)
      throw Error("Choose source files from the service and module responsible for "+r.id+".");
    paths.add(f.path);
  }
}

export const fileKey = (service,path) => service + "/" + path;
export const fileIndex = files => new Map(files.map(f=>[fileKey(f.service,f.path),f]));

// A file match establishes byte identity only. It never supplies an API
// result, grant, identity or release approval.
export function compareImplementation(r, index) {
  if (!r.implementation) return {status:"unlinked", files:[]};
  const files = r.implementation.files.map(({path,sha256})=>{
    const current=index?.get(fileKey(r.service,path));
    const status=!index?"unchecked":!current?"missing":current.sha256===sha256?"matched":"changed";
    return {path,sha256,status,...(current && {current:current.sha256})};
  });
  const status=["unchecked","missing","changed"].find(s=>files.some(f=>f.status===s))||"matched";
  return {status,files};
}
