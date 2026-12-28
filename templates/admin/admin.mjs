import { configureLocale, localizeRegisters, formatValue, t } from "./i18n.mjs";
let regional, registers;
import { node, button, picker, choiceGroup, describeError } from "./controls.mjs";
import { layout, formFields, settingsFor, editLayout } from "./layout.mjs";
import { attachments } from "./attachments.mjs";
import { batchEditor } from "./batch.mjs";
import { mountQuery } from "./query.mjs";

const $ = (selector) => document.querySelector(selector);
const status = $("#status"),
  dialog = $("#editor"),
  editor = $("#editor form");
const errorLine = $("#editor [role=alert]");
let manifest,
  presets,
  token,
  current,
  layouts,
  page,
  fields,
  revision = 0,
  opening,
  refresh,
  across = false,
  busy = false,
  dirty = false;
const recordID = (id) => typeof id === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(id);
const storageKey = () => "kp.admin.pending." + manifest.name + "." + current.path;
const message = (code) =>
  ({
    400: t("Check the values against this module’s required fields and limits."),
    401: t("The application token is invalid or expired. Sign out and connect again."),
    403: t("You do not have permission for this operation."),
    404: t("The requested record or operation is unavailable."),
    409: t("A conflict prevented the save. Check the register and reopen this record before trying again."),
    412: t("This record changed. Review your edits and reopen it before saving."),
    422: t("Check the values against this module’s rules."),
  })[code] || t("The service could not complete the request.");

// All administration paths use the same reduced surface, including files
// and batch edits. Authorization still belongs to the service.
function allowedRequest(m, suffix, method, payload) {
  if (!m) return false;
  if (method === "GET" && suffix.startsWith("?page=")) return true;
  const target = suffix.split("/");
  const record = target.length === 2 && recordID(target[1]);
  if (record && method === "GET") return m.find;
  if (target[2] === "files" && recordID(target[1]) && m.find && m.files) {
    if (target.length === 3)
      return method === "GET" || (method === "POST" && m.uploadFile && payload instanceof FormData);
    return target.length === 4 && recordID(target[3]) && method === "GET" && m.downloadFile;
  }
  if (suffix === "" && method === "POST" && m.create)
    return Object.keys(payload).every((name) => m.fields.some((f) => f.name === name));
  if (record && method === "PATCH" && m.find && m.update)
    return Object.keys(payload).every(
      (name) => name === "version" || m.fields.some((f) => f.name === name && f.writable),
    );
  return false;
}

async function request(suffix, method = "GET", payload, { binary = false, parentVersion } = {}) {
  const register = current;
  if (!allowedRequest(register, suffix, method, payload))
    throw Object.assign(Error(message(403)), { status: 403 });
  const headers = { Accept: "application/json", Authorization: "Bearer " + token };
  const multipart = payload instanceof FormData;
  if (binary) headers.Accept = "*/*";
  if (multipart) {
    if (!Number.isSafeInteger(parentVersion) || parentVersion < 1)
      throw Object.assign(Error(message(400)), { status: 400 });
    headers["X-Kimepop-Parent-Version"] = String(parentVersion);
  }
  if (payload && !multipart) {
    headers["Content-Type"] = "application/json";
    if (register.replay) headers["Idempotency-Key"] = crypto.randomUUID();
  }
  const res = await fetch(register.path + suffix, {
    method,
    headers,
    body: multipart ? payload : JSON.stringify(payload),
    credentials: "omit",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw Object.assign(Error(message(res.status)), { status: res.status });
  if (binary) return res.blob();
  const result = await res.json();
  // Files have their own checked receipt format. Keep extra service fields
  // out of the editor, batch comparisons, queries and component renderers.
  if (suffix.split("/")[2] === "files") return result;
  const keys = [register.key, "version", ...register.fields.map((f) => f.name)];
  const project = (row) =>
    Object.fromEntries(keys.filter((k) => Object.hasOwn(row, k)).map((k) => [k, row[k]]));
  return {
    meta: result.meta,
    data: Array.isArray(result.data) ? result.data.map(project) : project(result.data),
  };
}

function hasPending() {
  try {
    return !!sessionStorage.getItem(storageKey());
  } catch {
    return true;
  }
}
function permissions() {
  const pending = hasPending();
  $("#create").hidden = !current.create;
  $("#create").disabled = !current.create || pending;
  $("#design").hidden = $("#design").disabled = !current.design;
  $("#pending").hidden = !pending;
  // Uncertain writes block all write paths now, including a preselected batch.
  // Resolving the marker reloads fresh versions and rebuilds the selection.
  if (pending) {
    $("#selection").hidden = true;
    $("#edit-selected").disabled = true;
    for (const cell of $("#results").querySelectorAll(".select-cell")) cell.hidden = true;
  }
}

const selected = new Map();
const versions = new Map();
const batchFields = () => fields.filter((f) => f.writable && !f.when);
const canBatch = () => !across && current?.batch && current.update && batchFields().length && !hasPending();
function activity(working, changed) {
  busy = working;
  dirty = changed;
}
function syncSelection(cleared = false) {
  const checks = [...document.querySelectorAll("#results [data-select]")];
  $("#select-page").checked = checks.length > 0 && checks.length === selected.size;
  $("#select-page").indeterminate = selected.size > 0 && selected.size < checks.length;
  $("#edit-selected").disabled = !selected.size || !canBatch();
  $("#selected").textContent = cleared
    ? t("Selection cleared because the results changed.")
    : t("{count} selected", { count: selected.size });
}
$("#select-page").onchange = (event) => {
  selected.clear();
  for (const check of document.querySelectorAll("#results [data-select]")) {
    check.checked = event.target.checked;
    if (check.checked) selected.set(check.dataset.select, versions.get(check.dataset.select));
  }
  syncSelection();
};
function rejected(error) {
  return [400, 401, 403, 404, 409, 412, 422].includes(error.status);
}
async function trackedWrite(send) {
  if (hasPending()) throw Error(t("Verify the previous save before writing again."));
  try {
    sessionStorage.setItem(storageKey(), "pending");
  } catch {
    throw Error(t("Tab storage is unavailable. Nothing was sent."));
  }
  try {
    const result = await send();
    sessionStorage.removeItem(storageKey());
    return result;
  } catch (e) {
    if (rejected(e)) sessionStorage.removeItem(storageKey());
    else permissions();
    throw e;
  }
}
$("#edit-selected").onclick = () => {
  if (!canBatch() || !selected.size) return;
  revision++;
  batchEditor($("#batch"), {
    key: current.key,
    fields: batchFields(),
    selection: new Map(selected),
    request,
    pending: hasPending,
    activity,
    update: (id, patch) =>
      trackedWrite(async () => {
        const { data } = await request("/" + id, "PATCH", patch);
        if (data?.[current.key] !== id || data.version !== patch.version + 1) throw Error();
      }),
    finish: (list) => {
      activity(false, false);
      if (!list) return;
      const results = $("#batch-results");
      const heading = node("div", null, "bar");
      heading.append(
        node("h2", t("Last batch")),
        button(t("Dismiss"), () => {
          results.hidden = true;
          results.replaceChildren();
          $("#title").focus();
        }),
      );
      results.replaceChildren(heading, list);
      results.hidden = false;
      load(page);
      $("#title").focus();
    },
  });
};

function render(rows) {
  // Local filtering and sorting replace the row that started a detail read,
  // even when they do not issue a new request to the service.
  if (opening === revision) {
    revision++;
    status.textContent = "";
  }
  const results = $("#results");
  results.replaceChildren();
  const ids = new Set(rows.map((r) => r[current.key]));
  const cleared = [...selected.keys()].some((id) => !ids.has(id));
  if (cleared) selected.clear();
  const batch = canBatch() && rows.length > 0 && rows.every((r) => versions.has(r[current.key]));
  $("#selection").hidden = !batch;
  if (!rows.length) {
    if (cleared) status.textContent = t("Selection cleared because the results changed.");
    results.append(
      node("p", across ? t("No matching records across all pages.") : t("No matching records on this page.")),
    );
    return;
  }
  const table = node("table"),
    labels = table.createTHead().insertRow(),
    body = table.createTBody();
  const columns = fields.filter((f) => f.column);
  if (batch) {
    const th = node("th", t("Select"));
    th.scope = "col";
    th.className = "select-cell";
    labels.append(th);
  }
  for (const f of [...columns, { label: t("Record") }]) {
    const th = node("th", f.label);
    if (["number", "integer", "decimal", "percentage"].includes(f.type)) th.className = "numeric";
    th.scope = "col";
    labels.append(th);
  }
  for (const row of rows) {
    const tr = body.insertRow();
    const id = row[current.key];
    if (batch) {
      const cell = tr.insertCell();
      cell.className = "select-cell";
      const mark = node("input");
      mark.type = "checkbox";
      mark.dataset.select = id;
      mark.setAttribute("aria-label", t("Select {id}", { id }));
      mark.checked = selected.has(id);
      mark.onchange = () => {
        if (mark.checked) selected.set(id, versions.get(id));
        else selected.delete(id);
        syncSelection();
      };
      cell.append(mark);
    }
    for (const f of columns) {
      const value = row[f.name],
        td = tr.insertCell();
      td.dataset.label = f.label;
      td.textContent = formatValue(f, value, f.currency);
      if (["integer", "number", "decimal", "percentage"].includes(f.type)) td.className = "numeric";
    }
    const cell = tr.insertCell();
    if (current.find) {
      const open = button(t("Open {id}", { id }), () => inspect(id, open));
      open.dataset.record = id;
      cell.append(open);
      if (current.files) {
        const trigger = button(t("Files {id}", { id }), () => {
          if (!trigger.isConnected || !current?.files || !current.find) return;
          revision++;
          attachments($("#attachments"), {
            id,
            key: current.key,
            canUpload: current.uploadFile,
            canDownload: current.downloadFile,
            request,
            trackedWrite,
            pending: hasPending,
            activity,
            finish: (changed) => (changed ? load(page, t("Files updated."), id, true) : trigger.focus()),
          });
        });
        trigger.dataset.files = id;
        cell.append(trigger);
      }
    } else cell.textContent = id;
  }
  results.append(table);
  syncSelection(cleared);
}

// Do not display a partial aggregate. Paging is still a series of authorized
// reads, so it cannot guarantee a point-in-time database snapshot.
async function readPages(ticket) {
  const key = current.key;
  const data = [],
    seen = new Set();
  let total, pages;
  for (let n = 1; n <= 20; n++) {
    const result = await request("?page=" + n + "&limit=25");
    if (ticket !== revision) return;
    const meta = result.meta;
    if (n === 1) {
      total = meta?.total;
      if (!Number.isSafeInteger(total) || total < 0) throw Error();
      if (total > 500) throw new RangeError();
      pages = Math.max(1, Math.ceil(total / 25));
    }
    if (
      meta?.page !== n ||
      meta.total !== total ||
      (meta.pages !== pages && !(total === 0 && meta.pages === 0)) ||
      meta.hasNext !== n < pages ||
      !Array.isArray(result.data) ||
      result.data.length !== Math.min(25, total - data.length)
    )
      throw Error();
    for (const row of result.data) {
      if (!recordID(row[key]) || seen.has(row[key])) throw Error();
      seen.add(row[key]);
      data.push(row);
    }
    if (n === pages) return { data, meta };
  }
  throw Error();
}
function changeScope(next) {
  if (!current?.query || next === across) return;
  across = next;
  load(page);
}
let scopeChoice;

async function load(next = 1, notice = "", returnID, returnToFiles = false) {
  const ticket = ++revision;
  $("#scope").hidden = !current.query;
  scopeChoice.setValue(across);
  $("#scope-note").textContent = across
    ? t("Up to 500 records. Pages load in sequence. Switch to This page for batch edits.")
    : t("All pages loads up to 500 records you can view.");
  $("#results").setAttribute("aria-label", across ? t("All pages") : t("Current page"));
  $("#selection").hidden = true;
  $("#query").hidden = !current.query;
  $("#create").hidden = !current.create;
  $("#design").hidden = !current.design;
  const hadSelection = selected.size > 0;
  selected.clear();
  versions.clear();
  const samePage = next === page && refresh;
  if (!samePage) refresh = null;
  page = next;
  fields = layout(current, layouts[current.name]);
  $("#title").textContent =
    current.title === current.name ? current.name.replace(/^./, (c) => c.toUpperCase()) : current.title;
  status.textContent = t("Loading {name}…", { name: current.title });
  $("#results").replaceChildren();
  $("#page").textContent = "";
  if (!samePage) $("#query").replaceChildren();
  $("#query").inert = true;
  $("#prev").disabled = $("#next").disabled = $("#design").disabled = $("#create").disabled = true;
  try {
    const response = across ? await readPages(ticket) : await request("?page=" + page + "&limit=25");
    if (ticket !== revision) return;
    const { data, meta } = response;
    if (
      !across &&
      (!Array.isArray(data) ||
        data.length > 25 ||
        !meta ||
        meta.page !== page ||
        new Set(data.map((r) => r[current.key])).size !== data.length)
    )
      throw Error();
    const rows = data.map((r) => {
      const id = r[current.key];
      if (!recordID(id)) throw Error();
      if (Number.isSafeInteger(r.version) && r.version > 0) versions.set(id, r.version);
      const row = { [current.key]: id };
      for (const f of fields) {
        const v = r[f.name] ?? null;
        if (v !== null && !["string", "boolean", "number"].includes(typeof v)) throw Error();
        row[f.name] = v;
      }
      return row;
    });
    if (samePage) refresh(rows, across);
    else {
      render(rows);
      if (current.query)
        refresh = mountQuery($("#query"), {
          across,
          fields: fields.map((f) => (f.currency ? { ...f, label: f.label + " (" + f.currency + ")" } : f)),
          rows,
          apply: render,
        });
    }
    $("#query").inert = false;
    $("#prev").disabled = across || !meta.hasPrev;
    $("#next").disabled = across || !meta.hasNext;
    $("#page").textContent = across
      ? t("All pages · {count} before filters", { count: meta.total })
      : t(
          meta.total === 1
            ? "Page {page} of {pages} · {count} record before page filters"
            : "Page {page} of {pages} · {count} records before page filters",
          { page, pages: Math.max(1, meta.pages), count: formatValue({ type: "integer" }, meta.total) },
        );
    permissions();
    status.textContent =
      notice ||
      (rows.length ? t("Connected to {name}.", { name: manifest.name }) : t("No records are available."));
    if (hadSelection) status.textContent += " " + t("Selection cleared because the results changed.");
    if (returnID) {
      const attr = returnToFiles ? "data-files" : "data-record";
      const target = $("#results").querySelector(`[${attr}="${returnID}"]`);
      if (!target) status.textContent += " " + t("The record is outside the current results.");
      (target || $("#title")).focus();
    }
  } catch (error) {
    if (ticket !== revision) return;
    if (samePage) {
      $("#query").hidden = true;
    } else {
      refresh = null;
      $("#query").replaceChildren();
    }
    $("#results").replaceChildren();
    status.textContent =
      (notice ? notice + " " : "") +
      (error.status
        ? error.message
        : !across
          ? t("Could not read this page. Reload to try again.")
          : error instanceof RangeError
            ? t("More than 500 records. Choose This page to continue.")
            : t("Results are incomplete. Reload or choose This page."));
    if (hadSelection) status.textContent += " " + t("Selection cleared because the results changed.");
    status.focus();
  }
}

async function inspect(id, trigger) {
  if (!current?.find || !trigger.isConnected) return;
  const ticket = ++revision;
  opening = ticket;
  status.textContent = t("Opening the record…");
  try {
    const { data } = await request("/" + id);
    if (ticket !== revision) return;
    if (!data || data[current.key] !== id || !Number.isSafeInteger(data.version) || data.version < 1)
      throw Error();
    status.textContent = "";
    openEditor(data, trigger);
  } catch (error) {
    if (ticket === revision)
      status.textContent = error.status
        ? error.message
        : t("Could not verify this record. Reload the register.");
  } finally {
    if (opening === ticket) opening = undefined;
  }
}

function openEditor(record, trigger) {
  if (!current || (record ? !current.find : !current.create)) return;
  const id = record?.[current.key];
  const readonly = hasPending() || Boolean(id && !current.update);
  const save = $("#save"),
    reset = $("#reset"),
    close = $("#close");
  let form,
    uncertain = false,
    locked = readonly;
  $("#heading").textContent = id
    ? current.title + " · " + id + " · " + t("Version {version}", { version: record.version })
    : t("Add record to {name}", { name: current.title });
  save.hidden = reset.hidden = readonly;
  errorLine.hidden = true;
  const inputs = $("#editor .fields"),
    progress = $("#step"),
    review = $("#review"),
    back = $("#back"),
    advance = $("#advance");
  const guided = !readonly && fields.at(-1).step > 1;
  let step,
    validation,
    savedFeedback = "";
  editor.noValidate = true;
  errorLine.id = "editor-alert";
  function show(next, focus = true) {
    step = next;
    const steps = form.steps();
    const reviewing = guided && next === 0;
    progress.hidden = !guided;
    progress.textContent = reviewing
      ? t("Review answers")
      : t("Step {number} of {total}", { number: steps.indexOf(step) + 1, total: steps.length });
    form.show(step);
    back.hidden = !guided || next === steps[0];
    advance.hidden = !guided || reviewing;
    save.hidden = readonly || (guided && !reviewing);
    review.hidden = !reviewing;
    inputs.hidden = reviewing;
    review.replaceChildren(...(reviewing ? [form.review()] : []));
    if (focus) progress.focus();
  }
  function report(text) {
    errorLine.hidden = false;
    errorLine.textContent = text;
  }
  function invalid(error) {
    if (error.control) {
      if (guided) show(error.step, false);
      report(error.message);
      validation = describeError(error.control, errorLine);
    } else report(error.message);
  }
  function clearValidation() {
    if (!validation) return;
    validation();
    validation = undefined;
    errorLine.hidden = !savedFeedback;
    errorLine.textContent = savedFeedback;
  }
  advance.onclick = () => {
    if (busy) return;
    clearValidation();
    try {
      form.values(step);
      show(form.steps().find((n) => n > step) ?? 0);
    } catch (e) {
      invalid(e);
    }
  };
  back.onclick = () => {
    if (busy) return;
    clearValidation();
    show(
      form
        .steps()
        .filter((n) => step === 0 || n < step)
        .at(-1),
    );
  };
  function changed() {
    if (!busy) clearValidation();
    if (guided && step && form) {
      const steps = form.steps();
      progress.textContent = t("Step {number} of {total}", {
        number: steps.indexOf(step) + 1,
        total: steps.length,
      });
    }
    back.disabled = advance.disabled = busy;
    dirty = form?.dirty() ?? false;
    save.disabled = locked || !dirty || busy;
    reset.disabled = !dirty || busy;
    $("#changes").textContent = readonly
      ? t("Read only")
      : uncertain
        ? t("Awaiting verification")
        : dirty
          ? t("Unsaved changes")
          : t("No changes");
  }
  function build() {
    form = null;
    form = formFields(inputs, fields, record, changed, readonly);
    show(guided ? form.steps()[0] : null, false);
    changed();
  }
  build();
  reset.onclick = () => {
    build();
    if (!locked) {
      errorLine.hidden = true;
      savedFeedback = "";
    }
  };
  close.onclick = () => {
    if (busy || (dirty && !confirm(t("Discard your unsaved changes?")))) return;
    dialog.close();
    trigger.focus();
  };
  dialog.oncancel = (e) => {
    e.preventDefault();
    close.click();
  };
  dialog.onclose = () => {
    dirty = false;
    inputs.replaceChildren();
    review.replaceChildren();
    back.onclick = advance.onclick = null;
    editor.onsubmit = reset.onclick = close.onclick = dialog.oncancel = null;
    $("#heading").textContent = "";
  };
  editor.onsubmit = async (event) => {
    event.preventDefault();
    if (guided && step !== 0) return advance.click();
    if (locked || busy || !dirty) return;
    clearValidation();
    let payload;
    try {
      payload = form.values();
      if (!Object.keys(payload).length)
        return report(t("Only hidden values changed. Show the field to include it."));
      if (hasPending()) return report(t("Verify the previous save before writing again."));
      // Store no token, payload or record identifier. A reload must never silently retry.
      try {
        sessionStorage.setItem(storageKey(), "pending");
      } catch {
        return report(t("Tab storage is unavailable. Nothing was sent."));
      }
    } catch (error) {
      return invalid(error);
    }
    busy = close.disabled = inputs.inert = true;
    changed();
    $("#changes").textContent = t("Saving…");
    try {
      if (id) payload.version = record.version;
      const { data } = await request(id ? "/" + id : "", id ? "PATCH" : "POST", payload);
      if (
        !recordID(data?.[current.key]) ||
        !Number.isSafeInteger(data.version) ||
        data.version < 1 ||
        (id && (data[current.key] !== id || data.version !== record.version + 1))
      )
        throw Error();
      sessionStorage.removeItem(storageKey());
      dirty = false;
      dialog.close();
      load(page, t("Saved {id}.", { id: data[current.key] }), data[current.key]);
    } catch (error) {
      if (rejected(error)) {
        sessionStorage.removeItem(storageKey());
        locked = [409, 412].includes(error.status);
        report(error.message);
      } else {
        uncertain = true;
        locked = true;
        report(t("Save outcome unknown. Check with the service owner before submitting another change."));
      }
      savedFeedback = errorLine.textContent;
      permissions();
      errorLine.focus();
    } finally {
      busy = close.disabled = inputs.inert = false;
      if (dialog.open) changed();
    }
  };
  dialog.showModal();
}
function choose(m) {
  $("#batch-results").hidden = true;
  $("#batch-results").replaceChildren();
  current = m;
  across = false;
  refresh = null;
  $("#pending").hidden = true;
  load();
}
$("#access").onsubmit = (e) => {
  e.preventDefault();
  const field = $("#access input");
  token = field.value.trim();
  if (!token) return;
  field.value = "";
  $("#language").hidden = $("#access").hidden = true;
  $("#workspace").hidden = $("nav").hidden = $("#leave").hidden = false;
  layouts = structuredClone(presets);
  $("nav").hidden = registers.length < 2;
  if (registers.length > 1)
    $("nav").append(
      picker(
        t("Register"),
        registers.map((m) => ({ label: m.title, value: m.name })),
        registers[0].name,
        (name) => choose(registers.find((m) => m.name === name)),
      ),
    );
  choose(registers[0]);
  $("#title").focus();
};
$("#leave").onclick = () => {
  revision++;
  token = current = fields = layouts = refresh = null;
  selected.clear();
  versions.clear();
  $("#batch-results").hidden = true;
  $("#batch-results").replaceChildren();
  for (const selector of ["#results", "#query", "nav", "#title", "#page"]) $(selector).replaceChildren();
  $("#workspace").hidden = $("nav").hidden = $("#leave").hidden = true;
  $("#language").hidden = $("#access").hidden = false;
  $("#access input").focus();
  status.textContent = t("Signed out.");
};
$("#create").onclick = () => {
  if (!current?.create || $("#create").disabled) return;
  if (hasPending()) return permissions();
  revision++;
  openEditor(null, $("#create"));
};
$("#design").onclick = () => {
  if (!current?.design || $("#design").disabled) return;
  revision++;
  editLayout($("#designer"), current, fields, layouts, (result) => {
    layouts[current.name] = settingsFor(result);
    refresh = null;
    load(page, t("Layout applied in this session. The page query was cleared."));
  });
};
$("#prev").onclick = () => load(page - 1);
$("#next").onclick = () => load(page + 1);
$("#reload").onclick = () => load(page);
$("#resolved").onclick = () => {
  if (confirm(t("Have you verified the previous save with the service owner? This enables new writes."))) {
    try {
      sessionStorage.removeItem(storageKey());
    } catch {
      status.textContent = t("Tab storage unavailable.");
      return;
    }
    load(page);
  }
};
$(".skip").onclick = () => $("main").focus();
addEventListener("beforeunload", (event) => {
  if (busy || dirty || $("#designer").open) {
    event.preventDefault();
    event.returnValue = true;
  }
});
try {
  const read = async (path) => {
    const res = await fetch(path, { cache: "no-store", credentials: "omit", redirect: "error" });
    if (!res.ok) throw Error();
    return res.json();
  };
  manifest = await read("./admin.json");
  presets = await read("./layout.json");
  if (
    !presets ||
    typeof presets !== "object" ||
    Array.isArray(presets) ||
    Object.keys(presets).some((name) => !manifest.modules.some((m) => m.name === name))
  )
    throw Error();
  for (const m of manifest.modules) layout(m, presets[m.name]);
  regional = await read("./regional.json");
  const catalogue = await read("./messages.json");
  for (const [name, currency] of Object.entries(regional.currencies)) {
    if (
      typeof currency !== "string" ||
      !/^[A-Z]{3}$/.test(currency) ||
      !manifest.modules.some((m) =>
        m.fields.some(
          (f) => m.name + "." + f.name === name && ["decimal", "integer", "number"].includes(f.type),
        ),
      )
    )
      throw Error();
  }
  for (const m of manifest.modules)
    for (const f of m.fields) f.currency = regional.currencies[m.name + "." + f.name];
  const labels = [
    ...document.querySelectorAll("button,#pending span,#access span,#selection label span"),
  ].map((el) => [el, el.textContent.trim().replace(/\s+/g, " ")]);
  function select(language) {
    configureLocale(language, regional, catalogue);
    registers = localizeRegisters(manifest.modules, regional[language]);
    for (const [el, key] of labels) el.textContent = t(key);
    $("nav").setAttribute("aria-label", t("Administration"));
    scopeChoice = choiceGroup(
      t("Query scope"),
      [
        { label: t("This page"), value: false },
        { label: t("All pages"), value: true },
      ],
      across,
      changeScope,
    );
    $("#scope").replaceChildren(scopeChoice, $("#scope-note"));
    $("#results").setAttribute("aria-label", t("Current page"));
    document.title = $("header strong").textContent = t("{name} administration", { name: manifest.name });
    status.textContent = t(
      "Use an application token for {name}. It stays in this tab until you sign out or reload.",
      { name: manifest.name },
    );
    const selector = picker(
      t("Language"),
      [
        { label: "English", value: "en" },
        { label: "Kiswahili", value: "sw" },
      ],
      language,
      (value) => {
        select(value);
        $("#language button").focus();
      },
    );
    $("#language").replaceChildren(selector);
  }
  for (const language of ["en", "sw"]) {
    configureLocale(language, regional, catalogue);
    localizeRegisters(manifest.modules, regional[language]);
  }
  select(regional.defaultLanguage);
  $("#access").hidden = false;
} catch {
  status.textContent = t(
    "Cannot open this administration bundle. Check the service configuration and layout.",
  );
}
