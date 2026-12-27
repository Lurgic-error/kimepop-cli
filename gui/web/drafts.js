// Browser designs are data only. Keep malformed/newer versions intact, and
// require an explicit decision before replacing an unreadable design.
import { button, el, icon, modal, panel } from "./ui.js";
import { designBytes, readDesign } from "./design.mjs";

// Browser storage is synchronous and quota-limited. Keep ordinary designs as JSON
// and retain compatibility with earlier shared-field lists. Compress less repetitive
// large designs with a bounded native stream, outside the input handler.
const compressed = raw => raw?.startsWith('{"packed":2,');
function indexFor(d) {
  return {name:d.architecture?.project.name || d.name, runtime:d.runtime, count:d.modules.length};
}
async function compressDraft(index,raw) {
  const blob = new Blob([raw]);
  if (blob.size > designBytes) throw Error("This design exceeds the portable file budget.");
  const stream = blob.stream().pipeThrough(new CompressionStream("gzip"));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  const parts = [];
  for(let i=0;i<bytes.length;i+=16384) parts.push(String.fromCharCode(...bytes.subarray(i,i+16384)));
  return JSON.stringify({packed:2,index,size:blob.size,data:btoa(parts.join(""))});
}
async function inflateDraft({index,size,data}) {
  if(!Number.isSafeInteger(size)||size<=0||size>designBytes||typeof data!=="string")
    throw Error("Invalid stored design size.");
  const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const result = new Uint8Array(size);
  let pos=0;
  try {
    for(;;) {
      const {done,value}=await reader.read();
      if(done) break;
      if(value.length>size-pos) throw Error("Stored design exceeds its declared size.");
      result.set(value,pos);
      pos+=value.length;
    }
  } finally {
    await reader.cancel().catch(()=>{});
  }
  if(pos!==size) throw Error("Stored design was truncated.");
  const design=readDesign(new TextDecoder("utf-8",{fatal:true}).decode(result));
  if(JSON.stringify(index)!==JSON.stringify(indexFor(design))) throw Error("Project details have changed.");
  return design;
}
export function draftSummary(raw) {
  if(!compressed(raw)) {
    const draft=unpackDraft(raw);
    return {...indexFor(draft),draft};
  }
  const {index}=JSON.parse(raw);
  if(typeof index?.name!=="string"||index.name.length>120||!["node","go"].includes(index.runtime)||
    !Number.isSafeInteger(index.count)||index.count<0) throw Error("Missing project details.");
  return index;
}
export function packDraft(design,raw=JSON.stringify(design)) {
  if(raw.length<2*1024*1024) return raw;
  const dictionary=new Map();
  const modules=design.modules.map(m=>{
    const key=JSON.stringify(m.fields);
    if(!dictionary.has(key)) dictionary.set(key,dictionary.size);
    return {...m,fields:dictionary.get(key)};
  });
  const packed=JSON.stringify({packed:1,design:{...design,modules},lists:[...dictionary.keys()]});
  const next=packed.length<raw.length ? packed:raw;
  if(next.length<2*1024*1024||!globalThis.CompressionStream||!globalThis.DecompressionStream) return next;
  return compressDraft(indexFor(design),raw);
}
export function unpackDraft(raw) {
  if(compressed(raw)) return inflateDraft(JSON.parse(raw));
  if(!raw?.startsWith('{"packed":1,')) return readDesign(raw);
  const {design,lists}=JSON.parse(raw);
  let size=0;
  for(const m of design.modules){
    const list=lists[m.fields];
    if(!Number.isSafeInteger(m.fields)||typeof list!=="string"||(size+=list.length)>designBytes)
      throw Error("Invalid stored field list.");
    m.fields=JSON.parse(list);
  }
  return readDesign(JSON.stringify(design));
}

// A reload may continue a small, public design's undo stack in this tab.
// Never include folder sessions, input elements, credentials or source drafts.
// The saved design remains authoritative. Old or damaged history is disposable.
const editBudget = 512 * 1024;
const publicDraftKeys = new Set([
  "version", "name", "runtime", "database", "nodeDatabase", "enterprise", "modules",
  "serviceProfiles", "iam", "iamRuntime", "iamDatabase", "architecture",
]);
const privateEdit = /"(?:__proto__|prototype|constructor|recordAccess|lockedViews|workspace|environment|credentials?|default|secret|encrypted|sensitive|password|privateKey|authorization|cookie|token|accessToken|refreshToken|apiKey|session)"|-----BEGIN .*PRIVATE KEY|bearer\s+\S+|:\/\/[^/\s]+:[^/\s]+@|eyJ[\w-]+\.eyJ[\w-]+\.|(?:password|token|secret|api[_-]?key)\s*[:=]/i;
function editCache(key, original) {
  const slot = "kimepop.edits." + key;
  function eligible(content, owner) {
    if (typeof content !== "string" || content.length > editBudget || privateEdit.test(content)) return false;
    const parsed = readDesign(content);
    return Object.keys(parsed).every((k) => publicDraftKeys.has(k)) && JSON.stringify(parsed) === content &&
      parsed.name === owner.name &&
      parsed.architecture?.project.id === owner.architecture?.project.id;
  }
  return {
    take(design) {
      try {
        const json = sessionStorage.getItem(slot);
        sessionStorage.removeItem(slot);
        if (!json || json.length > editBudget || design !== original) return;
        const { version, cursor, entries } = JSON.parse(json);
        if (version !== 1 || !Array.isArray(entries) || entries.length > 41 || !Number.isInteger(cursor) ||
            entries[cursor]?.content !== JSON.stringify(design) ||
            !entries.every((e) => eligible(e.content, design))) return;
        return { entries: entries.map(({ content }) => ({ content })), cursor };
      } catch { /* Keep editing the confirmed draft without this tab's history. */ }
    },
    keep(design, entries, cursor) {
      try {
        sessionStorage.removeItem(slot);
        if (entries.length < 2 || entries[cursor].content.length > editBudget ||
            localStorage.getItem(key) !== entries[cursor].content ||
            JSON.stringify(design) !== entries[cursor].content) return;
        // Trim the farthest snapshots first. Leave large or sensitive drafts
        // in memory only. No undo entry can displace another saved design.
        let start = 0, end = entries.length;
        let size = entries.reduce((n,e) => n + e.content.length, 0);
        while (size > editBudget && end - start > 1)
          size -= entries[cursor - start >= end - 1 - cursor ? start++ : --end].content.length;
        const slice = entries.slice(start, end).map(({ content }) => ({ content }));
        if (slice.length < 2 || !slice.every((e) => eligible(e.content, design))) return;
        const json = JSON.stringify({ version: 1, cursor: cursor - start, entries: slice });
        if (new TextEncoder().encode(json).length <= editBudget) sessionStorage.setItem(slot, json);
      } catch { /* Private mode and storage quotas must not disrupt the editor. */ }
    },
  };
}

export async function draftStore(key) {
  let baseline;
  let data;
  try {
    baseline=localStorage.getItem(key);
  } catch {
    return {disabled:true,store:()=>"disabled"};
  }
  if (baseline!==null) {
    try {
      data=await unpackDraft(baseline);
    } catch {
      return {original:baseline,invalid:true};
    }
  }

  // Compare after compression as well. Newer edits in this tab win, but
  // never overwrite another tab's revision while a save is being prepared.
  let confirmed = compressed(baseline) ? JSON.stringify(data) : null;
  let revision = 0;
  let pending;
  function write(next, content, expected) {
    const saved=localStorage.getItem(key);
    if(saved!==next && saved!==baseline) return "conflict";
    if(revision!==expected) return "superseded";
    if(saved!==next) localStorage.setItem(key,next);
    baseline=next;
    confirmed=compressed(next) ? content : null;
    return "saved";
  }
  return {
    data,
    edits: editCache(key, data),
    // Compress before review. Cancel never enqueues a save. Confirmation
    // checks both the visible and stored draft before changing either one.
    async stageReplacement(design) {
      const expected = revision;
      const content = JSON.stringify(design);
      const next = await packDraft(design, content);
      return () => {
        try {
          const result = write(next, content, expected);
          if (result === "saved") {
            revision++;
            pending = null;
          }
          return result;
        } catch {
          return "disabled";
        }
      };
    },
    store(design, content = JSON.stringify(design)) {
      if(pending?.content===content) return pending.promise;
      const current=++revision;
      pending=null;
      function commit(next) {
        if (revision!==current) return "superseded";
        return write(next,content,current);
      }
      try{
        if(content===confirmed)return commit(baseline);
        const next=packDraft(design,content);
        if(typeof next==="string")return commit(next);
        const promise=next.then(commit).catch(()=>"disabled").finally(()=>{
          if(revision===current)pending=null;
        });
        pending={content,promise};
        return promise;
      }catch{
        return "disabled";
      }
    }
  };
}
export function fileDetails(file) {
  return el(
    "div",
    { class: "selected-design" },
    icon("document"),
    el(
      "div",
      {},
      el("strong", {}, file.name),
      el("p", {}, "JSON · " + file.size.toLocaleString() + " bytes"),
    ),
  );
}

export function recoveryPage({ key, original, starter, download, upload }) {
  const restore = () =>
    download(new Blob([original], { type: "application/octet-stream" }), "original.kimepop.json");
  const originalSize = new Blob([original]).size;
  function replace(draft, file, inherited = []) {
    const error = el("p", { role: "alert", tabindex: -1 });
    const body = el(
      "div",
      { class: "body" },
      file ? fileDetails(file) : null,
      ...inherited,
      el(
        "p",
        {},
        "Replace 1 unreadable design (" +
          originalSize.toLocaleString() +
          " bytes) in this browser with " +
          draft.name +
          "?",
      ),
      el("p", {}, "The original will no longer be available here. Download it first to keep a copy."),
      error,
    );
    const dialog = modal("Replace saved design?", body);
    dialog.classList.add("domain-form", "draft-recovery-dialog");
    const commit = button(
      "Replace 1 draft",
      null,
      async () => {
        commit.disabled = true;
        try {
          const packed = await packDraft(draft);
          if (!dialog.open) return;
          if (localStorage.getItem(key) !== original) {
            error.textContent = "This design changed in another tab. Reload to review the latest copy.";
            commit.disabled = true;
            error.focus();
            return;
          }
          localStorage.setItem(key, packed);
        } catch {
          commit.disabled = false;
          error.textContent = "Could not save the replacement. The original draft is unchanged.";
          error.focus();
          return;
        }
        location.reload();
      },
      "danger",
    );
    dialog.append(
      el(
        "footer",
        {},
        button("Download original", "download", restore, "plain lead"),
        button("Cancel", null, () => dialog.close()),
        commit,
      ),
    );
  }
  document.body.classList.add("recovery-page");
  document.title = "Recover saved design · Kimepop";
  document.querySelector("#top .tools").replaceChildren();
  document.querySelector("#editor").replaceChildren(
    el("h1", {}, "Saved design unavailable"),
    panel(
      "Recover this draft",
      "document",
      button("Download original", "download", restore),
      el(
        "div",
        { class: "body" },
        el("p", {}, "Kimepop could not read this file. It may come from a newer version of the editor."),
        el(
          "p",
          {},
          "The original " +
            originalSize.toLocaleString() +
            " bytes are still stored in this browser. Keep the downloaded copy private.",
        ),
        el(
          "div",
          { class: "console-actions" },
          button("Use starter design", "plus", () => replace(starter())),
          button("Choose saved design", "folder", () => upload.click(), "primary"),
        ),
      ),
    ),
  );
  return replace;
}

export function showConflict(design, save, leave) {
  if (document.querySelector("#draft-conflict")) return;
  const error = el("p", { role: "alert" });
  const separate = button(
    "Save separately",
    "save",
    async () => {
      separate.disabled = true;
      const id = crypto.randomUUID();
      try {
        const packed=await packDraft(design());
        if(!separate.isConnected) return;
        localStorage.setItem("kimepop.service." + id, packed);
      } catch {
        separate.disabled = false;
        error.textContent = "Browser storage is unavailable. Use Save design to download your changes.";
        return;
      }
      const url = new URL(location.href);
      url.searchParams.set("service", id);
      leave();
      location.replace(url);
    },
    "primary",
  );
  const latest = button("Use saved draft", null, () => {
    const dialog = modal(
      "Use the saved draft?",
      el(
        "div",
        { class: "body" },
        el(
          "p",
          {},
          "Discard the changes to 1 draft, " +
            design().name +
            ", in this tab and open the version saved in the other tab?",
        ),
      ),
    );
    dialog.classList.add("domain-form", "draft-recovery-dialog");
    dialog.append(
      el(
        "footer",
        {},
        button("Download this draft", "download", save, "plain lead"),
        button("Keep editing", null, () => dialog.close()),
        button(
          "Discard changes",
          null,
          () => {
            leave();
            location.reload();
          },
          "danger",
        ),
      ),
    );
  });
  const notice = panel(
    "Unsaved changes in this tab",
    "pen",
    el("div", { class: "console-actions" }, latest, separate),
    el(
      "div",
      { class: "body" },
      el(
        "p",
        { role: "status" },
        "Another tab changed the saved design. Save this version separately or download a copy before leaving.",
      ),
      error,
    ),
  );
  notice.id = "draft-conflict";
  document.querySelector("#heading").after(notice);
}
