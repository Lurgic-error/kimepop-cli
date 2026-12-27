// Never return arbitrary project contents. Restrict previews to static module
// declarations and generator-owned code. Omit questionable files as a unit.
const execute = require("node:util").promisify(require("node:child_process").execFile);
const { publicDefinition, safeText, nodeDiff, staticNodeSpec, generatedComparison } = require("./source-inspector");
const { createHash } = require("node:crypto");
const ownership = require("./source-ownership");
function diffText({rel,old,next}) {
 if(/^src\/modules\/[\w/]+\/_generated\/schema\.js$/.test(rel))return nodeDiff(old,next);
 if(!/^(?:internal\/(?:modules|domain)|src\/modules)\/[\w/]+\/\w+\.spec\.(?:js|json)$/.test(rel))return;
 const lines=[];
 for(const file of [old,next]){
   if(!file){lines.push([]);continue}
   const raw=safeText(file);
   if(!publicDefinition(rel,raw))return;
   const shown=rel.endsWith(".spec.js")?staticNodeSpec(raw).declaration:raw;
   lines.push(shown.split("\n"));
 }
 const [a,b]=lines;
 let start=0,end=0;
 while(start<a.length&&a[start]===b[start])start++;
 while(end<Math.min(a.length,b.length)-start&&a.at(-end-1)===b.at(-end-1))end++;
 const from=Math.max(0,start-5);
 const diff=["@@ -"+(from+1)+", "+(a.length-end-from)+" +"+(from+1)+", "+(b.length-end-from)+" @@",
   ...a.slice(from,start).map(s=>"  "+s),...a.slice(start,a.length-end).map(s=>"- "+s),
   ...b.slice(start,b.length-end).map(s=>"+ "+s),...b.slice(b.length-end,b.length-end+4).map(s=>"  "+s)].join("\n");
 if(diff.length<=65536)return diff;
}
// A project may contain arbitrary Markdown. Never read a path from the
// project to establish trust. Show only headings from the installed edition
// when every version involved is byte-identical to that edition.
function guideOutline({ rel, old, next }, go) {
  if (rel !== "docs/_generated/KIMEPOP.md" && !(go && rel === "docs/_generated/GUI.md")) return;
  try {
    const edition = go
      ? require("node:fs").readFileSync(require.resolve(rel.endsWith("/GUI.md") ? "../docs/GUI.md" : "../docs/GO.md"))
      : Buffer.from(
          require("../utils/fs").generatedBanner("md", "kimepop") +
            require("../generators/kimepopReference").generateKimepopReference(),
        );
    if ((old && !old.data.equals(edition)) || (next && !next.data.equals(edition))) return;
    return edition.toString("utf8").split(/\r?\n/)
      .filter((line) => /^#{1,2} [\w ,./()+&-]{1,120}$/.test(line) && safeText({ data: Buffer.from(line) }))
      .slice(0, 12).join("\n");
  } catch {
    // A different release, or a host without a bundled handbook.
    return;
  }
}

function moduleEffects({ before, after, requested, go }) {
  const related = new Map();
  const link = (name, other) => {
    if (!requested.has(name) && requested.has(other)) {
      if (!related.has(name)) related.set(name, new Set());
      related.get(name).add(other);
    }
  };
  function side({ sources, files }) {
    const hashes = ownership.ownedFiles(files);
    const visible = new Map();
    for (const [name, { mod }] of sources) {
      for (const f of mod.fields) {
        if (f.type !== "ref" || !sources.has(f.arg)) continue;
        link(name, f.arg);
        link(f.arg, name);
      }
      if (name.includes("/")) {
        const parent = name.slice(0, name.lastIndexOf("/"));
        link(name, parent);
        link(parent, name);
      }
    }
    return (rel, entry) => {
      const root = go ? /^internal\/(?:modules|domain|application)\// : /^src\/modules\//;
      if (!root.test(rel)) return;
      const path = rel.replace(root, "");
      const segments = path.split("/");
      segments.pop();
      while (segments.length > 1 && !sources.has(segments.join("/"))) segments.pop();
      const name = segments.join("/");
      const source = sources.get(name);
      if (!source || source.mod.domain === "iam" || source.spec.iam || source.spec.contextPolicy || source.spec.accessRules?.length) return;
      const tail = path.slice(name.length + 1);
      if (rel === source.rel) return { name, origin: "definition" };
      if (Object.hasOwn(hashes, rel))
        return ownership.unchanged(hashes, rel, entry) ? { name, origin: "tracked" } : undefined;
      if (!ownership.generated(rel, entry)) return;
      if (go ? tail.includes("/") : !/^(?:(?:tests\/)?_generated\/[\w.]+\.js|docs\/API\.md)$/.test(tail)) return;
      if (!go) {
        const style = tail.endsWith(".md") ? "md" : "js";
        const banner = Buffer.from(require("../utils/fs").generatedBanner(style, source.rel.split("/").at(-1)));
        if (!entry.data.subarray(0, banner.length).equals(banner)) return;
      }
      // Generated files may no longer contain a field's original read rules.
      // Never use their appearance alone as evidence that a diff is public.
      if (!visible.has(name))
        visible.set(name, publicDefinition(source.rel, safeText(files.get(source.rel))));
      if (visible.get(name)) return { name, origin: "generated", tail };
    };
  }
  const prior = side(before);
  const staged = side(after);
  const matches = new Map();
  function describe(change, row) {
    const { rel, old, next } = change;
    const outline = guideOutline(change, go);
    if (outline) {
      Object.assign(row, { effect: "refresh", origin: "guide", outline });
      return;
    }
    const a = old && prior(rel, old);
    const b = next && staged(rel, next);
    if ((old && !a) || (next && !b) || (a && b && (a.name !== b.name || a.origin !== b.origin))) return;
    const owner = a || b;
    if (!owner) return;
    const { name, origin } = owner;
    const dependencies = related.get(name);
    const effect = requested.has(name)
      ? origin === "generated" ? "generated" : "requested"
      : dependencies ? "dependency" : "refresh";
    Object.assign(row, { module: name, origin, effect });
    if (effect === "dependency" && dependencies.size === 1) row.related = dependencies.values().next().value;

    // These links describe exact generated content only. They never collapse
    // the remove/add pair, authorize a write or imply a database rename.
    if ((old && next) || origin !== "generated" || !requested.has(name) || !/\.(?:js|go)$/.test(owner.tail))
      return;
    const entry = old || next;
    if (!safeText(entry) || !safeText({ data: Buffer.from(rel) })) return;
    const key = owner.tail + ":" + createHash("sha256").update(entry.data).digest("hex");
    if (!matches.has(key)) matches.set(key, []);
    matches.get(key).push({ row, entry });
  }
  function pair() {
    for (const entries of matches.values()) {
      if (entries.length !== 2) continue;
      const [a, b] = entries;
      if (a.row.action === b.row.action || !a.entry.data.equals(b.entry.data)) continue;
      a.row.identicalPath = b.row.path;
      b.row.identicalPath = a.row.path;
    }
  }
  return { describe, pair };
}

function fileReview(changes, context) {
  let budget = 1024 * 1024;
  const effects = context && moduleEffects(context);
  const rows = changes.map((change) => {
    const { rel, old, next } = change;
    const row = { path: rel, action: !old ? "Add" : !next ? "Remove" : "Update" };
    effects?.describe(change, row);
    if (context?.workspace) return row;
    if (context?.go && row.origin === "generated" && rel.endsWith(".go")) {
      // Generated banners identify a file category, not every line of code.
      // Restrict excerpts to approved field declarations on both sides.
      row.comparison = "summary";
      if (budget <= 0 || rel !== "internal/modules/" + row.module + "/module_gen.go") return row;
      const fields = generatedComparison(
        change,
        true,
        context.before.sources.get(row.module)?.mod,
        context.after.sources.get(row.module)?.mod,
      );
      if (!fields?.length) return row;
      const diff = fields.join("\n");
      const bytes = Buffer.byteLength(diff);
      if (bytes <= 65536 && bytes <= budget) {
        budget -= bytes;
        row.comparison = "fields";
        row.diff = diff;
      }
      return row;
    }
    if (row.outline) {
      budget -= Buffer.byteLength(row.outline);
      if (budget < 0) delete row.outline;
    } else if (budget > 0 && (!context || row.origin === "definition" || row.origin === "generated")) {
      const diff = diffText(change);
      if (diff && (budget -= Buffer.byteLength(diff)) >= 0) row.diff = diff;
    }
    return row;
  });
  effects?.pair();
  return rows;
}
async function offline(cli,stage){
 try{
   // migrate diff reads source only. Do not forward deployment configuration.
   const {stdout}=await execute(cli[0],[...cli.slice(1),"migrate","diff"],{cwd:stage,timeout:15000,maxBuffer:2<<20,env:{PATH:process.env.PATH,HOME:process.env.HOME}});
   const lines=stdout.trim().split(/\r?\n/).filter(Boolean);
   if(lines.some(s=>/-----BEGIN|:\/\/|bearer\s|password\s*[:=]/i.test(s)))return;
   return lines;
 }catch{return}
}
function delta(before,after){
 if(!before||!after)return;
 const a=new Set(before),b=new Set(after);
 return {baseline:before.length,staged:after.length,added:after.filter(x=>!a.has(x)),removed:before.filter(x=>!b.has(x))};
}
module.exports={diffText,fileReview,offline,delta};
