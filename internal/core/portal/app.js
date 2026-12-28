import { choiceGroup } from "./choices.mjs";
const get = (selector) => document.querySelector(selector);
const statusLine = get("#status"),
  dialog = get("dialog"),
  editor = get("#editor"),
  alertLine = get("dialog p"),
  save = get("#save");
const rows = get("#rows"),
  section = get("section"),
  search = get("#search input");
get(".skip").onclick = (event) => {
  event.preventDefault();
  get("#content").focus();
};
let token = "",
  ticket = 0,
  current,
  page = 1,
  query = "",
  stage = "",
  busy = false,
  dirty = false;
function element(type, text) {
  const node = document.createElement(type);
  if (text != null) node.textContent = String(text);
  return node;
}
const registerButtons = get("nav [role=group]");
const registers = choiceGroup(registerButtons);
const queues = choiceGroup(get("#queues [role=group]"));
let receiptKey;
const checkButton = element("button", "Check status");
checkButton.type = "button";
function presentCheck(target) {
  target.textContent =
    "Write outcome unknown. Check status before sending again. Checking will close an attempt that has not committed.";
  const code=element("code",sessionStorage.getItem(receiptKey));
  code.id="receipt-code";
  const details=element("span","Receipt code · ");
  details.id="pending-receipt";
  details.append(code);
  get("#pending-receipt")?.remove();
  target.after(details,checkButton);
  section.inert = true;
  get("nav").inert = true;
}
function clearCheck() {
  checkButton.remove();
  get("#pending-receipt")?.remove();
  section.inert = false;
  get("nav").inert = false;
}
async function writeRecord(path, method, data, tag, delegation) {
  let attempt;
  try {
    if (sessionStorage.getItem(receiptKey)) throw Error();
    attempt = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("");
    sessionStorage.setItem(receiptKey, attempt);
  } catch {
    throw Object.assign(
      new Error("Cannot track this write. Check tab storage and any unfinished write first."),
      { status: 400 },
    );
  }
  try {
    const response = await request(path, method, data, tag, attempt, delegation);
    sessionStorage.removeItem(receiptKey);
    return response;
  } catch (e) {
    if (e.status && e.status < 500) sessionStorage.removeItem(receiptKey);
    throw e;
  }
}
checkButton.onclick = async () => {
  if (busy) return;
  const target = dialog.open ? alertLine : statusLine;
  busy = checkButton.disabled = get("#leave").disabled = true;
  target.textContent = "Checking the last write…";
  try {
    const attempt = sessionStorage.getItem(receiptKey);
    if (!attempt) throw Error();
    const { data } = await request("/portal/check", "POST", undefined, undefined, attempt);
    if (!["committed", "closed"].includes(data)) throw Error();
    sessionStorage.removeItem(receiptKey);
    clearCheck();
    if (data === "closed" && dialog.open) {
      restoreDraft?.();
      target.textContent = "No write committed. Review your entries before trying again.";
      target.focus();
    } else {
      dirty = false;
      if (dialog.open) dialog.close();
      await load(data === "committed" ? "Write confirmed." : "No write committed. The attempt is closed.");
      get("section h1").focus();
    }
  } catch {
    target.textContent =
      "Status unavailable. Check again when the service is reachable. No write was repeated.";
  } finally {
    busy = checkButton.disabled = get("#leave").disabled = false;
  }
};
let restoreDraft;
async function request(path, method = "GET", data, tag, attempt, delegation) {
  const headers = { Accept: "application/json" };
  if (token) headers.Authorization = "Bearer " + token;
  if (delegation) headers["X-Kimepop-Delegation"] = delegation;
  if (attempt) headers["X-Kimepop-Attempt"] = attempt;
  if (tag) headers["If-Match"] = tag;
  if (data) headers["Content-Type"] = "application/json";
  const res = await fetch(path, {
    method,
    headers,
    body: JSON.stringify(data),
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
  });
  const body = await res.json();
  if (!res.ok) {
    const message = {
      401: "Sign in with a valid application token.",
      403: "You do not have access to this operation.",
      412: "This record changed. Close and reopen it before saving again.",
    }[res.status];
    throw Object.assign(
      new Error(message || body.error?.message || "The application rejected this request."),
      { status: res.status },
    );
  }
  return { ...body, tag: res.headers.get("ETag") };
}
function report(target, error) {
  target.textContent = error.status
    ? error.message
    : "Could not reach the application. Check your connection and retry.";
}
function reset() {
  clearCheck();
  restoreDraft = null;
  get("header strong").textContent = document.title = "Registers";
  get("#summary").hidden=true;
  get("#summary").replaceChildren();
  get("#settings").close();
  get("#receipt").close();
  get("#settings [role=status]").replaceChildren();
  get("section h1").textContent = "";
  search.value = query = stage = "";
  get("#queues [role=group]").replaceChildren();
  queues.rebuild();
  get(".fields").replaceChildren();
  get("#actions").replaceChildren();
  get("#material").replaceChildren();
  editor.onsubmit = null;
  editor.oninput = null;
  get("#heading").textContent = "";
  alertLine.textContent = "";
  ticket++;
  token = "";
  current = null;
  rows.replaceChildren();
  section.hidden = true;
  registerButtons.replaceChildren();
  registers.rebuild();
  get("#access").hidden = false;
  get("#leave").hidden = true;
  statusLine.textContent = "";
  get("#access input").focus();
}
get("#leave").onclick = reset;
get("#access").onsubmit = (e) => {
  e.preventDefault();
  token = get("#access input").value.trim();
  get("#access").reset();
  start();
};
async function start() {
  const id = ++ticket;
  get("#access button").disabled = true;
  statusLine.textContent = "Checking access…";
  try {
    const { data, development, scope } = await request("/portal/registers");
    if (id !== ticket) return;
    get("#access").hidden = true;
    get("#leave").hidden = development;
    for (const register of data) {
      const b = element("button", register.title);
      b.onclick = () => {
        get("nav [aria-current]")?.removeAttribute("aria-current");
        b.setAttribute("aria-current", "page");
        registers.sync();
        current = register;
        get("header strong").textContent=register.application || "Registers";
        get("#find-receipt").hidden=!register.receipts;
        get("#administration").hidden=!register.administration;
        page = 1;
        search.value = query = stage = "";
        get("#history").hidden = !register.deadlines;
        prepareQueues();
        section.hidden = false;
        document.title = get("section h1").textContent = current.title;
        get("#create").hidden = !current.create;
        load();
      };
      registerButtons.append(b);
    }
    registers.rebuild();
    receiptKey = "kp:attempt:" + scope;
    get("nav button").click();
    if (sessionStorage.getItem(receiptKey)) {
      ticket++;
      rows.removeAttribute("aria-busy");
      presentCheck(statusLine);
    }
  } catch (e) {
    if (id === ticket) {
      reset();
      report(statusLine, e);
    }
  } finally {
    get("#access button").disabled = false;
  }
}
const finder=get("#receipt"), finderInput=get("#receipt input"), found=get("#receipt [role=status]");
let lookup=0;
get("#find-receipt").onclick=()=>{
  finder.showModal();
  finderInput.focus();
};
get("#close-receipt").onclick=()=>finder.close();
finder.onclose=()=>{
  lookup++;
  finderInput.value=found.textContent="";
};
finderInput.oninput=()=>{lookup++;found.textContent=""};
get("#receipt form").onsubmit=async e=>{
  e.preventDefault();
  const code=finderInput.value.trim(),id=++lookup;
  if(!/^[a-f0-9]{32}$/.test(code)){
    found.textContent="Enter the 32 characters from the original receipt.";
    finderInput.focus();
    return;
  }
  found.textContent="Checking receipt…";
  try{
    const {data}=await request("/portal/receipt","GET",undefined,undefined,code);
    if(id!==lookup || !finder.open)return;
    found.textContent=data==="committed"?"Write confirmed.":data==="closed"?"The attempt closed without a write.":"No confirmed receipt yet. Check the original tab before retrying.";
  }catch(error){if(lookup===id && finder.open) report(found,error)}
};
const settings = get("#settings");
get("#close-settings").onclick=()=>settings.close();
let inspectVersion=0;
settings.onclose=()=>{inspectVersion++;settings.querySelector("[role=status]").replaceChildren()};
get("#administration").onclick=async()=>{
  const captured=current, revision=++inspectVersion, target=settings.querySelector("[role=status]");
  settings.showModal();
  target.textContent="Checking register access…";
  try {
    const {data}=await request("/portal/administration/"+encodeURIComponent(captured.module));
    if(current!==captured||revision!==inspectVersion||!settings.open)return;
    target.replaceChildren(element("h3",data.title+" · v"+data.version),element("p","Published columns · "+data.columns.join(", ")),
      element("p",data.commands+" configured actions · Dashboard "+(data.dashboard?"on":"off")+" · Timeline "+(data.timeline?"on":"off")),
      element("p","Settings are published from the service design. This view grants no decision permissions."));
  } catch(error){if(settings.open && revision===inspectVersion)report(target,error)}
};
const checks = get("#deadlines");
let checkRevision = 0;
get("#history").onclick = () => {
  checks.showModal();
  refreshChecks();
};
get("#refreshChecks").onclick = refreshChecks;
get("#closeChecks").onclick = () => checks.close();
checks.onclose = () => {
  checkRevision++;
  checks.querySelector("ol").replaceChildren();
  checks.querySelector("p").textContent = "";
};
async function refreshChecks() {
  const sequence = ++checkRevision, owner = current;
  const notice = checks.querySelector("p"), list = checks.querySelector("ol");
  notice.textContent = "Loading deadline history…";
  get("#refreshChecks").disabled = true;
  list.replaceChildren();
  const names = {
    scheduled: "Activated", leased: "Worker started", missed: "Missed window",
    failure: "Check failed", timeout: "Lease expired", complete: "Completed",
    cancel: "Cancelled", retry: "Retry scheduled", progress: "In progress",
    waiting: "Waiting", running: "Running", done: "Completed", failed: "Attempts exhausted",
    cancelled: "Cancelled",
  };
  try {
    const {data} = await request(owner.deadlines);
    if (owner !== current || sequence !== checkRevision || !checks.open) return;
    if (data.state === "inactive") {
      notice.textContent = "This schedule version has not been activated.";
      return;
    }
    notice.textContent = [owner.title, "Schedule v" + data.version, names[data.state],
      data.next && "Next check " + new Date(data.next).toLocaleString(),
      data.until && "Lease ends " + new Date(data.until).toLocaleString()].filter(Boolean).join(" · ");
    for (const step of data.history.slice().reverse()) {
      const row = element("li");
      row.append(element("strong", names[step.action] || "Activity"),
        element("span",new Date(step.at).toLocaleString() + (step.attempt ? " · Attempt " + step.attempt : "")));
      list.append(row);
    }
  } catch (err) {
    if (owner === current && sequence === checkRevision) report(notice, err);
  } finally {
    if (sequence === checkRevision) get("#refreshChecks").disabled = false;
  }
}
function prepareQueues() {
  const holder = get("#queues");
  const group = get("#queues [role=group]");
  const stages = new Map();
  for (const action of current.commands) {
    for (const from of action.from) {
      if (!stages.has(from)) stages.set(from, []);
      stages.get(from).push(action.name);
    }
  }
  group.replaceChildren();
  holder.hidden = stages.size === 0;
  if (holder.hidden) return queues.rebuild();
  for (const [value, actions] of [["", []], ...stages]) {
    const button = element("button", value ? actions.join(", ") + " · " + value : "All records");
    button.setAttribute("aria-pressed", String(!value));
    button.onclick = () => {
      if (stage === value) return;
      stage = value;
      page = 1;
      query = search.value.trim();
      for (const choice of group.children) choice.setAttribute("aria-pressed", String(choice === button));
      queues.sync();
      load();
    };
    group.append(button);
  }
  queues.rebuild();
}
get("#search").onsubmit = (e) => {
  e.preventDefault();
  query = search.value.trim();
  page = 1;
  load();
};
get("#previous").onclick = () => {
  page--;
  load();
};
get("#next").onclick = () => {
  page++;
  load();
};
get("#create").onclick = () => edit();
function validRecordID(key) {
  return typeof key === "string" && key !== "" && key === key.trim() &&
    !/[\\/%\u0000-\u001f]/.test(key) && key !== "." && key !== "..";
}
async function load(message = "", focusID) {
  const id = ++ticket;
  statusLine.textContent = message || "Loading records…";
  rows.replaceChildren();
  const summary=get("#summary");
  summary.hidden=true;
  summary.replaceChildren();
  rows.setAttribute("aria-busy", "true");
  get("section footer").hidden = true;
  try {
    const params = new URLSearchParams({ page, limit: 25 });
    if (query) params.set("q", query);
    if (stage) params.set("status", stage);
    const { data, meta } = await request(current.path + "?" + params);
    if (id !== ticket) return;
    // Missing keys must never fall through to the create form. Duplicate
    // keys would also make return focus and the update target ambiguous.
    const keys = Array.isArray(data) && data.map((record) => record?.[current.id]);
    if (!keys || !keys.every(validRecordID) || new Set(keys).size !== keys.length) {
      throw Object.assign(new Error("Cannot identify every record on this page. Reload the list to continue."), { status: 422 });
    }
    const total = meta?.total;
    if(current.dashboard){
      if(Number.isSafeInteger(total))summary.append(element("strong",total+" matching record"+(total===1?"":"s")));
      summary.append(element("span",data.length+" shown · Page "+page),element("span",stage||"All statuses"),
        element("span",query?"Search applied":"All search terms"));
      summary.hidden=false;
    }
    statusLine.textContent =
      message ||
      (stage && Number.isSafeInteger(total)
        ? total + (total === 1 ? " record · " : " records · ") + stage
        : "");
    const top = element("div");
    top.className = "labels";
    for (const f of current.fields) top.append(element("strong", f.name));
    if (current.workflow) top.append(element("strong", "Status"));
    rows.append(top);
    let returnTo;
    for (const record of data) {
      const row = element("div"),
        key = record[current.id];
      current.fields.forEach((field, i) => {
        const cell = element("div");
        cell.append(element("small", field.name));
        const value = record[field.name] ?? (i ? "—" : key);
        const node = element(i ? "span" : "button", value === "" ? "—" : value);
        if (i === 0) {
          node.onclick = () => edit(key);
          if (key === focusID) returnTo = node;
        }
        cell.append(node);
        row.append(cell);
      });
      if (current.workflow) {
        const cell = element("div");
        cell.append(element("small", "Status"), element("span", record.status || "—"));
        row.append(cell);
      }
      rows.append(row);
    }
    if (!data.length)
      rows.append(
        element(
          "p",
          query
            ? "No matches. Clear the search and try again."
            : stage
              ? "No records in this queue."
              : "No records yet.",
        ),
      );
    get("#previous").disabled = page === 1;
    get("#next").disabled = !meta?.hasNext;
    get("section footer span").textContent = "Page " + page + " · " + data.length + " shown";
    get("section footer").hidden = false;
    if (focusID) {
      if (returnTo) returnTo.focus();
      else {
        statusLine.textContent +=
          stage && !data.length && !query && page === 1
            ? " The record left this queue."
            : " The saved record is outside this page.";
        get("section h1").focus();
      }
    }
  } catch (e) {
    if (id !== ticket) return;
    report(statusLine, e);
    if (message) statusLine.textContent = message + " " + statusLine.textContent;
    const retry = element("button", "Retry");
    retry.onclick = () => load(message, focusID);
    rows.append(retry);
  } finally {
    if (id === ticket) rows.removeAttribute("aria-busy");
  }
}
function fieldControl(field, value, creating) {
  const control = element(field.type === "text" ? "textarea" : field.type === "enum" ? "select" : "input");
  control.name = field.name;
  if (field.type === "enum") {
    control.append(new Option("Select", ""));
    for (const choice of field.values) control.append(new Option(choice, choice));
  }
  if (["integer", "number"].includes(field.type)) {
    control.type = "number";
    control.step = field.type === "integer" ? "1" : "any";
    if (field.min != null) control.min = field.min;
    if (field.max != null) control.max = field.max;
  }
  if (field.type === "email") control.type = "email";
  if (field.type === "dateOnly") control.type = "date";
  if (field.length) control.maxLength = field.length;
  if (field.type === "boolean") {
    control.type = "checkbox";
    control.checked = value === true;
  } else {
    control.required = field.required && creating;
    control.value = value ?? "";
  }
  control.disabled = creating ? !field.create : !current.edit || !field.edit;
  const label = element("label", field.name);
  if (control.tagName === "SELECT") {
    const wrapper = element("span");
    wrapper.className = "enum-choice";
    label.className = "kp-choices";
    wrapper.append(control);
    label.append(wrapper);
  } else label.append(control);
  return { label, control, field, initial: control.value, checked: control.checked };
}
async function edit(key) {
  const creating = key === undefined;
  if (!creating && !validRecordID(key)) return;
  const id = ++ticket,
    path = current.path + (creating ? "" : "/" + encodeURIComponent(key));
  const fields = get(".fields");
  dirty = false;
  busy = false;
  const actions = get("#actions");
  actions.hidden = true;
  actions.replaceChildren();
  get("#discard").hidden = true;
  save.hidden = true;
  alertLine.textContent = "";
  get("#heading").textContent = creating ? "New record" : "Record details";
  fields.replaceChildren(element("p", "Loading record…"));
  dialog.showModal();
  try {
    const { data, tag } = creating ? { data: {} } : await request(path);
    if (id !== ticket) return;
    if (!creating && (data[current.id] !== key || !tag)) throw Error("identity");
    const inputs = current.fields.map((f) => fieldControl(f, data[f.name], creating));
    fields.replaceChildren(...inputs.map((i) => i.label));
    if (!creating) get("#heading").textContent = data[current.fields[0].name] || key;
    save.hidden = creating ? !current.create : !current.edit;
    save.disabled = false;
    save.textContent = creating ? "Create record" : "Save changes";
    fields.querySelector(":enabled")?.focus();
    let blocked = false;
    const actionButtons = [];
    const allowCommands = () => actionButtons.forEach((b) => (b.disabled = dirty || blocked || busy));
    restoreDraft = () => {
      blocked = false;
      save.disabled = false;
      inputs.forEach(
        ({ control, field }) => (control.disabled = creating ? !field.create : !current.edit || !field.edit),
      );
      actionButtons.forEach((b) => (b.disabled = dirty));
    };
    editor.oninput = () => {
      dirty = inputs.some(({ control, initial, checked }) =>
        control.value !== initial || control.checked !== checked || control.validity.badInput);
      allowCommands();
      const hint = "Save edits before changing status.";
      if (get("#discard").hidden === false) {
        get("#discard").hidden = true;
        if (alertLine.textContent === "Discard your unsaved changes?") alertLine.textContent = "";
      }
      if (!dirty && alertLine.textContent === hint) alertLine.textContent = "";
      if (dirty && actionButtons.length && !blocked && !alertLine.textContent) alertLine.textContent = hint;
    };
    if (!creating && current.timeline) {
      actions.hidden = false;
      const button = element("button", "Timeline");
      button.type = "button";
      actionButtons.push(button);
      actions.append(button);
      button.onclick = () => showTimeline(path, data[current.fields[0].name] || key);
    }
    if (!creating && current.documents) {
      actions.hidden = false;
      const button = element("button", "Document versions");
      button.type = "button";
      actionButtons.push(button);
      actions.append(button);
      button.onclick = () => {
        if (!dirty && !blocked && !busy) versions(path, key, data, tag);
      };
    }
    if (!creating && current.workflow) {
      actions.hidden = false;
      actions.append(element("strong", "Status · " + data.status));
      for (const command of current.commands.filter((c) => c.from.includes(data.status))) {
        const button = element("button", command.name);
        button.type = "button";
        actionButtons.push(button);
        actions.append(button);
        button.onclick = () => {
          if (dirty || busy || blocked) return;
          const confirm = element("button", "Confirm " + command.name);
          const cancel = element("button", "Cancel");
          confirm.type = cancel.type = "button";
          confirm.className = "primary";
          const review = element("div");
          review.className = "bar";
          review.append(element("strong", data.status + " → " + command.to), cancel, confirm);
          const authority = element("input");
          if (command.delegated) {
            const label = element("label", "Delegation ID");
            authority.autocomplete = "off";
            authority.maxLength = 128;
            authority.oninput = (e) => e.stopPropagation();
            authority.onkeydown = (e) => {
              if (e.key === "Enter") e.preventDefault();
            };
            label.append(authority);
            review.prepend(label);
          }
          actions.after(review);
          actions.hidden = save.hidden = true;
          const controls = inputs.filter((i) => !i.control.disabled);
          controls.forEach((i) => (i.control.disabled = true));
          const returnToRecord = () => {
            review.remove();
            actions.hidden = false;
            save.hidden = !current.edit;
            save.disabled = blocked;
            controls.forEach((i) => (i.control.disabled = blocked));
            allowCommands();
            if (dialog.open && !blocked) button.focus();
          };
          cancel.onclick = returnToRecord;
          (command.delegated ? authority : cancel).focus();
          dialog.addEventListener("close", () => review.remove(), { once: true });
          confirm.onclick = async () => {
            if (busy || blocked || dirty) return;
            const delegation = command.delegated ? authority.value.trim() : undefined;
            if (command.delegated && !/^[A-Za-z0-9_-]{16,128}$/.test(delegation)) {
              alertLine.textContent = "Enter the delegation ID from the access service.";
              authority.focus();
              return;
            }
            authority.disabled = true;
            busy = confirm.disabled = cancel.disabled = true;
            alertLine.textContent = "Applying " + command.name + "…";
            try {
              await writeRecord(path + "/" + encodeURIComponent(command.path), "PATCH", {}, tag, delegation);
              dialog.close();
              load(command.name + " completed.", key);
            } catch (err) {
              blocked = !err.status || err.status >= 500 || err.status === 412;
              if (!err.status || err.status >= 500) presentCheck(alertLine);
              else report(alertLine, err);
              busy = false;
              returnToRecord();
              alertLine.focus();
            } finally {
              busy = false;
            }
          };
        };
      }
    }
    editor.onsubmit = async (e) => {
      e.preventDefault();
      if (busy || blocked || save.hidden || save.disabled) return;
      const payload = Object.create(null);
      for (const { field, control: c, initial, checked } of inputs) {
        if (c.disabled || (!creating && initial === c.value && checked === c.checked)) continue;
        if (c.type === "checkbox") payload[field.name] = c.checked;
        else if (c.value !== "") {
          if (field.type === "integer" && !Number.isSafeInteger(c.valueAsNumber)) {
            alertLine.textContent = "Enter a safe whole number.";
            c.focus();
            return;
          }
          payload[field.name] = c.type === "number" ? c.valueAsNumber : c.value;
        } else if (!creating) payload[field.name] = null;
      }
      if (!creating && !Object.keys(payload).length) {
        alertLine.textContent = "No changes to save.";
        return;
      }
      busy = true;
      save.disabled = true;
      allowCommands();
      alertLine.textContent = "Saving…";
      const controls = inputs.filter((i) => !i.control.disabled);
      controls.forEach((i) => (i.control.disabled = true));
      try {
        const response = await writeRecord(path, creating ? "POST" : "PATCH", payload, tag);
        dirty = false;
        dialog.close();
        load("Record saved.", response.data[current.id]);
      } catch (err) {
        blocked = !err.status || err.status >= 500 || err.status === 412;
        if (!err.status || err.status >= 500) presentCheck(alertLine);
        else {
          report(alertLine, err);
          if (err.status !== 412) save.disabled = false;
        }
        controls.forEach((i) => (i.control.disabled = checkButton.isConnected));
        busy = false;
        allowCommands();
        alertLine.focus();
      } finally {
        busy = false;
      }
    };
  } catch (e) {
    if (id === ticket) {
      fields.replaceChildren();
      report(alertLine, e);
      alertLine.focus();
    }
  }
}
async function showTimeline(path, title) {
  const panel = element("dialog");
  panel.setAttribute("aria-labelledby", "historyTitle");
  panel.className = "timeline";
  const bar = element("div");
  bar.className = "bar";
  const heading = element("h2", title + " · Timeline");
  heading.id = "historyTitle";
  const back = element("button", "Back to record");
  back.onclick = () => panel.close();
  bar.append(heading, back);
  const hint = element("p", "Loading history…");
  hint.setAttribute("role", "status");
  const list = element("ol");
  list.className = "history";
  panel.append(bar, hint, list);
  panel.onclose = () => panel.remove();
  document.body.append(panel);
  panel.showModal();
  try {
    const { data } = await request(path + "/audit?view=timeline");
    if (!panel.open) return;
    hint.textContent = data.length
      ? data.length +
        (data.length === 1 ? " event" : " events") +
        (data.length === 100 ? " · Showing the latest 100" : "")
      : "No history yet.";
    for (const item of data) {
      const row = element("li");
      const stamp = new Date(item.time);
      const start = current.eventPrefix + "_";
      const name = (item.event.startsWith(start) ? item.event.slice(start.length) : item.event)
        .replaceAll("_", " ")
        .toLowerCase();
      const event = element("strong", name.charAt(0).toUpperCase() + name.slice(1));
      event.title = item.event;
      row.append(
        event,
        element("small", stamp.toLocaleString() + (item.version ? " · Revision " + item.version : "")),
      );
      list.append(row);
    }
  } catch (e) {
    if (!panel.open) return;
    report(hint, e);
    const retry = element("button", "Retry");
    retry.onclick = () => {
      panel.close();
      panel.remove();
      showTimeline(path, title);
    };
    panel.append(retry);
  }
}
async function digest(file) {
  const bytes = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function versions(path, key, data, tag) {
  const panel = get("#versions"),
    body = get("#material"),
    notice = get("#feedback"),
    back = get("#return");
  const policy = current.documents,
    link = data[policy.field],
    frozen = [policy.approval, policy.granted].includes(data.status);
  const url = path + "/files";
  const headers = token ? { Authorization: "Bearer " + token } : {};
  const lock = (state) => {
    busy = state;
    back.disabled = state;
    body.inert = state;
  };
  const say = (message) => {
    notice.textContent = message;
    notice.focus();
  };
  back.onclick = () => {
    if (!busy) panel.close();
  };
  panel.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  panel.onclose = () => body.replaceChildren();
  get("#versionHeading").textContent = "Document versions · " + (data[current.fields[0].name] || key);
  body.replaceChildren();
  notice.textContent = "Loading document history…";
  panel.showModal();
  lock(true);
  function action(label, run) {
    const b = element("button", label);
    b.onclick = async () => {
      if (busy) return;
      lock(true);
      try {
        await run();
      } catch (e) {
        report(notice, e);
        notice.focus();
      } finally {
        lock(false);
      }
    };
    return b;
  }
  try {
    const files = (await request(url)).data || [];
    body.append(
      element(
        "p",
        "Status · " +
          data.status +
          ". Only the record creator can download the approved version during the " +
          policy.minutes +
          " minute grant. Each download is checked again.",
      ),
    );
    if (policy.document?.classification)
      body.append(element("p", "Document classification · " + policy.document.classification));
    const checks = [policy.document?.scan && "a signed scan result",
      policy.document?.signature && "signature verification"].filter(Boolean);
    if (checks.length) body.append(element("p", "Approval, issue and download require " +
      checks.join(" and ") + ". Upload verification checks the size and checksum only."));
    if (!frozen && policy.upload && files.length < 20) {
      const label = element("label", "Choose a document");
      const control = element("input");
      control.type = "file";
      const formats = policy.document?.formats || ["txt", "csv", "pdf", "png", "jpeg"];
      const limit = policy.document?.maxKiB || 8192;
      const sizeLabel = limit === 8192 ? "8 MiB" : limit + " KiB";
      const extensions = formats.flatMap((type) => type === "jpeg" ? ["jpg", "jpeg"] : [type]);
      control.accept = extensions.map((type) => "." + type).join(",");
      label.append(control);
      const limits = element(
        "span",
        "One file (" + formats.join(", ").toUpperCase() + "), up to " + sizeLabel +
          ". Uploading adds a version. Choose it separately after reopening.",
      );
      limits.id = "upload-limits";
      control.setAttribute("aria-describedby", limits.id);
      const detail = element("span", "No file selected.");
      detail.setAttribute("role", "status");
      const send = action("Upload version", async () => {
        const file = control.files[0];
        if (!file || !file.size || file.size > limit * 1024) return say("Choose a nonempty file up to " + sizeLabel + ".");
        if (!extensions.includes(file.name.split(".").pop().toLowerCase())) return say("Choose a supported file format.");
        const payload = new FormData();
        payload.set("file", file);
        say("Uploading and verifying…");
        const expected = await digest(file);
        try {
          const response = await fetch(url, {
            method: "POST",
            body: payload,
            headers,
            redirect: "error",
            credentials: "omit",
          });
          if (!response.ok && response.status < 500)
            return say("Upload rejected. Check the file format, size and your access.");
          const info = (await response.json()).data;
          if (!response.ok || info?.sha256 !== expected || info?.size !== file.size) throw Error();
          panel.close();
          dialog.close();
          load(checks.length ? "Uploaded and verified by checksum. Reopen to choose this version. Provider checks are separate." :
            "Uploaded and verified. Reopen the record to choose this version.", key);
        } catch {
          send.disabled = true;
          control.disabled = true;
          say(
            "Upload outcome unknown. Reopen document versions and check the checksum before retrying. Expected SHA-256 · " +
              expected,
          );
        }
      });
      send.disabled = true;
      control.onchange = () => {
        const f = control.files[0];
        send.disabled = !f;
        detail.textContent = f ? f.name + " · " + (f.type || "Unknown type") + " · " + f.size + " bytes" : "No file selected.";
      };
      const remove = action("Clear file", () => {
        control.value = "";
        send.disabled = true;
        detail.textContent = "No file selected.";
      });
      const group = element("div");
      group.className = "bar";
      group.append(label, limits, detail, remove, send);
      body.append(group);
    }
    for (const item of files) {
      const selected = item.fileId === link?.fileId && item.sha256 === link?.sha256;
      const row = element("div");
      row.className = "bar";
      row.append(
        element("strong", item.name),
        element(
          "span",
          item.contentType + " · " + item.size + " bytes · " + new Date(item.createdAt).toLocaleString(),
        ),
        element("span", selected ? "Selected version" : "Uploaded"),
        element("span", "SHA-256"),
        element("code", item.sha256),
      );
      if (!frozen && !selected && policy.link) {
        row.append(
          action("Use " + item.name, async () => {
            say("Selecting this version…");
            try {
              await request(
                path,
                "PATCH",
                { [policy.field]: { fileId: item.fileId, sha256: item.sha256 } },
                tag,
              );
              panel.close();
              dialog.close();
              load("Document version selected.", key);
            } catch (e) {
              if (e.status && e.status < 500) throw e;
              row.inert = true;
              say("Selection outcome unknown. Reopen the record to check the selected version.");
            }
          }),
        );
      }
      if (selected && policy.download && data.status === policy.granted) {
        row.append(
          action("Download " + item.name, async () => {
            say("Checking access and verifying bytes…");
            const response = await fetch(url + "/" + encodeURIComponent(item.fileId), {
              headers,
              credentials: "omit",
              redirect: "error",
              cache: "no-store",
            });
            if (!response.ok) return say("Download unavailable. Check the recipient, grant and expiry.");
            try {
              const blob = await response.blob();
              if (blob.size !== item.size || (await digest(blob)) !== item.sha256) throw Error();
              const a = element("a");
              a.download = item.name;
              a.href = URL.createObjectURL(blob);
              a.click();
              setTimeout(() => URL.revokeObjectURL(a.href), 30000);
              say("Checksum verified. Download started.");
            } catch {
              say(
                "Transfer interrupted or checksum mismatch. No file was saved. Check the grant before retrying.",
              );
            }
          }),
        );
      }
      body.append(row);
    }
    notice.textContent = files.length
      ? files.length + (files.length === 1 ? " version" : " versions")
      : "No documents yet.";
  } catch (e) {
    report(notice, e);
  } finally {
    lock(false);
  }
}
function closeRecord() {
  if (busy) return;
  if (checkButton.isConnected) {
    presentCheck(statusLine);
    dirty = false;
    dialog.close();
    checkButton.focus();
    return;
  }
  if (dirty) {
    get("#discard").hidden = false;
    alertLine.textContent = "Discard your unsaved changes?";
    get("#discard").focus();
    return;
  }
  ticket++;
  dialog.close();
}
get("#close").onclick = closeRecord;
get("#discard").onclick = () => {
  dirty = false;
  closeRecord();
};
dialog.oncancel = (e) => {
  e.preventDefault();
  closeRecord();
};
window.addEventListener("beforeunload", (e) => {
  if (dirty || busy) {
    e.preventDefault();
    e.returnValue = "";
  }
});
start();
