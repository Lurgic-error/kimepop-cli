import {
  focusChoice,
  el, button, action, checkbox, picker, panel, input, label, modal, notify, icon, swaggerLink,
} from "./ui.js";
import { defaultLabels } from "./field-options.mjs";
import { apiStudio, applyTemplate, requestSettings, substitutions } from "./api-studio.js";
import { inspectRoleAccess, inspectSessionAccess } from "./grant-inspector.js";
import { providerGuide, providerPending } from "./oidc-access.js";
import { compareDocuments } from "./api-comparison.js";
import { clientExport } from "./client-export.js";
import { permissionExample } from "./permission-example.js";
import { matrixEntry } from "./permission-matrix.js";
import { fileArchive } from "./archive-operator.js";

const group = (...children) => el("div", { class: "adm-actions" }, ...children);
const stack = (...children) => el("div", { class: "body" }, ...children);
const note = (text) => el("p", { class: "adm-note" }, text);
const badge = (text) => el("span", { class: "adm-badge" }, text);
const primary = (text, glyph, fn) => button(text, glyph, fn, "primary");
const error = (text) => el("p", { role: "alert" }, text);
const feedback = new WeakMap();
function clearFailure(status) {
  feedback.get(status)?.();
  status.textContent = "";
}
function showFailure(message, status, field) {
  clearFailure(status);
  status.textContent = message;
  if (field) {
    const hint = field.getAttribute("aria-describedby");
    field.closest(".control")?.after(status);
    status.id ||= "feedback-" + crypto.randomUUID();
    field.setAttribute("aria-invalid", "true");
    field.setAttribute("aria-describedby", hint ? hint + " " + status.id : status.id);
    const clear = () => {
      feedback.delete(status);
      field.removeEventListener("input", clear);
      field.removeAttribute("aria-invalid");
      if (hint) field.setAttribute("aria-describedby", hint);
      else field.removeAttribute("aria-describedby");
      status.textContent = "";
    };
    feedback.set(status, clear);
    field.addEventListener("input", clear);
    field.focus({ preventScroll: true });
  } else {
    status.tabIndex = -1;
    status.focus({ preventScroll: true });
  }
  status.scrollIntoView({ block: "nearest" });
}
const json = (v) => JSON.stringify(v, null, 2);
const code = (v) => el("pre", { class: "adm-code" }, json(v));
const show = (v) => (v == null || v === "" ? "—" : typeof v === "object" ? JSON.stringify(v) : String(v));
const keyValue = (name, value) =>
  el("div", { class: "adm-value" }, el("small", {}, name), el("strong", {}, show(value)));
export { choices, confirmChange, copyId, detail, form, keyValue };
const textField = (value = "", attrs = {}) => input(value ?? "", { maxlength: 512, ...attrs });
const multiline = (text, attrs = {}) => el("textarea", { spellcheck: false, ...attrs }, text);
const choose = (name, choices, value, update) =>
  picker(name, Object.fromEntries(choices.map((v) => [v, v])), value, update);
const secretField = () =>
  textField("", { type: "password", autocomplete: "off", maxlength: 256, required: "" });
const array = (v) => (Array.isArray(v) ? v : []);
function parentGuidance(module, route) {
  if (
    !module?.recordParent ||
    route.method !== "POST" ||
    ![module.base, module.base + "/bulk"].includes(route.path)
  )
    return [];
  const { field, module: owner } = module.recordParent;
  return [note(`Set “${field}” to the parent ${owner} ID. This link cannot change after creation.`)];
}
function protectedWriteFields(module, route) {
  if (!module?.base || !route) return [];
  const { base, idField, writeOnly } = module;
  if (route.method === "POST" && [base, base + "/bulk"].includes(route.path)) return array(writeOnly);
  if (route.method === "PATCH" && [base + "/{" + idField + "}", base + "/bulk"].includes(route.path))
    return array(writeOnly).filter((f) => f.updatable !== false);
  return [];
}

// Keep just the current page of public display labels in the open dialog.
// A choice must still resolve to the same active record on the same session.
const referenceDialogs = new WeakMap();
// Keep a stable public label across record changes. A value visible in
// one authorized response may be absent the next time the record is read.
function referenceLabels(module) {
  const allowed = new Set(module.fields
    .filter(f => !f.conditionalVisibility && !f.options?.visibleWhen)
    .map(f => f.name));
  const keys = ["name", "title", "code"].filter(key => allowed.has(key));
  return row => keys.map(key => row[key]).find(value => typeof value === "string" && value.trim());
}

function referenceBrowser({ title, target, list, find, get, selected, choose, trigger, signal }) {
  const owner = trigger.closest("dialog");
  const filter = textField("", { type: "search", autocomplete: "off" });
  const notice = el("p", { class: "adm-note", role: "status" });
  const results = el("div", { class: "adm-options adm-reference-results" });
  const pageNumber = el("strong");
  const back = button("Previous", null, () => load(page - 1));
  const next = button("Next", null, () => load(page + 1));
  const navigation = group(back, next);
  const cancel = button("Cancel", null, () => dialog.close());
  const dialog = modal(
    "Choose " + title,
    stack(label("Filter this page", filter), notice, results),
    el("footer", {}, pageNumber, navigation, cancel),
  );
  dialog.className = "adm adm-reference-browser";
  referenceDialogs.set(owner, dialog);
  let page = 1,
    busy = false;
  const active = () => dialog.open && owner.open && !signal.aborted;
  const close = () => dialog.close();
  owner.addEventListener("close", close, { once: true });
  signal.addEventListener("abort", close, { once: true });
  dialog.addEventListener(
    "close",
    () => {
      owner.removeEventListener("close", close);
      signal.removeEventListener("abort", close);
      if (referenceDialogs.get(owner) !== dialog) return;
      referenceDialogs.delete(owner);
      if (owner.open && !signal.aborted) trigger.focus({ preventScroll: true });
    },
    { once: true },
  );
  function reset(message) {
    busy = true;
    filter.disabled = true;
    filter.value = "";
    results.replaceChildren();
    results.hidden = navigation.hidden = true;
    pageNumber.textContent = "";
    notice.textContent = message;
  }
  async function select(id) {
    if (busy || !active()) return;
    reset("Checking access…");
    try {
      const { data } = await get(find, { [target.idField]: id });
      if (!active()) return;
      if (data?.[target.idField] !== id || data.isArchived) throw Error();
      choose(id);
      close();
    } catch {
      if (active()) reset("Could not verify this record. Reload your access before choosing again.");
    }
  }
  function search() {
    const query = filter.value.trim().toLowerCase();
    let count = 0;
    for (const row of results.children) {
      row.hidden = !row.textContent.toLowerCase().includes(query);
      if (!row.hidden) count++;
    }
    results.hidden = !count;
    notice.textContent = count
      ? target.name + " · " + count + (count === 1 ? " record" : " records")
      : query
        ? "No matches on this page."
        : "No active records on this page.";
  }
  filter.addEventListener("input", search);
  filter.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "Enter") {
      e.preventDefault();
      results.querySelector("button:not([hidden])")?.focus();
    }
  });
  results.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const options = [...results.querySelectorAll("button:not([hidden])")];
    const index = options.indexOf(document.activeElement) + (e.key === "ArrowDown" ? 1 : -1);
    if (index < 0) filter.focus();
    else options[index]?.focus();
  });
  async function load(index) {
    if (busy || !active()) return;
    reset("Loading " + target.name + " records…");
    try {
      const response = await get(list, {}, { page: String(index), limit: "20" });
      if (!active()) return;
      if (!Array.isArray(response.data) || response.data.length > 20) throw Error();
      const ids = response.data.map((r) => r?.[target.idField]);
      const publicLabel = referenceLabels(target);
      for (const row of response.data) {
        const id = row?.[target.idField];
        if (
          row?.isArchived ||
          typeof id !== "string" ||
          !/^[a-z0-9][a-z0-9_.@:-]{0,199}$/i.test(id) ||
          ids.indexOf(id) !== ids.lastIndexOf(id)
        )
          continue;
        const name = publicLabel(row);
        const option = el(
          "button",
          {
            type: "button",
            class: "adm-reference-option",
            "aria-current": selected.includes(id) ? "true" : undefined,
            onclick: () => select(id),
          },
          el("span", {}, name ? el("strong", {}, name) : null, el("code", {}, id)),
          selected.includes(id) ? icon("check") : null,
        );
        results.append(option);
      }
      page = index;
      pageNumber.textContent = "Page " + page;
      back.disabled = page === 1;
      next.disabled = response.meta?.hasNext !== true;
      navigation.hidden = back.disabled && next.disabled;
      filter.disabled = !results.childElementCount;
      search();
      busy = false;
      (filter.disabled ? cancel : filter).focus({ preventScroll: true });
    } catch {
      if (active()) reset("Could not load records. Check your access and try again.");
    }
  }
  load(1);
}

function referenceControl(f, prior, { available, permitted, routeOf, get, signal }) {
  const poly = f.type === "polymorphicRef";
  const targets = f.arg.split(",");
  const routes = new Map();
  for (const name of targets) {
    const target = available.find((m) => m.name === name);
    if (!target) continue;
    const list = permitted(routeOf(target, "GET"));
    const find = permitted(routeOf(target, "GET", "/{" + target.idField + "}"));
    if (list && find) routes.set(name, { target, list, find });
  }
  let module = poly ? prior?.module || "" : f.arg;
  const id = "reference-" + crypto.randomUUID();
  const control = f.array
    ? multiline(array(prior).join("\n"), { id, placeholder: "One record ID per line" })
    : textField(poly ? prior?.id : prior, { id, placeholder: "Record ID", autocomplete: "off" });
  control.required = !!f.required && !f.options?.default;
  const drafts = new Map();
  let edited = false;
  const invalid = (message, field = control) => Object.assign(Error(message), { invalidControl: field });
  const values = () => {
    const text = control.value.trim();
    if (!text) return [];
    if (text.startsWith("[")) {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {}
      if (!Array.isArray(parsed) || !parsed.every((id) => typeof id === "string" && id.trim()))
        throw invalid("Enter one record ID per line or a JSON array of IDs.");
      return parsed;
    }
    return text
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  };
  const browse = button("Browse", "search", () => {
    const scope = routes.get(module);
    if (!scope) return;
    let selected;
    try {
      selected = f.array ? values() : [control.value];
    } catch (e) {
      control.setCustomValidity(e.message);
      control.reportValidity();
      return;
    }
    referenceBrowser({
      title: f.name,
      ...scope,
      get,
      selected,
      trigger: browse,
      signal,
      choose(value) {
        if (selected.includes(value)) return;
        control.value = f.array ? [...selected, value].join("\n") : value;
        control.dispatchEvent(new Event("input", { bubbles: true }));
      },
    });
  });
  browse.setAttribute("aria-label", "Browse " + f.name + " references");
  browse.setAttribute("aria-haspopup", "dialog");
  browse.hidden = !routes.has(module);
  control.addEventListener("input", () => {
    edited = true;
    control.setCustomValidity("");
  });
  const modules = Object.fromEntries([["", "Choose module"], ...targets.map((t) => [t, t])]);
  const selector =
    poly &&
    picker(f.name + " module", modules, module, (name) => {
      if (name === module) return;
      drafts.set(module, control.value);
      control.value = drafts.get(name) || "";
      module = name;
      browse.hidden = !routes.has(module);
      selector.dispatchEvent(new Event("input", { bubbles: true }));
      control.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const caption = el("label", { for: id }, f.name);
  const row = el(
    "div",
    { class: "control adm-reference" },
    f.array ? group(caption, browse) : caption,
    poly ? selector : null,
    f.array ? control : el("div", { class: "adm-reference-input" }, control, browse),
  );
  function read() {
    if (!edited && prior != null) return undefined;
    const value = control.value.trim();
    if (!value) {
      if (poly && module && module !== prior?.module) throw invalid("Enter or choose a record ID.");
      if (control.required) throw invalid("Choose a record or enter its ID.");
      return prior != null ? (f.array ? [] : null) : undefined;
    }
    if (f.array) return values();
    if (!poly) return value;
    if (module === prior?.module && value === prior?.id) return prior;
    if (!targets.includes(module)) throw invalid("Choose the module that owns this record.", selector);
    return { module, id: value };
  }
  return { row, read };
}

const statusText = (value) =>
  ({
    400: "Check the supplied values.",
    401: "Sign in with a current credential.",
    403: "Your account does not have access.",
    404: "The record or route was not found.",
    409: "Conflict. Reload the saved version and review your changes.",
    422: "A business rule prevents this change.",
    429: "Too many requests. Try again later.",
  })[value] || "Check the running service.";
function assertResult(response) {
  if (response.status < 200 || response.status >= 300)
    throw Error("HTTP " + response.status + " · " + statusText(response.status));
  return response.body?.data;
}
function parseObject(text) {
  try {
    const v = JSON.parse(text);
    if (v && typeof v === "object" && !Array.isArray(v)) return v;
  } catch {}
  throw Error("Enter a valid JSON object.");
}
function confirmChange(title, contents, verb, cancelText = "Cancel", wide = false) {
  return new Promise((resolve) => {
    const details = stack(...contents);
    if (wide) {
      details.tabIndex = 0;
      details.setAttribute("role", "region");
      details.setAttribute("aria-label", "Review details");
    }
    const wrapper = wide ? el("form", { onsubmit: (event) => event.preventDefault() }, details) : details;
    const dialog = modal(title, wrapper);
    dialog.className = wide ? "adm adm-wide adm-review" : "adm";
    const cancel = button(cancelText, null, () => dialog.close());
    (wide ? wrapper : dialog).append(
      el(
        "footer",
        {},
        cancel,
        primary(verb, "check", () => {
          resolve(true);
          dialog.close();
        }),
      ),
    );
    dialog.addEventListener("close", () => resolve(false), { once: true });
    cancel.focus();
  });
}
function form(title, contents, verb, save, { wide = false, drawer = false, rejectedField, changed } = {}) {
  const status = error("");
  const wrapper = el("form", {}, stack(...contents, status));
  const dialog = modal(title, wrapper);
  dialog.className = "adm" + (drawer ? " adm-drawer" : wide ? " adm-wide" : "");
  const close = dialog.querySelector("header button");
  let dirty = false,
    sending = false;
  const previousURL = location.href,
    previousState = history.state;
  const onBack = (e) => {
    const references = referenceDialogs.get(dialog);
    if (!dialog.open || (!dirty && !sending && !references)) return;
    e.stopImmediatePropagation();
    history.pushState(previousState, "", previousURL);
    // Traversing history can close a nested dialog before its asynchronous
    // close event. The same Back must not dismiss its parent as well.
    if (references) return references.close();
    guard();
  };
  window.addEventListener("popstate", onBack, true);
  dialog.addEventListener("close", () => window.removeEventListener("popstate", onBack, true), {
    once: true,
  });
  const updated = () => {
    dirty = changed ? changed() : true;
    if (changed && !sending) submit.disabled = !dirty;
  };
  wrapper.oninput = wrapper.onchange = updated;
  wrapper.addEventListener("click", (e) => {
    if (e.target.closest(".picker") && !e.target.closest(".adm-reference")) updated();
  });
  const guard = async () => {
    if (
      !sending &&
      (!dirty ||
        (await confirmChange(
          "Unsaved changes",
          [note("Closing " + title + " discards your edits.")],
          "Discard changes",
          title === "New tenant" ? "Keep editing" : "Cancel",
        )))
    )
      dialog.close();
  };
  close.addEventListener(
    "click",
    (e) => {
      e.stopImmediatePropagation();
      guard();
    },
    true,
  );
  dialog.oncancel = (e) => {
    e.preventDefault();
    guard();
  };
  const cancel = button("Cancel", null, guard);
  const caption = () => typeof verb === "function" ? verb() : verb;
  const submit = el("button", { type: "submit", class: "primary" }, caption());
  if (changed) updated();
  wrapper.append(el("footer", {}, cancel, submit));
  wrapper.onsubmit = async (e) => {
    e.preventDefault();
    if (sending || (changed && !changed())) return;
    sending = true;
    close.disabled = submit.disabled = cancel.disabled = true;
    submit.textContent = "Working…";
    clearFailure(status);
    let reviewCancelled = false;
    try {
      const result = await save();
      if (result === false) {
        reviewCancelled = true;
        return;
      }
      dialog.close();
    } catch (e) {
      showFailure(e.message, status, e.accountRejected ? rejectedField : e.invalidControl);
    } finally {
      sending = false;
      close.disabled = cancel.disabled = false;
      submit.disabled = changed ? !changed() : false;
      submit.textContent = caption();
      if (reviewCancelled && dialog.open) submit.focus();
    }
  };
  const warn = (e) => {
    // close() clears open immediately, before the queued close event removes this listener.
    if (dialog.open && dirty) {
      e.preventDefault();
      e.returnValue = "";
    }
  };
  window.addEventListener("beforeunload", warn);
  dialog.addEventListener("close", () => window.removeEventListener("beforeunload", warn), { once: true });
  wrapper.querySelector("input:not([type=checkbox])")?.focus();
  return dialog;
}

function choices(name, options, active = []) {
  const original = new Set(active);
  const selection = new Set(original);
  const filter = textField("", { placeholder: "Find " + name.toLowerCase(), "aria-label": "Find " + name });
  const list = el("div", { class: "adm-options" });
  const count = el("small");
  const update = () => {
    count.textContent = selection.size + " selected";
  };
  const boxes = [...new Set([...options, ...original])].sort().map((option) =>
    checkbox(
      option,
      selection.has(option),
      (checked) => {
        if (checked) selection.add(option);
        else selection.delete(option);
        update();
      },
      true,
    ),
  );
  const noMatch = note("No matching options.");
  list.append(...boxes, noMatch);
  filter.oninput = () => {
    for (const box of boxes) box.hidden = !box.textContent.toLowerCase().includes(filter.value.toLowerCase());
    noMatch.hidden = boxes.some((b) => !b.hidden);
  };
  filter.onkeydown = (e) => {
    if (e.key === "Enter") e.preventDefault();
  };
  filter.oninput();
  update();
  return {
    control: el("div", { class: "adm-choices" }, group(el("strong", {}, name), count), filter, list),
    values: () => [...selection].sort(),
    changed: () => selection.size !== original.size || [...original].some((key) => !selection.has(key)),
    removed: () => [...original].filter((key) => !selection.has(key)).sort(),
    added: () => [...selection].filter((key) => !original.has(key)).sort(),
  };
}

// Use the complete saved and proposed sets, even while the picker hides some
// options. Removing a direct grant need not remove access inherited from a role.
function reviewAccess(details, role, existing, data, permissions, roles) {
  const addList = (label, names) => {
    if (names.length) details.push(keyValue(label + " (" + names.length + ")", names.join(", ")));
  };
  const added = permissions.added();
  const removed = permissions.removed();
  if (existing) {
    if (roles) {
      addList("Roles to remove", roles.removed());
      addList("Roles to assign", roles.added());
    }
    const label = role ? "Permissions" : "Direct permissions";
    addList(label + " to remove", removed);
    addList(label + " to grant", added);
  }
  if (!role) {
    details.push(keyValue("Assigned roles", data.roles ? data.roles.join(", ") || "None" : "Unchanged"));
    details.push(keyValue("Direct permissions", data.directPermissions.join(", ") || "None"));
    if (!existing) return "Create account";
    if (removed.length) details.push(note("Assigned roles may still grant the same permissions."));
    return added.length || removed.length || roles?.changed() ? "Update access" : "Update account";
  }
  details.push(keyValue("Resulting permissions", data.permissions.join(", ") || "None"));
  if (removed.length) {
    details.push(note("This changes the role for all assigned users. Other roles or direct grants may still give access."));
    if (added.length) return "Update permissions";
    return "Remove " + removed.length + (removed.length === 1 ? " permission" : " permissions");
  }
  if (added.length) return "Grant permissions";
  return existing ? "Update role" : "Create role";
}

// Use the value a column represents. In particular, grant counts and instants
// can have a very different order from the arrays or ISO strings on the wire.
const gridText = new Intl.Collator(undefined, { numeric: true });
function amountParts(value, type) {
  const number = type === "money" ? value?.amount : type === "quantity" ? value?.value : value;
  const unit = type === "money" ? value?.currency : type === "quantity" ? value?.unit : "";
  if (typeof unit !== "string" || typeof number !== "string" || !/^-?\d{1,1000}(?:\.\d{1,38})?$/.test(number))
    return null;
  const [whole, fraction = ""] = number.split(".");
  return { whole, fraction, unit };
}
const exactTypes = new Set(["decimal", "bigInteger", "percentage", "money", "quantity"]);
function displayCell(item, column) {
  if (column.draw) return column.draw(item);
  const value = item[column.key];
  const parts = exactTypes.has(column.type) && amountParts(value, column.type);
  if (!parts) return show(value);
  const { whole, fraction, unit } = parts;
  const digits = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return digits + (fraction ? "." + fraction : "") + (unit ? " " + unit : "");
}
function gridValue(item, column) {
  const value = column.sortValue ? column.sortValue(item) : item[column.key];
  if (value == null || value === "") return null;
  if (column.type === "timestamp" || column.type === "date") {
    const time = new Date(value).valueOf();
    return Number.isFinite(time) ? time : null;
  }
  if (exactTypes.has(column.type)) {
    const parts = amountParts(value, column.type);
    if (!parts) return null;
    // Compare exact decimals without losing fractional digits to Number.
    const { whole, fraction, unit } = parts;
    return { unit, amount: BigInt(whole + fraction.padEnd(38, "0")) };
  }
  return typeof value === "number" ? value : show(value);
}

function sortGrid(items, column, descending) {
  const keyed = items.map(item => ({ item, value: gridValue(item, column) }));
  keyed.sort(({ value: a }, { value: b }) => {
    // Missing values stay last in either direction. Equal values retain service order.
    if (a == null || b == null) return Number(a == null) - Number(b == null);
    if (exactTypes.has(column.type)) {
      const unit = gridText.compare(a.unit, b.unit);
      if (unit) return descending ? -unit : unit;
      a = a.amount;
      b = b.amount;
    }
    const diff = typeof a === "string" || typeof b === "string"
      ? gridText.compare(a, b)
      : a < b ? -1 : a > b ? 1 : 0;
    return descending ? -diff : diff;
  });
  return keyed.map(({ item }) => item);
}

// Sort and filter only the displayed collection. Always label its scope.
export function grid({
  title,
  glyph = "table",
  tool,
  items,
  columns,
  empty,
  search = true,
  key = title,
  localState,
  description,
  bulk,
  onRows,
  returnKey,
  pageSize,
}) {
  const state = localState || history.state?.admin?.[key] || {};
  const data = el("div", { class: "adm-table", tabindex: 0, "aria-label": title, role: "region" });
  const query = textField(state.query, {
    placeholder: "Search " + title.toLowerCase(),
    "aria-label": "Search " + title,
  });
  const result = el("div", {}, description ? note(description) : null);
  const count = el("small", { "aria-live": "polite" });
  const pager = pageSize ? group() : null;
  if (items.length && search) result.append(el("div", { class: "adm-filter" }, icon("search"), query, count));
  const chosen = new Set();
  const bar = group();
  function displayBulk() {
    bar.hidden = !chosen.size;
    if (chosen.size) {
      const execute = button(bulk.verb, null, () => bulk.run([...chosen]));
      execute.disabled = !!bulk.blocked;
      bar.replaceChildren(
        badge(chosen.size + " selected"),
        execute,
        button("Clear selection", null, () => {
          chosen.clear();
          draw();
          query.focus();
        }),
        ...(bulk.blocked ? [note(bulk.blocked)] : []),
      );
    }
  }
  if (bulk) {
    bar.classList.add("adm-bulk");
    result.append(bar);
  }
  const headers = columns.filter(
    (c) => c.draw || items.some((item) => item[c.key] != null && item[c.key] !== ""),
  );
  function draw() {
    if (bulk) displayBulk();
    const term = query.value.trim().toLowerCase();
    const matching = items.filter(item => !term || headers.some(c =>
      show(item[c.key]).toLowerCase().includes(term) ||
      (exactTypes.has(c.type) && !c.draw && displayCell(item, c).toLowerCase().includes(term))
    ));
    count.textContent = matching.length + " / " + items.length;
    const sorted = headers.find((c) => c.key && c.key === state.sort);
    const ordered = sorted ? sortGrid(matching, sorted, state.desc) : matching;
    if (onRows) onRows(ordered);
    if (!ordered.length) {
      if (pager) pager.hidden = true;
      data.replaceChildren(
        stack(
          note(
            items.length
              ? "No matching results. Clear the search to see all rows."
              : empty || "No entries yet.",
          ),
        ),
      );
      return;
    }
    const head = el("tr"),
      body = el("tbody");
    if (bulk) head.append(el("th", { scope: "col" }, "Select"));
    for (const c of headers) {
      const th = el("th", { scope: "col" });
      if (exactTypes.has(c.type)) th.classList.add("adm-amount");
      if (c.key) {
        const sort = button(
          c.title,
          null,
          () => {
            state.desc = state.sort === c.key && !state.desc;
            state.sort = c.key;
            save();
            draw();
            data.querySelector("[aria-sort] button")?.focus();
          },
          "plain",
        );
        if (state.sort === c.key) {
          th.setAttribute("aria-sort", state.desc ? "descending" : "ascending");
        }
        sort.append(el("span", { class: "adm-sort-arrow", "aria-hidden": true },
          state.sort === c.key ? (state.desc ? "↓" : "↑") : ""));
        th.append(sort);
      } else if (c.heading) th.append(c.heading());
      else th.textContent = c.title;
      head.append(th);
    }
    const pages = pageSize ? Math.ceil(ordered.length / pageSize) : 1;
    const page = Number.isInteger(state.page) && state.page >= 0 ? Math.min(state.page, pages - 1) : 0;
    if (pager) {
      pager.hidden = pages < 2;
      const step = (title, diff) => {
        const change = button(title, null, () => {
          state.page = page + diff;
          save();
          draw();
          pager.querySelector("button:enabled")?.focus();
        });
        change.disabled = page + diff < 0 || page + diff >= pages;
        return change;
      };
      pager.replaceChildren(step("Previous page", -1), note("Page " + (page + 1) + " of " + pages), step("Next page", 1));
    }
    for (const item of pageSize ? ordered.slice(page * pageSize, (page + 1) * pageSize) : ordered) {
      const row = el("tr", { "data-return-key": returnKey?.(item) });
      if (bulk)
        row.append(
          el(
            "td",
            { "data-label": "Select" },
            bulk.eligible(item)
              ? checkbox("Select record " + bulk.itemId(item), chosen.has(item), (active) => {
                  if (active) chosen.add(item);
                  else chosen.delete(item);
                  displayBulk();
                })
              : "—",
          ),
        );
      for (const c of headers) {
        const cell = el("td", { "data-label": c.title }, displayCell(item, c));
        if (exactTypes.has(c.type)) cell.classList.add("adm-amount");
        row.append(cell);
      }
      body.append(row);
    }
    data.replaceChildren(el("table", {}, el("thead", {}, head), body));
  }
  function save() {
    if (localState) {
      state.query = query.value;
      return;
    }
    history.replaceState(
      { ...history.state, admin: { ...history.state?.admin, [key]: { ...state, query: query.value } } },
      "",
    );
  }
  query.oninput = () => {
    if (pageSize) state.page = 0;
    if (chosen.size) {
      chosen.clear();
      notify("Selection cleared after filtering.");
    }
    save();
    draw();
  };
  draw();
  if (pager) result.append(pager);
  result.append(data);
  return panel(title, glyph, tool, result, items.length);
}
function column(key, title = key, type) {
  return { key, title, type };
}
function copyId(id) {
  return group(
    el("code", {}, id),
    action("Copy " + id, "copy", async () => {
      try {
        await navigator.clipboard.writeText(id);
        notify("ID copied");
      } catch {
        notify("Select the ID to copy it.");
      }
    }),
  );
}
function detail(title, contents) {
  const d = modal(title, stack(...contents));
  d.className = "adm adm-drawer";
  d.append(
    el(
      "footer",
      {},
      button("Done", null, () => d.close()),
    ),
  );
  return d;
}

// Keep only the latest batch in this tab. Never store record contents, names,
// operator-provided reasons or credentials. The service remains authoritative.
function archiveReceipt(project, scope) {
  const key = "kimepop.archive." + project;
  const read = () => {
    try {
      const batch = JSON.parse(sessionStorage.getItem(key));
      if (batch && batch.scope !== scope) {
        sessionStorage.removeItem(key);
        return;
      }
      if (
        Array.isArray(batch?.entries) &&
        batch.entries.length <= 50 &&
        batch.entries.every((entry) => typeof entry?.id === "string")
      )
        return batch;
    } catch {}
  };
  function save(batch) {
    try {
      sessionStorage.setItem(key, JSON.stringify({ ...batch, scope }));
      return true;
    } catch {
      return false;
    }
  }
  function reconcile(id, result) {
    if (!["complete", "rejected"].includes(result?.state)) return;
    const batch = read();
    const row = batch?.entries.find((entry) => entry.attempt === id && entry.state === "unknown");
    if (!row) return;
    Object.assign(row, archiveOutcome(result));
    save(batch);
  }
  read(); // Drop the previous operator's results even on a signed-out page.
  return { read, save, reconcile };
}
function archiveOutcome(response) {
  if (response?.state === "complete") return { state: "archived", detail: "Archived" };
  if (response?.state === "rejected") {
    if (response.status === 409) return { state: "skipped", detail: "Version changed during submission." };
    return { state: "failed", detail: "HTTP " + response.status + " · " + statusText(response.status) };
  }
  return { state: "unknown", detail: "Outcome unknown. Check status before taking further action." };
}
function archiveResults(batch, reason, saved = true) {
  const { entries } = batch;
  const counts = ["archived", "skipped", "failed", "unknown"].map((state) => {
    const count = entries.filter((entry) => entry.state === state).length;
    return count ? badge(count + " " + state) : null;
  });
  return detail("Archive results", [
    group(...counts),
    keyValue("Module", batch.module),
    reason ? keyValue("Reason", reason) : null,
    saved
      ? note(
          "Last archive results stay in this tab for this session. Review skipped or failed records before retrying.",
        )
      : error("The tab could not retain these results. Check the service before trying again."),
    el(
      "ol",
      { class: "adm-archive-rows" },
      ...entries.map((entry) =>
        el(
          "li",
          {},
          copyId(entry.id),
          badge(entry.state),
          note(entry.detail),
          entry.attempt ? note("Attempt · " + entry.attempt) : null,
        ),
      ),
    ),
  ]);
}

export async function renderAdmin(ctx) {
  const { view, root, request, signal, design, refresh, go } = ctx;
  root.classList.add("adm");
  let info;
  const api = (data, requestSignal) =>
    request("/admin", {
      revision: ctx.workspace.revision,
      ...data,
      // A different tab may have replaced the account while a form was open.
      // A non-secret receipt must remain recoverable through session rotation.
      ...(info && data.action !== "status" ? { archiveScope: info.archiveScope } : {}),
    }, requestSignal);
  // The project host accepts one operation at a time. Session changes wait
  // for this page's reads, including refreshes after an archive. Check for
  // navigation before starting any work. Never replay a submitted write.
  let previous = Promise.resolve();
  function inOrder(submit) {
    const next = previous.then(() => {
      signal.throwIfAborted();
      return submit();
    });
    previous = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  function requestInOrder(data, drawer) {
    return inOrder(() => {
      if (drawer && !drawer.open) throw Error("Account closed.");
      return api(data);
    });
  }
  const busy = el("p", { role: "status", class: "empty" }, "Reading application settings…");
  root.append(busy);
  try {
    info = await api({ action: "describe", ...(view === "docs" && { permissionExamples: true }) });
  } catch (e) {
    root.replaceChildren(error(e.message), button("Retry", null, refresh));
    return;
  }
  if (signal.aborted) return;
  busy.remove();
  if (info.membership) ctx.workspace.membership = info.membership;
  const { routes, modules, host, iam, dev, external } = info;
  const scope = info.scope;
  const pendingKey = "kimepop.pending." + scope;
  const archiveLog = archiveReceipt(scope, info.archiveScope);
  const top = el("div", { class: "adm-context" });
  const notice = el("div", { class: "adm-notice", role: "status" });
  const main = el("div", { class: "adm-main" });
  root.append(top, notice, main);
  const local = iam || external;
  const grants = info.grants.filter((p) => !p.includes("*"));
  const available = modules.filter((m) => m.domain !== "iam" && m.base && m.idField);
  const requested = new URL(location.href).searchParams.getAll("module");
  const current = requested.length
    ? requested.length === 1
      ? available.find((m) => m.name === requested[0])
      : null
    : available.find((m) => m.name === ctx.selected?.name) || available[0];
  const modulePick = () =>
    available.length > 1
      ? choose(
          "Module",
          available.map((m) => m.name),
          current.name,
          ctx.chooseModule,
        )
      : badge(current?.name || "No modules");
  const routeOf = (m, method, suffix = "") =>
    routes.find((r) => r.module === m.name && r.method === method && r.path === m.base + suffix);
  const get = async (route, params = {}, query = {}) => {
    if (!route) throw Error("This action is not enabled in the generated service.");
    const response = await requestInOrder({
      action: "call",
      route: route.id,
      params,
      query,
      archiveScope: info.archiveScope,
    });
    assertResult(response);
    return response.body;
  };
  const onError = (e) => {
    if (!signal.aborted) {
      if (!pending) notice.replaceChildren(error(e.message), button("Reload", null, refresh));
      else main.prepend(error(e.message));
    }
  };
  function recoveredAccount(description, reload) {
    const receipt = (title, ...messages) => panel(title, "encrypted", reload, stack(...messages.map(note)));
    switch (description) {
      case "Account · totp-start":
        return receipt(
          "Setup started",
          "The setup key cannot be retrieved. Open My account and request a new key to replace this unfinished setup.",
        );
      case "Account · totp-replace":
        return receipt(
          "Replacement started",
          "Your previous authenticator remains active. The setup key cannot be retrieved.",
          "Start another replacement with a fresh code. Any recovery code used is spent.",
        );
      case "Account · totp-confirm":
        return receipt(
          "Authenticator verified",
          "All sessions ended. Recovery codes cannot be retrieved. Sign in with a fresh code from the verified authenticator.",
          info.factorStatus
            ? "In My account, choose Replace authenticator to generate ten new codes."
            : "Ask the issuer operator about upgrading to support authenticator replacement.",
          "If you cannot sign in, use your organization’s verified account recovery process.",
        );
      case "Account · logout-all":
        return receipt("All reviewed sessions ended", "Refresh and sign in again.");
      case "Account · end-session":
        return receipt("Session ended", "Refresh to review remaining sessions or sign in again.");
      case "Account · passkey-enroll":
        return receipt(
          "Registration started",
          "The challenge cannot be retrieved. Start a new registration in My account.",
        );
      case "Account · passkey-confirm":
        return receipt("Passkey registered", "Sign in with the new passkey to verify access.");
      case "Account · passkey-remove":
        return receipt("Passkey removed", "Refresh and sign in again.");
      case "Authentication · change-password":
        return receipt("Password changed", "Sign in with your new password and review active sessions.");
      case "Temporary access · delegate":
        return receipt("Access request submitted", "A second person must approve the request before access starts.");
      case "Temporary access · approve-grant":
        return receipt("Temporary access approved", "The recipient can refresh the session once the grant starts.");
      case "Temporary access · renew-grant":
        return receipt("Temporary access reviewed", "The review kept the original expiry time. Reopen the user to check the assignment.");
      case "Temporary access · revoke-grant":
        return receipt("Temporary access revoked", "Other grants and permanent roles stay unchanged.");
      default:
        return null;
    }
  }
  function outcome(id, result, recovered = false) {
    archiveLog.reconcile(id, result);
    if (!result || result.state === "unknown" || result.state === "pending") {
      pending = id;
      const check = button("Check status", null, async () => {
        check.disabled = true;
        try {
          const status = await api({ action: "status", id });
          if (!signal.aborted && pending === id) outcome(id, status, true);
        } catch (e) {
          if (signal.aborted || pending !== id) return;
          if (e.httpStatus === 422) outcome(id, { state: "unknown" }, true);
          else {
            check.disabled = false;
            check.focus();
            notify("Status unavailable. Check the service.");
          }
        }
      });
      notice.replaceChildren(
        error(
          result?.state === "pending"
            ? "Operation still running."
            : "Outcome unknown. Check saved state before making another change.",
        ),
        check,
        button("View activity", null, () => go("audit")),
      );
      if (recovered) check.focus();
      if (result?.state === "unknown" && result.description?.startsWith("Account · ")) {
        notice.append(
          note(
            "Keep your current and newly configured authenticators. Check active sessions and credentials in My account before another change. If sign-in is unavailable, use your organization’s verified recovery process.",
          ),
        );
      }
      if (result?.state === "unknown")
        notice.append(
          button("Reconcile", null, async () => {
            if (
              await confirmChange(
                "Reconcile this attempt",
                [
                  keyValue("Reference", id),
                  note(
                    "Inspect the saved state in the service before continuing. Clearing this notice allows new changes. The original receipt remains unchanged.",
                  ),
                ],
                "I checked the saved state",
              )
            ) {
              sessionStorage.removeItem(pendingKey);
              pending = null;
              refresh();
            }
          }),
        );
      return false;
    }
    pending = null;
    try {
      sessionStorage.removeItem(pendingKey);
    } catch {}
    if (result.state === "rejected") {
      const rejectedFactor =
        result.status === 401 &&
        {
          "Account · totp-start": "Setup rejected. Check your current password or sign in again.",
          "Account · totp-replace":
            "Replacement rejected. Check your password and enter a fresh authenticator or recovery code.",
          "Account · totp-confirm":
            "Verification rejected. Check your authenticator and restart setup if five minutes have passed.",
        }[result.description];
      const message = error(rejectedFactor || statusText(result.status));
      notice.replaceChildren(message);
      if (recovered) {
        message.tabIndex = -1;
        message.focus();
      }
      return false;
    }
    const reload = button("Refresh results", null, refresh);
    const receipt = recovered && recoveredAccount(result.description, reload);
    if (receipt) notice.replaceChildren(receipt);
    else notice.replaceChildren(note("Confirmed · " + result.description), reload);
    if (recovered) reload.focus();
    return true;
  }
  let pending;
  try {
    pending = sessionStorage.getItem(pendingKey);
  } catch {}
  if (pending) outcome(pending);
  async function commit(payload, id = crypto.randomUUID()) {
    if (pending) throw Error("Check status on the main page before starting another operation.");
    try {
      sessionStorage.setItem(pendingKey, id);
    } catch {
      throw Error("Enable session storage for receipt recovery before continuing.");
    }
    pending = id;
    let response;
    try {
      response = await api({ ...payload, id, confirmed: true });
    } catch (e) {
      if (e.httpStatus === 422 || e.httpStatus === 409) {
        pending = null;
        try {
          sessionStorage.removeItem(pendingKey);
        } catch {}
        throw e;
      }
      outcome(id);
      return null;
    }
    if (!outcome(id, response)) {
      if (response.state === "rejected") {
        if (response.status === 401 && payload.action === "passkey-login")
          throw Error(
            "Check the email, choose its registered passkey and enter a fresh two-step code if required.",
          );
        if (response.status === 401 && payload.action === "passkey-enroll")
          throw Error("Check the password and enter a fresh two-step code if required.");
        if (response.status === 401 && payload.action === "passkey-confirm")
          throw Error("Registration failed. Start again and finish within two minutes.");
        if (response.status === 401 && payload.action === "login")
          throw Error(
            "Check your email and password. If you use an authenticator, enter a fresh code or one unused recovery code.",
          );
        if (response.status === 401 && payload.action.startsWith("totp-")) {
          const message =
            payload.action === "totp-confirm"
              ? "Check the six-digit code. If five minutes have passed, restart setup."
              : payload.action === "totp-replace"
                ? "Check your password and enter a fresh authenticator or recovery code."
                : "Check your current password or sign in again.";
          throw Object.assign(Error(message), { accountRejected: true });
        }
        if (response.status === 403 && payload.action === "totp-start")
          throw Error("Enrollment is unavailable. Your account may already have an authenticator.");
        assertResult(response);
      }
      return null;
    }
    return response;
  }
  async function write(route, body, params = {}) {
    if (!route) throw Error("This operation is not available.");
    return commit({ action: "call", route: route.id, body, params, archiveScope: info.archiveScope });
  }
  async function run(payload) {
    const result = await commit(payload);
    if (result) {
      if (payload.action === "change-password" && !result.sessionsRevoked) {
        await confirmChange(
          "Password changed",
          [
            note(
              "The service could not confirm session revocation. Sign in with your new password and revoke earlier sessions.",
            ),
          ],
          "Review sessions",
        );
      }
      // Keep the submitting form busy until the new session has finished
      // reading its catalogue. A follow-up action must see the new identity.
      const host = root.parentElement;
      const loaded = refresh();
      const target = host?.firstElementChild;
      await loaded;
      if (target?.isConnected) notify("Confirmed · " + result.description);
    }
  }
  // Self-service actions use the issuer's signed-in principal. They never
  // accept a target user ID, even when the account is an administrator.
  const accountCall = async (action, drawer) =>
    assertResult(await requestInOrder({ action, account: info.account.ref }, drawer));
  const accountWrite = (action, data = {}) =>
    inOrder(() => commit({ action, account: info.account.ref, ...data }));
  const dateTime = (value) => (value ? new Date(value).toLocaleString() : "—");
  function sessionReview(rows) {
    return [
      note(
        "This ends all " +
          rows.length +
          " active sessions, including the current one. Sign in again to continue.",
      ),
      ...rows.map((row) => keyValue("Started " + dateTime(row.createdAt), row.sessionId)),
    ];
  }
  function showRecoveryCodes(codes) {
    const list = el(
      "ul",
      { class: "adm-codes", "aria-label": "Recovery codes" },
      ...codes.map((value) => el("li", {}, value)),
    );
    const finish = primary("Finish", "check", () => dialog.close());
    finish.disabled = true;
    const acknowledgement = checkbox(
      "I saved the recovery codes",
      false,
      (checked) => (finish.disabled = !checked),
      true,
    );
    const dialog = modal(
      "Save recovery codes",
      stack(
        badge("Authenticator enabled"),
        note(
          "All sessions ended. Store these ten single-use codes in a password manager. They are shown only once.",
        ),
        list,
        acknowledgement,
      ),
      el("footer", {}, finish),
    );
    dialog.className = "adm adm-wide";
    const close = dialog.querySelector("header button");
    const guard = async (e) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (
        !finish.disabled ||
        (await confirmChange(
          "Leave without saving?",
          [
            note(
              "These codes cannot be displayed again. You will need your authenticator to sign in." +
                (info.account?.factorStatus
                  ? " Replace it in My account to generate new recovery codes."
                  : ""),
            ),
          ],
          "Close without codes",
        ))
      )
        dialog.close();
    };
    const warn = (e) => {
      if (finish.disabled) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", warn);
    dialog.addEventListener("cancel", guard);
    close.addEventListener("click", guard, true);
    dialog.addEventListener(
      "close",
      () => {
        window.removeEventListener("beforeunload", warn);
        list.replaceChildren();
        if (!signal.aborted) refresh();
      },
      { once: true },
    );
    acknowledgement.querySelector("input").focus();
  }
  function startEnrollment(security) {
    const replacing = !!security?.authenticatorEnabled;
    const password = secretField(),
      factor = secretField();
    const enrollment = form(
      replacing ? "Replace authenticator" : "Set up authenticator",
      [
        note(
          replacing
            ? "Your current authenticator stays active until you verify the new one. A recovery code used to start this setup is spent immediately."
            : "Enter your password to get a setup key. A new request replaces an unfinished setup.",
        ),
        label("Current password", password),
        ...(replacing ? [label("Authenticator or recovery code", factor)] : []),
      ],
      "Get setup key",
      async () => {
        const result = await accountWrite(replacing ? "totp-replace" : "totp-start", {
          password: password.value,
          code: factor.value,
        });
        password.value = factor.value = "";
        if (!result || signal.aborted) return;
        const key = el(
          "code",
          { class: "adm-setup-key", "aria-label": "Authenticator key" },
          result.oneTime.setupKey,
        );
        const code = textField("", {
          type: "password",
          inputmode: "numeric",
          pattern: "[0-9]{6}",
          maxlength: 6,
          required: "",
          autocomplete: "one-time-code",
        });
        const dialog = form(
          "Verify authenticator",
          [
            note(
              "Enter this key manually in your authenticator app. Choose time-based codes, six digits and a 30-second period. Verify within five minutes.",
            ),
            key,
            label("Six-digit code", code),
            note(
              replacing
                ? "Keep the previous authenticator until verification succeeds."
                : "Future sign-ins require an authenticator or recovery code. Store the recovery codes safely when they appear.",
            ),
          ],
          replacing ? "Review replacement" : "Review enrollment",
          async () => {
            const { sessions } = await accountCall("sessions");
            const expectedCodes = replacing ? (await accountCall("security")).codesRemaining : undefined;
            if (
              !(await confirmChange(
                replacing ? "Replace this authenticator" : "Enable two-step sign-in",
                [
                  ...(replacing
                    ? [
                        note(
                          "This replaces your current authenticator and invalidates all " +
                            expectedCodes +
                            " remaining recovery codes. You will receive ten new codes.",
                        ),
                      ]
                    : []),
                  ...sessionReview(sessions),
                ],
                replacing ? "Replace authenticator" : "Enable authenticator",
              ))
            )
              return false;
            const confirmation = await accountWrite("totp-confirm", {
              code: code.value,
              expectedCodes,
              sessions: sessions.map((r) => r.sessionId),
            });
            if (confirmation) showRecoveryCodes(confirmation.oneTime.recoveryCodes);
          },
          { rejectedField: code },
        );
        dialog.addEventListener(
          "close",
          () => {
            key.textContent = "";
            code.value = "";
          },
          { once: true },
        );
      },
      { rejectedField: replacing ? factor : password },
    );
    enrollment.addEventListener(
      "close",
      () => {
        password.value = factor.value = "";
      },
      { once: true },
    );
  }
  const supportsPasskeys =
    info.passkeyReady &&
    window.isSecureContext &&
    window.PublicKeyCredential &&
    PublicKeyCredential.parseCreationOptionsFromJSON &&
    PublicKeyCredential.parseRequestOptionsFromJSON &&
    PublicKeyCredential.prototype.toJSON;
  function passkey(user) {
    const register = !!user;
    const email = textField("", { type: "email", maxlength: 254, required: "", autocomplete: "username" });
    const password = secretField();
    const factor = textField("", { type: "password", maxlength: 64, autocomplete: "off" });
    const progress = el("p", { role: "status", class: "adm-passkey" });
    const dialog = form(
      register ? "Set up passkey" : "Sign in with passkey",
      [
        note(
          "Use your device or security key for " + design.name + ". Complete the prompt within two minutes.",
        ),
        ...(register
          ? [keyValue("Account", user.email), label("Current password", password)]
          : [label("Email", email)]),
        label("Authenticator or recovery code", factor),
        note("Leave blank if two-step sign-in is off."),
        progress,
      ],
      register ? "Review passkey" : "Use passkey",
      async () => {
        if (
          register &&
          !(await confirmChange(
            "Register a passkey",
            [
              keyValue("Account", user.email),
              note(
                "This service accepts one passkey per account. Confirming a new passkey replaces the previous one.",
              ),
            ],
            "Register passkey",
          ))
        )
          return false;
        const code = factor.value;
        const start = register
          ? accountWrite("passkey-enroll", { password: password.value, code })
          : inOrder(() => commit({ action: "passkey-start", email: email.value }));
        password.value = factor.value = "";
        email.readOnly = password.readOnly = factor.readOnly = true;
        progress.textContent = "Requesting a passkey challenge…";
        try {
          const challenge = await start;
          if (!challenge || signal.aborted) return;
          const { publicKey, flow } = challenge.oneTime;
          progress.textContent = "Follow the prompt on your device or security key.";
          let credential;
          try {
            const result = register
              ? await navigator.credentials.create({
                  publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(publicKey),
                  signal,
                })
              : await navigator.credentials.get({
                  publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(publicKey),
                  signal,
                });
            credential = result.toJSON();
          } catch {
            if (signal.aborted) return;
            throw Error(
              "Passkey verification did not finish. Check your device or try a different security key.",
            );
          }
          if (signal.aborted) return;
          progress.textContent = "Verifying the passkey…";
          const result = register
            ? await accountWrite("passkey-confirm", { flow, credential })
            : await inOrder(() => commit({ action: "passkey-login", flow, credential, code }));
          if (!result || signal.aborted) return;
          if (register) notify("Passkey registered.");
          else refresh();
        } finally {
          email.readOnly = password.readOnly = factor.readOnly = false;
          progress.textContent = "";
        }
      },
    );
    dialog.addEventListener(
      "close",
      () => {
        password.value = factor.value = "";
      },
      { once: true },
    );
  }
  function removePasskey() {
    const password = secretField();
    const factor = textField("", { type: "password", maxlength: 64, autocomplete: "off" });
    form(
      "Remove passkey",
      [
        note(
          "The service will clear any registered passkey and pending enrollment. This does not disable your authenticator.",
        ),
        label("Current password", password),
        label("Authenticator or recovery code", factor),
      ],
      "Review removal",
      async () => {
        const { sessions } = await accountCall("sessions");
        if (
          !(await confirmChange("Remove this account’s passkey", sessionReview(sessions), "Remove passkey"))
        )
          return false;
        const result = await accountWrite("passkey-remove", {
          password: password.value,
          code: factor.value,
          sessions: sessions.map((row) => row.sessionId),
        });
        if (result) {
          notify("Passkey cleared. Sign in again.");
          refresh();
        }
      },
    );
  }
  function manageSessions() {
    const loading = note("Loading the active sessions for this account…");
    const drawer = detail("Manage sessions", [loading]);
    const body = drawer.querySelector(".body");
    async function load() {
      try {
        const { sessions } = await accountCall("sessions", drawer);
        const { history } = await accountCall("login-history", drawer);
        const { devices } = await accountCall("devices", drawer);
        if (!drawer.open || signal.aborted) return;
        let writing = false;
        const run = async (title, details, verb, operation, data) => {
          if (writing) return;
          writing = true;
          try {
            if (!(await confirmChange(title, details, verb))) return;
            const result = await accountWrite(operation, data);
            drawer.close();
            if (result) {
              notify("Confirmed · " + result.description);
              refresh();
            }
          } catch (e) {
            body.prepend(error(e.message));
            body.firstChild.scrollIntoView({ block: "nearest" });
          } finally {
            writing = false;
          }
        };
        const signOut = button("Sign out everywhere", null, () =>
          run("End every session", sessionReview(sessions), "End all sessions", "logout-all", {
            sessions: sessions.map((r) => r.sessionId),
          }),
        );
        signOut.disabled = !sessions.length;
        body.replaceChildren(
          grid({
            title: "Active sessions",
            tool: signOut,
            items: sessions,
            search: false,
            columns: [
              { key: "sessionId", title: "Session", draw: (r) => copyId(r.sessionId) },
              { key: "lastActiveAt", title: "Last active", type: "timestamp", draw: (r) => dateTime(r.lastActiveAt) },
              {
                title: "Access",
                draw: (r) =>
                  button("End session", null, () =>
                    run(
                      "End one session",
                      [
                        keyValue("Session", r.sessionId),
                        keyValue("Started", dateTime(r.createdAt)),
                        keyValue("Expires", dateTime(r.expiresAt)),
                        note("If this is your current session, you will be signed out."),
                      ],
                      "End this session",
                      "end-session",
                      { sessionId: r.sessionId },
                    ),
                  ),
              },
            ],
            empty: "No active sessions.",
          }),
          grid({
            title: "Sign-in history",
            description: "Up to 100 recent sign-in events for this account.",
            items: history,
            columns: [{ key: "at", title: "Time", type: "timestamp", draw: (r) => dateTime(r.at) }, column("event", "Event")],
            empty: "No visible sign-in events.",
          }),
          grid({
            title: "Recognized devices",
            items: devices,
            search: false,
            columns: [
              { key: "deviceId", title: "Device", draw: (r) => copyId(r.deviceId) },
              { key: "expiresAt", title: "Expires", type: "timestamp", draw: (r) => dateTime(r.expiresAt) },
              {
                title: "Trust",
                draw: (r) =>
                  button("Forget device", null, () =>
                    run(
                      "Forget one device",
                      [
                        keyValue("Device", r.deviceId),
                        note(
                          "This removes the device from your recognized devices. Existing sessions continue.",
                        ),
                      ],
                      "Forget this device",
                      "forget-device",
                      { deviceId: r.deviceId },
                    ),
                  ),
              },
            ],
            empty: "No recognized devices.",
          }),
        );
      } catch (e) {
        if (drawer.open)
          body.replaceChildren(
            error(e.message),
            button("Retry", null, () => {
              body.replaceChildren(loading);
              load();
            }),
          );
      }
    }
    load();
  }
  function credentials(mode) {
    const seed = mode === "seed",
      password = secretField(),
      email = textField("", { type: "email", required: "", autocomplete: "off" });
    const codeValue = textField("", { type: "password", autocomplete: "off", maxlength: 64 });
    const contents = [
      note(
        seed
          ? "Creates the first administrator and system roles in an empty IAM database."
          : external
            ? "Sign in through " + external + "."
            : "Sign in to this project’s identity service.",
      ),
      label("Email", email),
      label("Password", password),
    ];
    if (!seed && (info.totp || design.runtime === "go" || info.issuerRuntime === "go"))
      contents.push(
        label("Authenticator or recovery code", codeValue),
        note("Leave blank if two-step sign-in is off."),
      );
    form(
      seed ? "Set up administrator" : "Sign in",
      contents,
      seed ? "Create administrator" : "Sign in",
      async () => {
        if (
          seed &&
          !(await confirmChange(
            "Initialize IAM",
            [
              note(
                "Create one administrator for " +
                  email.value +
                  " and install the saved role seed in " +
                  design.name +
                  "? Existing accounts prevent this operation.",
              ),
            ],
            "Create first administrator",
          ))
        )
          return false;
        // The sign-in form is available while the previous session's page
        // reads its archive settings. Submit once when that read settles.
        const payload = { action: mode, email: email.value, password: password.value, code: codeValue.value };
        await inOrder(() => run(payload));
      },
    );
  }
  function bearer() {
    const token = textField("", { type: "password", required: "", maxlength: 8192 });
    form(
      "Access token",
      [
        note(
          "Use a token issued for this API. It stays in this project session in memory. The API validates it on requests.",
        ),
        label("Bearer token", token),
      ],
      "Use token",
      async () => {
        await requestInOrder({ action: "bearer", token: token.value });
        if (!signal.aborted) refresh();
      },
    );
  }
  function changePassword(security) {
    const old = secretField(),
      next = secretField(),
      factor = secretField();
    const min = security?.minLength || 12;
    next.minLength = min;
    const dialog = form(
      "Change password",
      [
        label("Current password", old),
        label("New password", next),
        ...(security?.authenticatorEnabled ? [label("Authenticator or recovery code", factor)] : []),
        note("Use at least " + min + " characters. Sign in again after changing it."),
      ],
      security ? "Review password change" : "Change password",
      async () => {
        let sessions;
        if (security) {
          const reviewed = (await accountCall("sessions")).sessions;
          if (
            !(await confirmChange("Change password and sign out", sessionReview(reviewed), "Change password"))
          )
            return false;
          sessions = reviewed.map((r) => r.sessionId);
        }
        const payload = {
          action: "change-password",
          currentPassword: old.value,
          newPassword: next.value,
          code: factor.value,
          sessions,
        };
        return inOrder(() => run(payload));
      },
    );
    dialog.addEventListener(
      "close",
      () => {
        old.value = next.value = factor.value = "";
      },
      { once: true },
    );
  }
  const goto = (text, view) => button(text, null, () => go(view));
  const tools = group();
  const sessionControls = [];
  function sessionControl(name, action, message) {
    const control = button(name, null, async () => {
      if (control.disabled || signal.aborted) return;
      for (const item of sessionControls) item.disabled = true;
      control.setAttribute("aria-busy", "true");
      const progress = note(message);
      notice.append(progress);
      try {
        await inOrder(async () => {
          if (action !== "disconnect") return run({ action });
          await api({ action });
          if (!signal.aborted) refresh();
        });
      } catch (e) {
        onError(e);
      } finally {
        progress.remove();
        control.removeAttribute("aria-busy");
        if (!signal.aborted) for (const item of sessionControls) item.disabled = false;
      }
    });
    sessionControls.push(control);
    return control;
  }
  const authBlocked = local && dev;
  top.append(
    group(
      badge(host ? "Running" : "Stopped"),
      note(
        info.oidc ? "OpenID Connect" : external ? "External IAM" : iam ? "Built-in IAM" : dev ? "Development access" : "External identity",
      ),
    ),
    tools,
  );
  if (host && !authBlocked) {
    if (info.local)
      tools.append(
        button("My account", "actor", () => {
          const drawer = detail("My account", []);
          const body = drawer.querySelector(".body");
          async function loadAccount() {
            body.replaceChildren(el("p", { class: "adm-note", role: "status" }, "Loading your account…"));
            try {
              const profile = assertResult(await requestInOrder({ action: "me" }, drawer));
              const security = info.account?.factorStatus ? await accountCall("security", drawer) : null;
              if (signal.aborted || !drawer.open) return;
              const { user, permissions } = profile;
              const inspect = (info.iam || info.linked) && !info.membership?.invalid && !design.enterprise && !dev
                ? button("Check my access", "search", () => inspectSessionAccess({
                    service: design.name, userId: user.userId, detail, grid,
                    request: requestInOrder, signal, trigger: inspect,
                    onStale() {
                      if (!drawer.open) return;
                      drawer.querySelector(".body").replaceChildren(error("Reopen My account to verify your session."));
                      drawer.querySelector("footer button")?.focus();
                    },
                  }))
                : null;
              body.replaceWith(
                stack(
                  group(keyValue("Name", user.fullName), keyValue("Email", user.email)),
                  keyValue("User ID", user.userId),
                  info.account?.totp && !info.factorStatus
                    ? note(
                        "This issuer supports enrollment only. Upgrade the issuer before replacing an active authenticator.",
                      )
                    : null,
                  security?.authenticatorEnabled
                    ? note(
                        security.codesRemaining +
                          (security.codesRemaining === 1 ? " recovery code left" : " recovery codes left"),
                      )
                    : null,
                  group(
                    button("Change password", "secret", () => {
                      drawer.close();
                      changePassword(security);
                    }),
                    info.account
                      ? button("Manage sessions", "timeOnly", () => {
                          drawer.close();
                          manageSessions();
                        })
                      : null,
                    info.account?.totp
                      ? button(
                          security?.authenticatorEnabled ? "Replace authenticator" : "Set up authenticator",
                          "encrypted",
                          () => {
                            drawer.close();
                            startEnrollment(security);
                          },
                        )
                      : null,
                    supportsPasskeys
                      ? button(
                          security?.registeredKey ? "Replace passkey" : "Set up passkey",
                          "secret",
                          () => {
                            drawer.close();
                            passkey(user);
                          },
                        )
                      : null,
                    info.account?.passkey && (!security || security.registeredKey)
                      ? button("Remove passkey", null, () => {
                          drawer.close();
                          removePasskey();
                        })
                      : null,
                  ),
                  info.account?.passkey && !supportsPasskeys
                    ? note(
                        "To register a passkey, open the HTTPS console at the exact origin configured by your IAM service in a browser with WebAuthn JSON support.",
                      )
                    : null,
                  grid({
                    title: "Current permissions",
                    tool: inspect,
                    localState: {},
                    items: array(permissions).map((grant) => ({ grant })),
                    columns: [column("grant", "Signed grant")],
                    empty: "No grants on this token.",
                  }),
                ),
              );
            } catch (e) {
              if (!signal.aborted && drawer.open)
                body.replaceChildren(error(e.message), button("Retry", null, loadAccount));
            }
          }
          loadAccount();
        }),
        sessionControl("Refresh session", "refresh", "Refreshing session…"),
        sessionControl("Sign out", "logout", "Signing out…"),
      );
    else if (info.authenticated)
      tools.append(sessionControl("Disconnect token", "disconnect", "Disconnecting token…"));
    else if (!dev) {
      if (local) tools.append(primary("Sign in", null, () => credentials("login")));
      if (local && supportsPasskeys) tools.append(button("Sign in with passkey", "secret", () => passkey()));
      tools.append(button("Use token", null, bearer));
    }
  }
  tools.append(goto("Server", "server"));
  const deployment = ctx.workspace.deployment;
  const accountPage = view === "users" || view === "roles";
  const upgrade = info.nodeConsumerUpgrade || ((view === "users" || deployment) && info.nodeAccountUpgrade);
  if (accountPage && upgrade) {
    const instructions = deployment
      ? "Open Users & authentication in the main project to review the IAM upgrade. Changes to this service’s code affect every tenant."
      : info.nodeConsumerUpgrade
        ? "Check each session with a connected identity service. Review the middleware changes, then restart this service. Users and roles stay with the issuer."
        : "Upgrade session controls, authenticators, passkeys and temporary roles. The review checks for customized sources before writing. " +
          "Run npm install in the project after applying, then configure account policy in Environment.";
    main.append(
      panel(
        info.nodeConsumerUpgrade ? "Session verification" : "Account policy upgrade",
        "secret",
        deployment ? null : button("Review IAM upgrade", "terminal", () => ctx.review("upgrade-iam")),
        stack(note(instructions)),
      ),
    );
  }
  if (accountPage && iam && !info.authenticated && !(deployment && upgrade)) {
    const sqlPolicy = design.runtime === "node" && design.nodeDatabase !== "mongodb";
    const instructions = info.seedReady
      ? "New database? Create the first administrator once. For existing accounts, start the server and sign in."
      : deployment
        ? sqlPolicy
          ? "Enable account policy for this tenant, then return here to create its first administrator. The tenant’s signing settings are already in place."
          : "Check the signing settings for this deployment before setting up its administrator."
        : "Set AUTH_MODE to jwt and supply a signing secret of at least 32 bytes." +
          (sqlPolicy ? " Enable account policy for SQL IAM." : "") +
          " Restart the service after changing its environment.";
    main.append(
      panel(
        "Account setup",
        "actor",
        info.seedReady
          ? button("Set up administrator", "plus", () => credentials("seed"))
          : deployment
            ? sqlPolicy
              ? goto("Set account policy", "account-policy")
              : goto("Tenant settings", "tenants")
            : goto("Environment", "environment"),
        stack(note(instructions)),
      ),
    );
  }
  if (authBlocked)
    main.append(
      panel(
        "JWT required",
        "secret",
        goto("Environment", "environment"),
        stack(
          note(
            "Development access grants every permission. Switch to JWT and restart before administering IAM.",
          ),
        ),
      ),
    );
  const live = host && !authBlocked && (dev || info.authenticated);
  async function render() {
    if (view === "tenants") return tenants();
    if (view === "docs") return docs();
    if (view === "audit") return audit();
    if (view === "api") return tester();
    if (view === "users" || view === "roles") {
      const checking = providerPending(ctx);
      const profile = () => providerGuide(ctx);
      if (info.oidc) {
        main.append(panel("OpenID Connect", "secret", goto("Open environment", "environment"),
          stack(note("Your provider manages users and roles. Review the permissions this service accepts in Environment."),
            note(host ? "Use a provider access token issued for this API." : "Start this service to use a provider access token."),
            !deployment && !ctx.workspace.workspaceTarget
              ? button(checking ? "Check provider status" : "Check local profile", "secret", profile)
              : null)));
        return;
      }
      if (!iam) {
        const membership = info.membership;
        const owner = membership?.owner;
        const setup = !deployment && !ctx.workspace.workspaceTarget && !owner && !membership?.invalid && !external &&
          (design.runtime === "node" || design.enterprise)
          ? button(checking ? "Check provider status" : "Set up OpenID Connect", "secret", profile)
          : null;
        if (!design.enterprise && (!external || info.linked)) {
          const tool = info.linked
            ? button("Disconnect IAM", null, async () => {
                if (
                  await confirmChange(
                    "Disconnect identity service",
                    [
                      note(
                        "Stop using " +
                          external +
                          " for this console session. The identity service stays running.",
                      ),
                    ],
                    "Disconnect IAM",
                  )
                ) {
                  try {
                    await api({ action: "unlink", confirmed: true });
                    refresh();
                  } catch (e) {
                    onError(e);
                  }
                }
              })
            : info.issuers.length && host
              ? primary("Connect IAM", "secret", () => {
                  const matches = info.issuers;
                  let id = matches[0].id;
                  const select = picker(
                    "Identity service",
                    Object.fromEntries(
                      matches.map((i) => [
                        i.id,
                        i.name + " · " + (i.runtime === "go" ? "Go" : "Node.js") + " · " + i.address,
                      ]),
                    ),
                    id,
                    (v) => (id = v),
                  );
                  form(
                    "Connect IAM",
                    [
                      label("Identity service", select),
                      note(
                        "Sign-in, refresh and password changes will use this service for this console session. The consumer continues to authorize each API request.",
                      ),
                    ],
                    "Use IAM service",
                    async () => {
                      await api({ action: "link", issuer: id, confirmed: true });
                      refresh();
                    },
                  );
                })
              : button("Check again", null, refresh);
          if (info.authenticated) tool.disabled = true;
          main.append(
            panel(
              owner ? "Workspace IAM" : "Standalone IAM",
              "secret",
              tool,
              stack(
                note(
                  info.linked
                    ? "Connected to " +
                        (info.issuerRuntime === "go" ? "Go" : "Node.js") +
                        " IAM at " +
                        external +
                        "."
                    : info.linkedElsewhere
                      ? "Another open console manages this service’s identity connection. Disconnect it there before connecting here."
                      : owner
                        ? !host
                          ? "Start " + owner + " first, then start this service in the same console."
                          : info.issuers.length
                            ? "Connect to " + owner + " to sign in with your workspace account."
                            : "Check that " +
                              owner +
                              " is running. Use separate databases and matching JWT credentials, issuer, audience and tenant."
                        : !host
                          ? "Start the consumer and the identity service in this console."
                          : "Start a Node.js or Go IAM service with the consumer’s route permissions. Use separate databases and matching JWT credentials, issuer, audience and tenant. Enable account policy on the Node.js issuer.",
                ),
                info.reviewSetup?.needsSession
                  ? note("Assignments need account policy on the IAM service. Enable it there, restart and connect before signing in.")
                  : null,
                info.authenticated ? note("Sign out before changing the identity service.") : null,
              ),
            ),
          );
        }
        if (membership && !design.enterprise && (!external || info.linked)) {
          main.append(
            panel(
              "Account management",
              "actor",
              group(setup, ctx.openWorkspace
                ? button(owner ? "View IAM service" : "Open workspace", "layers", () =>
                    ctx.openWorkspace(owner),
                  )
                : goto("Service architecture", "services")),
              stack(
                note(
                  owner
                    ? "Manage administrators, users and roles in " + owner + "."
                    : membership.invalid
                      ? "Check this service in the workspace’s services.json before setting up IAM."
                      : "Use an external identity provider or choose Set up IAM in the workspace.",
                ),
                !ctx.openWorkspace
                  ? note("Open the workspace folder containing services.json to continue.")
                  : null,
              ),
            ),
          );
          return permissions();
        }
        const supported =
          !deployment &&
          !design.enterprise &&
          ["sqlite", "postgres", "mysql", "mongodb"].includes(
            design.runtime === "go" ? design.database : design.nodeDatabase,
          );
        main.append(
          panel(
            "Identity provider",
            "actor",
            group(setup, supported && !external
              ? primary("Add IAM", "plus", () => ctx.review("add-iam"))
              : goto("Environment", "environment")),
            stack(
              note(
                external
                  ? "Manage accounts and roles in the standalone IAM project at " + external + "."
                  : deployment
                    ? "Manage accounts in this tenant’s identity service. Choose where to host IAM in the main project."
                    : supported
                      ? "Add local users, roles and sessions through a staged source review."
                      : "This profile uses an external identity provider. Manage its directory and issuer settings separately.",
              ),
            ),
          ),
        );
        return permissions();
      }
      if (!live) return permissions();
    }
    if (!live) {
      main.append(
        panel(
          "Connect to the service",
          "db",
          goto("Server", "server"),
          stack(
            note(
              !host
                ? "Start the server to load saved records."
                : "Sign in or supply an access token with permission to read this module.",
            ),
          ),
        ),
      );
      return;
    }
    if (view === "reports") return reports();
    return records();
  }
  function permissions() {
    main.append(
      grid({
        title: "Permission registry",
        glyph: "secret",
        items: grants.map((grant) => ({ grant, resource: grant.split(":")[0] })),
        columns: [column("resource", "Resource"), column("grant", "Permission")],
      }),
    );
  }
  async function records() {
    const user = view === "users",
      role = view === "roles",
      managed = user || role;
    const m = managed ? modules.find((m) => m.name === view) : current;
    if (!m && requested.length) {
      main.append(
        panel(
          "Unknown module",
          "table",
          goto("All records", "records"),
          stack(note("Choose a single saved module. This link does not identify an available collection.")),
        ),
      );
      return;
    }
    if (!m) {
      main.append(
        panel(
          "No data modules",
          "table",
          goto("Schema", "schema"),
          stack(note("Create a module, generate its service and start the API.")),
        ),
      );
      return;
    }
    const title = user ? "Users" : role ? "Roles" : "Records";
    const singular = user ? "user" : role ? "role" : "record";
    const { recordWorkflow, taskFilter, taskWindow, reviewTimeline } = await import("./review-tasks.js");
    if (signal.aborted) return;
    const saved = ctx.workspace.design.modules.find((module) => module.name === m.name);
    const workflow = recordWorkflow(m, managed ? undefined : saved, info.reviewSetup);
    const id = m.idField,
      suffix = "/{" + id + "}";
    const granted = (permissions, scope) =>
      !!scope && array(permissions).some((v) => v === "*" || v === scope || v === scope.split(":")[0] + ":*");
    // The route catalog describes the service, not the signed-in account.
    // Check the current IAM session (including a connected issuer) to present
    // controls. Every operation still goes through the service's own checks.
    let allowed, canInspectRole = false, grantsForUser, reviewGrants, reviewSubject;
    if (local && info.authenticated) {
      const loading = note("Checking access…");
      main.append(loading);
      try {
        const access = await requestInOrder({
          action: "permitted-routes", ...((workflow.hasClaims || workflow.hasDeadlines) && { reviewModule: m.name }),
        });
        if (!Array.isArray(access.routes)) throw Error("Missing route permissions.");
        allowed = new Set(access.routes);
        if (workflow.hasClaims || workflow.hasDeadlines) reviewGrants = array(access.reviewGrants);
        reviewSubject = access.reviewSubject;
        canInspectRole = role && access.inspectRole === true;
        if (user && access.temporaryAccess && info.account) {
          const { userGrants } = await import("./temporary-access.js");
          grantsForUser = (row, record) => userGrants({
            row, record, access: access.temporaryAccess, account: info.account.ref,
            request: requestInOrder,
            // A fast submission can follow an assignment read before it settles.
            // Keep the write in that drawer's queue and recheck identity server-side.
            commit: payload => inOrder(() => {
              if (!record.open) throw Error("Reopen the user before submitting a request.");
              return commit(payload);
            }),
            signal,
          });
        }
        loading.remove();
      } catch {
        if (signal.aborted) return;
        loading.replaceWith(
          panel(
            title,
            "table",
            button("Retry", null, refresh),
            stack(error("Could not check your permissions. Refresh your session or sign in again.")),
          ),
        );
        return;
      }
      if (signal.aborted) return;
    }
    const permitted = (route) => (!allowed || allowed.has(route?.id) ? route : undefined);
    const editableRoute = (method, path = "") => {
      if (method !== "POST" && !info.nodeGuard) return;
      return permitted(routeOf(m, method, path));
    };
    const collection = routeOf(m, "GET"),
      list = permitted(collection),
      find = permitted(routeOf(m, "GET", suffix)),
      create = !managed && m.name.includes("/") && !m.recordParent ? undefined : editableRoute("POST"),
      update = editableRoute("PATCH", suffix);
    const params = (r) => ({ [id]: r[id] });
    const controls = group(managed ? null : modulePick());
    const sessions = user && modules.find((module) => module.name === "sessions");
    const sessionList = sessions && permitted(routeOf(sessions, "GET"));
    if (sessionList)
      controls.append(
        button("Sessions", "timeOnly", async () => {
          const archive = info.nodeGuard && permitted(routeOf(sessions, "PATCH", "/{sessionId}/archive"));
          try {
            const res = await get(sessionList, {}, { limit: "100" });
            if (signal.aborted) return;
            const active = (r) => !r.isArchived && !r.revokedAt && new Date(r.expiresAt) > new Date();
            const table = grid({
              title: "Refresh sessions",
              items: array(res.data),
              description:
                "Up to 100 recent sessions. Revocation prevents refresh. Issued access tokens may remain valid until expiry.",
              columns: [
                { key: "userId", title: "User ID", draw: (r) => copyId(r.userId) },
                column("expiresAt", "Expires", "timestamp"),
                {
                  title: "State",
                  draw: (r) => badge(active(r) ? "Active" : r.revokedAt ? "Revoked" : "Expired"),
                },
                ...(archive
                  ? [
                      {
                        title: "Actions",
                        draw: (r) =>
                          active(r)
                            ? button("Revoke", null, () => {
                                const reason = textField("", { required: "" });
                                form(
                                  "Revoke session",
                                  [
                                    keyValue("Session", r.sessionId),
                                    keyValue("User", r.userId),
                                    label("Reason", reason),
                                  ],
                                  "Revoke session",
                                  async () => {
                                    if (
                                      !(await confirmChange(
                                        "Revoke one session",
                                        [keyValue("Session", r.sessionId), keyValue("Reason", reason.value)],
                                        "Revoke access",
                                      ))
                                    )
                                      return false;
                                    const response = await write(
                                      archive,
                                      { version: r.version, reason: reason.value },
                                      { sessionId: r.sessionId },
                                    );
                                    drawer.close();
                                    if (response) refresh();
                                  },
                                );
                              })
                            : "—",
                      },
                    ]
                  : []),
              ],
              empty: "No sessions found.",
            });
            const drawer = detail("Account sessions", [table]);
          } catch (e) {
            onError(e);
          }
        }),
      );
    const content = el("div", { class: "adm-main" });
    main.append(content);
    const queues = managed ? [] : new URL(location.href).searchParams.getAll("queue");
    if (queues.length && (queues.length !== 1 || queues[0] !== "inbox" || requested.length !== 1 || !workflow.hasClaims)) {
      content.append(panel("Task inbox unavailable", "table", goto("All records", "records"),
        stack(note("Open a saved module with assigned reviewers or named decisions and choose Task inbox."))));
      return;
    }
    const inbox = queues.length === 1;
    const inboxKey = "inbox-" + info.archiveScope + "-" + m.name;
    const inTrash = row => m.softDelete && row.isArchived && Number.isSafeInteger(row.version) &&
      row.metadata?.kimepopTrash === row.version;
    const key = inbox ? "page-" + inboxKey : "page-" + m.name;
    const at = history.state?.[key];
    const page = Number.isSafeInteger(at) && at > 0 && at < 1000000 ? at : 1;
    const listData = async () => {
      if (!list) throw Error("This module has no list route.");
      const response = await get(list, {}, { page: String(page), limit: "50", includeArchived: "true" });
      return { items: array(response.data), meta: response.meta || {} };
    };
    async function editor(previous) {
      const existing = !!previous;
      const route = existing ? update : create;
      if (!route) throw Error("This action is not enabled for " + m.name + ".");
      if (previous?.isArchived || previous?.isSystem)
        throw Error("This record is no longer editable. Refresh the list.");
      const contents = [],
        getters = [],
        accountChanges = [],
        protectedInputs = [],
        data = {};
      const remember = (name, read) => getters.push(() => {
        const v = read();
        // PATCH only the changed record values. Re-submitting a generated
        // timestamp can normalize away its original sub-millisecond precision.
        if (v !== undefined && (managed || !existing || json(v) !== json(previous[name]))) data[name] = v;
        else delete data[name];
      });
      const add = (name, field, read = () => field.value, caption = name, hint) => {
        if (existing && managed) {
          const initial = read();
          accountChanges.push(() => read() !== initial);
        }
        const control = label(caption, field);
        if (hint) {
          const help = note(hint);
          help.id = "help-" + crypto.randomUUID();
          field.setAttribute("aria-describedby", help.id);
          contents.push(el("div", { class: "control" }, control, help));
        } else contents.push(control);
        remember(name, read);
      };
      if (existing) {
        contents.push(copyId(previous[id]), note("Saved version " + previous.version));
        data.version = previous.version;
      }
      let permissions, roles;
      if (role) {
        if (existing) contents.push(keyValue("Role name", previous.name));
        else {
          const name = textField("", { required: "", pattern: "[A-Za-z][A-Za-z0-9_.\\-]{0,62}" });
          add("name", name, () => name.value.trim(), "Role name");
        }
        add("description", textField(previous?.description), undefined, "Description");
        permissions = choices("Permissions", grants, previous?.permissions);
        contents.push(
          permissions.control,
          note(
            "Changes affect newly issued access tokens. Older Node.js services may cache role grants for 30 seconds.",
          ),
        );
      } else if (user) {
        add("email", textField(previous?.email, { type: "email", required: "" }), undefined, "Email");
        add("fullName", textField(previous?.fullName, { required: "" }), undefined, "Full name");
        if (!existing) {
          const password = secretField();
          password.minLength = 12;
          add("password", password, undefined, "Password");
        }
        const catalogue = modules.find((m) => m.name === "roles");
        const roleList = catalogue && permitted(routeOf(catalogue, "GET"));
        if (roleList) {
          const roleNames = [];
          for (let page = 1; ; page++) {
            const loaded = await get(roleList, {}, { page: String(page), limit: "100" });
            if (signal.aborted) return;
            roleNames.push(...array(loaded.data).map((r) => r.name));
            if (!loaded.meta?.hasNext) break;
            if (page >= 100)
              throw Error(
                "More than 10,000 roles. Narrow the service catalogue before changing assignments.",
              );
          }
          roles = choices("Roles", roleNames, previous?.roles);
          contents.push(roles.control);
        } else {
          contents.push(
            note(
              existing
                ? "You cannot view the role directory. Existing roles will stay assigned."
                : "You cannot view the role directory. The new account will start without roles.",
            ),
          );
        }
        permissions = choices("Direct permissions", grants, previous?.directPermissions);
        contents.push(permissions.control);
      } else {
        if (!existing && m.recordParent) {
          const { module, field } = m.recordParent;
          const parent = available.find((item) => item.name === module);
          const list = parent && permitted(routeOf(parent, "GET"));
          const title = "Parent " + module;
          const manual = textField("", { required: "", maxlength: 200 });
          let choices = [],
            reason = "Parent records are unavailable to this account.";
          if (list) {
            try {
              const response = await get(list, {}, { limit: "100" });
              const rows = array(response.data);
              const ids = rows.map((r) => r[parent.idField]);
              const publicLabel = referenceLabels(parent);
              choices = rows.flatMap((row, i) => {
                const id = ids[i];
                if (
                  row.isArchived ||
                  typeof id !== "string" ||
                  !/^[a-z0-9][a-z0-9_.@:-]{0,199}$/i.test(id) ||
                  ids.indexOf(id) !== ids.lastIndexOf(id)
                )
                  return [];
                const label = publicLabel(row);
                return [[id, label ? label + " · " + id : id]];
              });
              reason = "No active parent records found.";
              if (response.meta?.hasNext)
                contents.push(note("Showing the first 100 parents. Enter a known ID for another record."));
            } catch {
              reason = "Could not load parent records.";
            }
            if (signal.aborted) return;
          }
          const readId = () => {
            const id = manual.value.trim();
            if (!/^[a-z0-9][a-z0-9_.@:-]{0,199}$/i.test(id))
              throw Object.assign(Error("Check the parent " + module + " ID."), { invalidControl: manual });
            return id;
          };
          if (choices.length) {
            let selected = "";
            const direct = label(title + " ID", manual);
            direct.hidden = manual.disabled = true;
            const options = Object.fromEntries([["", "Choose"], ...choices, ["_", "Enter a known ID"]]);
            const select = picker(title, options, "", (value) => {
              selected = value;
              direct.hidden = manual.disabled = value !== "_";
              // The picker and the manual ID edit the same parent. Clear
              // only a validation error bound to one of these two controls.
              select.dispatchEvent(new Event("input"));
              manual.dispatchEvent(new Event("input"));
              if (!manual.disabled) manual.focus();
            });
            add(
              field,
              select,
              () => {
                if (!selected)
                  throw Object.assign(Error("Choose a parent " + module + "."), { invalidControl: select });
                return selected === "_" ? readId() : selected;
              },
              title,
            );
            contents.push(direct);
          } else add(field, manual, readId, title + " ID", reason + " Enter a known ID.");
        }
        for (const f of m.fields) {
          if (
            (existing && f.options?.updatable === false) ||
            ["sequence", "file", "image", "document"].includes(f.type)
          )
            continue;
          const prior = previous?.[f.name];
          if (typeof f.arg === "string" && f.arg && (f.type === "ref" || (f.type === "polymorphicRef" && !f.array))) {
            const link = referenceControl(f, prior, { available, permitted, routeOf, get, signal });
            contents.push(link.row);
            remember(f.name, link.read);
          } else if (f.type === "boolean" && !f.array) {
            let val = prior == null ? "" : String(prior);
            const select = picker(
              f.name,
              { "": "Use default", true: "True", false: "False" },
              val,
              (v) => (val = v),
            );
            add(f.name, select, () => (val === "" ? undefined : val === "true"));
          } else if (f.type === "enum" && !f.array) {
            let val = prior ?? "";
            const select = choose(f.name, f.arg.split(","), val, (v) => (val = v));
            add(f.name, select, () => val || undefined);
          } else {
            const complex =
              f.array ||
              [
                "object",
                "json",
                "address",
                "money",
                "quantity",
                "dateRange",
                "geometry",
                "coordinates",
                "localizedText",
                "actor",
                "attachment",
                "polymorphicRef",
              ].includes(f.type);
            const control = complex
              ? multiline(prior == null ? "" : json(prior), { placeholder: f.array ? "[]" : "{}" })
              : textField(prior, { maxlength: f.options?.maxLength || 65535 });
            // A default fills an omitted field on POST. Clearing an existing
            // required value on PATCH must never rerun that generator.
            const generated = !existing && f.options?.dynamicDefault;
            if (f.required && (existing || (!generated && f.options?.default === undefined)))
              control.required = true;
            const read = () => {
              if (!control.value) return existing && prior != null ? null : undefined;
              if (complex) {
                try {
                  return JSON.parse(control.value);
                } catch {
                  throw Error("Check the JSON for " + f.name + ".");
                }
              }
              if (["number", "integer"].includes(f.type)) {
                const n = Number(control.value);
                if (!Number.isFinite(n) || (f.type === "integer" && !Number.isSafeInteger(n)))
                  throw Error("Check " + f.name + ".");
                return n;
              }
              return control.value;
            };
            add(f.name, control, read, f.name, generated && "If left blank · " + defaultLabels[generated]);
          }
        }
        const writable = protectedWriteFields(m, route);
        if (writable.length) {
          const description = note(
            existing
              ? "Saved values stay hidden. Leave these fields blank to keep them."
              : "These fields stay hidden after saving.",
          );
          if (writable.some((f) => f.type === "secret"))
            description.textContent += " Secrets require 12–1,024 bytes.";
          if (writable.some((f) => f.classified))
            description.textContent += " Restricted fields need separate permission to change.";
          description.id = "protected-" + crypto.randomUUID();
          contents.push(description);
          for (const f of writable) {
            const required = !existing && f.required;
            const control = textField("", {
              type: "password",
              autocomplete: "off",
              maxlength: f.type === "secret" ? 1024 : 65535,
              placeholder: existing ? "Keep saved value" : required ? "Required" : "Optional",
              "aria-describedby": description.id,
            });
            control.required = required;
            if (f.type === "secret") {
              control.addEventListener("input", () => {
                const size = new TextEncoder().encode(control.value).length;
                control.setCustomValidity(
                  size && (size < 12 || size > 1024) ? "Enter a secret between 12 and 1,024 bytes." : "",
                );
              });
            }
            protectedInputs.push({ name: f.name, control });
            contents.push(label(f.name, control));
          }
        }
      }
      const verb = (existing ? "Save " : "Create ") + singular;
      const dialog = form(
        (existing ? "Edit " : "Add ") + singular,
        contents,
        verb,
        async () => {
          getters.forEach((fn) => fn());
          if (role || user) {
            data[role ? "permissions" : "directPermissions"] = permissions.values();
            // Omit a hidden assignment on PATCH. An empty array would remove
            // the existing roles from an otherwise unrelated account edit.
            if (roles) data.roles = roles.values();
            else if (user && !existing) data.roles = [];
            const details = [
              keyValue(role ? "Role" : "Account", role ? data.name || previous.name : data.email),
              ...(existing
                ? [
                    keyValue(role ? "Role ID" : "User ID", previous[id]),
                    keyValue("Saved version", data.version),
                  ]
                : []),
              role ? keyValue("Description", data.description) : keyValue("Full name", data.fullName),
            ];
            const action = reviewAccess(details, role, existing, data, permissions, roles);
            if (
              !(await confirmChange(
                role ? "Review permission grants" : "Review account access",
                details,
                action,
                "Cancel",
                details.length > 6,
              ))
            )
              return false;
          }
          const replacements = protectedInputs.filter(({ control }) => control.value);
          if (existing && !managed && !replacements.length && Object.keys(data).length === 1)
            throw Error("Change at least one field before saving.");
          if (
            existing &&
            replacements.length &&
            !(await confirmChange(
              "Replace protected values",
              [
                keyValue("Module", m.name),
                keyValue("Record ID", previous[id]),
                keyValue("Saved version", previous.version),
                keyValue(
                  "Fields to replace (" + replacements.length + ")",
                  replacements.map((f) => f.name).join(", "),
                ),
                note("This replaces the saved values. Other edits in this form will also be saved."),
              ],
              "Replace values",
            ))
          )
            return false;
          // Keep write-only values out of reusable form data and receipts.
          const result = await write(
            route,
            {
              ...data,
              ...Object.fromEntries(replacements.map(({ name, control }) => [name, control.value])),
            },
            existing ? params(previous) : {},
          );
          if (result) {
            notify("Saved " + singular);
            refresh();
          }
        },
        {
          drawer: managed || contents.length > 5,
          changed: existing && managed
            ? () => accountChanges.some((changed) => changed()) || permissions.changed() || !!roles?.changed()
            : undefined,
        },
      );
      dialog.addEventListener(
        "close",
        () => {
          for (const { control } of protectedInputs) control.value = "";
        },
        { once: true },
      );
    }
    async function load(r) {
      // Archived records are intentionally absent from standard single-record
      // reads. Recheck the authorized list page, preserving the selected identity.
      const row = r.isArchived
        ? (await listData()).items.find((item) => item[id] === r[id] && item.isArchived)
        : (await get(find, params(r))).data;
      if (!row || row[id] !== r[id]) throw Error("Record identity changed. Refresh the list.");
      if (inbox || workflow.hasDelegation || workflow.hasDecisions) {
        await workflow.identify(row, reviewSubject, design.runtime === "go");
        if (inbox && row.version !== r.version)
          throw Error("This task changed. Refresh the inbox to review its current assignment.");
      }
      return row;
    }
    function reviewHistory(route, row) {
      const body = el("div", { class: "adm-main" });
      const drawer = detail("Review history", [
        copyId(row[id]),
        note("Review and status changes among the latest 100 visible service events for this record."),
        body,
      ]);
      const loadEvents = async () => {
        body.replaceChildren(note("Reading review events…"));
        try {
          const result = await get(route, params(row));
          if (signal.aborted || !drawer.open) return;
          if (!Array.isArray(result.data)) throw Error("The service returned an unsupported history format.");
          body.replaceChildren(grid({
            title: "Review events", localState: {}, items: reviewTimeline(result.data),
            columns: [column("at", "Time", "timestamp"), column("step", "Action"), column("version", "Version")],
            empty: "No review or status changes appear in the visible history.",
          }));
        } catch (e) {
          if (!signal.aborted && drawer.open) body.replaceChildren(error(e.message), button("Retry", null, loadEvents));
        }
      };
      loadEvents();
    }
    function inspect(row) {
      const task = workflow.task(row);
      const late = workflow.overdue(row);
      const record = detail(m.name + " · " + row[id], [
        copyId(row[id]), late ? keyValue("Deadline", late) : null,
        inTrash(row) ? keyValue("Status", "In trash") : null,
        task ? keyValue("Review task", task) : null, task ? workflow.setupNotice(row) : null,
        workflow.feedback(row),
        task && workflow.hasClaims
          ? el("details", { class: "adm-event" }, el("summary", {}, "Record data", icon("down")), code(row))
          : code(row),
      ]);
      const tools = record.querySelector("footer");
      const historyRoute = workflow.hasClaims && !row.isArchived && allowed && permitted(routeOf(m, "GET", suffix + "/audit"));
      if (historyRoute) tools.prepend(button("Review history", "book", event => {
        // WebKit does not focus a button on pointer activation. Establish
        // the native dialog's return target before opening history.
        event.currentTarget.focus({ preventScroll: true });
        reviewHistory(historyRoute, row);
      }));
      if (grantsForUser && !row.isArchived && row.status === "active") grantsForUser(row, record);
      // Keep the existing route and policy checks. A directory decision targets
      // one saved identity, even when several accounts have the same name.
      const directoryAction = (verb, operation, effect, nextStatus) => {
        const target = editableRoute(operation ? "PATCH" : "DELETE", suffix + operation);
        const title = verb + " " + singular + (operation ? "" : " permanently");
        tools.prepend(button(title, null, (event) => {
          event.currentTarget.focus({ preventScroll: true });
          const reason = operation !== "/restore" && textField("", { required: "", autocomplete: "off" });
          form(title, [
            keyValue(user ? "User" : "Role", user ? row.fullName : row.name),
            keyValue(user ? "User ID" : "Role ID", row[id]),
            keyValue("Saved version", row.version),
            ...(nextStatus ? [keyValue("Status", row.status + " → " + nextStatus)] : []),
            note(effect),
            ...(reason ? [label("Reason", reason)] : []),
          ], verb + " 1 " + singular + (operation ? "" : " permanently"), async () => {
            if (reason && !reason.value.trim())
              throw Object.assign(Error("Enter a reason for this change."), { invalidControl: reason });
            const result = await write(target, {
              version: row.version,
              ...(nextStatus ? { status: nextStatus } : {}),
              ...(reason ? { reason: reason.value.trim() } : {}),
            }, params(row));
            record.close();
            if (result) refresh();
          });
        }));
      };
      const transition = async (operation, verb, method = "PATCH", trash = false) => {
        const target = editableRoute(method, suffix + operation);
        const reason = textField("", { required: "" });
        const contents = [keyValue("Record", row[id]), keyValue("Version", row.version)];
        if (trash)
          contents.push(note("Move 1 " + m.name + " record out of active results. Restore it from Records with restore access. Archive restrictions still apply."));
        if (operation === "/restore" && inTrash(row))
          contents.push(note("Return 1 " + m.name + " record to active results with the same ID and saved values."));
        if (operation !== "/restore") contents.push(label("Reason", reason));
        if (method === "DELETE")
          contents.push(note("This permanently deletes one record. Use a backup for recovery."));
        form(verb, contents, verb, async () => {
          if (operation !== "/restore" && !reason.value.trim()) throw Error("A reason is required.");
          const result = await write(
            target,
            { version: row.version, ...(trash ? { trashReason: reason.value.trim() } : reason.value ? { reason: reason.value } : {}) },
            params(row),
          );
          record.close();
          if (result) refresh();
        });
      };
      for (const [op, verb, method] of [
        [
          row.isArchived ? "/restore" : "/archive",
          row.isArchived ? (inTrash(row) ? "Restore from trash" : "Restore record") : "Archive record",
          "PATCH",
        ],
        ["", "Delete permanently", "DELETE"],
      ]) {
        if (row.isSystem || held(row) || !editableRoute(method, suffix + op)) continue;
        if (!managed)
          tools.prepend(button(verb, null, () => transition(op, verb, method)));
        else if (method === "DELETE")
          directoryAction("Delete", op, "This permanently deletes the role. Check its assignments first. Recovery requires a backup.");
        else if (row.isArchived)
          directoryAction("Restore", op, user
            ? "This account becomes active again. Review the saved roles and direct permissions before restoring access."
            : "Accounts still assigned this role can receive its saved permissions again.");
        else
          directoryAction("Archive", op, user
            ? "This account can no longer sign in. You can restore it from Users."
            : "This role stops granting permissions. Accounts can still receive access from other roles and direct grants.");
      }
      if (m.softDelete && !row.isArchived && !row.isSystem && !held(row) && editableRoute("PATCH", suffix + "/archive"))
        tools.prepend(button("Move to trash", null, () => transition("/archive", "Move to trash", "PATCH", true)));
      const status = editableRoute("PATCH", suffix + "/status");
      const caption = !row.isArchived && status && workflow.command(row, reviewGrants);
      if (user && caption === "Change status" && ["active", "suspended"].includes(row.status) &&
          m.statuses.every(state => ["active", "suspended", "archived"].includes(state))) {
        if (row.status === "active")
          directoryAction("Suspend", "/status", "This user can no longer sign in. Their roles and direct permissions stay assigned.", "suspended");
        else
          directoryAction("Reinstate", "/status", "This user can sign in again with their saved roles and direct permissions.", "active");
      } else if (caption) {
        const change = button(caption, null, () => workflow.decide({
          row, form, confirmChange, keyValue, grants: reviewGrants, inbox,
          stale() {
            record.close();
            onError(Error("This assignment changed or expired. Refresh the inbox before reviewing."));
          },
          save: (body) => write(status, body, params(row)),
          finish(message) {
            record.close();
            if (signal.aborted) return;
            if (message) {
              // A full refresh swaps the console root synchronously. Never
              // move focus to a subsequent page or a different record.
              const host = root.parentElement;
              const loaded = refresh();
              const target = host?.firstElementChild;
              Promise.resolve(loaded).then(() => {
                if (!target?.isConnected) return;
                const kept = Array.from(target.querySelectorAll("tr[data-return-key]"))
                  .find((item) => item.dataset.returnKey === row[id]);
                const filter = target.querySelector(".adm-task-filter");
                notify(message + (tasksOnly && !kept && filter ? " No longer in this list." : ""));
                if (document.activeElement === document.body) {
                  const view = kept?.querySelector('button[aria-label="View record"]');
                  if (view) view.focus();
                  else if (filter) focusChoice(filter);
                }
              });
            } else requestAnimationFrame(() => notice.querySelector("button")?.focus());
          },
        }), task ? "primary" : "");
        if (task) record.querySelector(".body .adm-value").after(change);
        else tools.prepend(change);
      }
    }
    const open = async (r, fn) => {
      try {
        const loaded = await load(r);
        if (!signal.aborted) await fn(loaded);
      } catch (e) {
        onError(e);
      }
    };
    if (create && !inbox) {
      const add = primary("Add " + singular, "plus", async () => {
        add.disabled = true;
        try {
          await editor();
        } catch (e) {
          onError(e);
        } finally {
          add.disabled = false;
        }
      });
      controls.append(add);
    }
    if (!list) {
      const message = collection
        ? "Your account cannot view this list."
        : "List access is disabled for this module.";
      main.append(panel(title, "table", controls, stack(note(message))));
      return;
    }
    const prerequisite = inbox && workflow.inboxHelp(reviewSubject, reviewGrants);
    const loading = note(inbox ? "Checking assigned reviews…" : "Loading " + m.name + "…");
    loading.setAttribute("role", "status");
    content.replaceChildren(stack(loading));
    const { items, meta } = !inbox ? await listData() : prerequisite ? { items: [], meta: {} } :
      await taskWindow(n => get(list, {}, { page: String(n), limit: "50" }), page, id, signal);
    if (inbox) await Promise.all(items.map(r => workflow.identify(r, reviewSubject, design.runtime === "go")));
    const held = (r) => workflow.hasTasks && workflow.held(r);
    const filterKey = "tasks-" + scope + "-" + m.name;
    const availableViews = workflow.hasTasks || workflow.hasDeadlines;
    let tasksOnly = inbox ? "inbox" : workflow.hasDeadlines && history.state?.[filterKey] === "overdue" ? "overdue" :
      workflow.hasTasks && history.state?.[filterKey] === true;
    for (const r of items) {
      if (inbox) {
        const task = workflow.inboxItem(r, reviewGrants);
        if (task) Object.assign(r, { _next: task.next, _step: task.to, _ref: task.reference, _expires: task.expires });
      }
      r._task = workflow.task(r);
      r._late = workflow.overdue(r);
      r._displayState = [inTrash(r) ? "In trash" : r.isArchived ? "Archived" : r.status || "Active", r._late, r._task].filter(Boolean).join(" · ");
    }
    if (signal.aborted) return;
    const cols = role
      ? [
          column("name", "Role"),
          column("description", "Description"),
          {
            key: "permissions",
            title: "Grants",
            sortValue: (r) => r.permissions?.includes("*") ? Infinity : array(r.permissions).length,
            draw: (r) => badge(r.permissions?.includes("*") ? "All" : String(array(r.permissions).length)),
          },
        ]
      : user
        ? [
            column("fullName", "Name"),
            column("email", "Email"),
            { key: "roles", title: "Roles", draw: (r) => array(r.roles).join(", ") || "—" },
          ]
        : [
            { key: id, title: "Record ID", draw: (r) => copyId(r[id]) },
            ...m.fields.slice(0, 3).map((f) => column(f.name, f.name, f.array ? undefined : f.type)),
          ];
    cols.push({ key: "_displayState", title: "Status", draw: (r) =>
      r._task || r._late ? el("div", { class: "adm-task" }, badge(r.status),
        r._late ? note(r._late) : null, r._task ? note(r._task) : null) : badge(r._displayState),
    });
    if (inbox) cols.splice(1, cols.length - 1, column("_next", "Next step"), column("_step", "Review for"),
      column("_ref", "Request"), column("_expires", "Expires · UTC", "timestamp"));
    if (find)
      cols.push({
        title: "Actions",
        draw: (r) =>
          group(
            r._task
              ? button("View record", null, () => open(r, inspect), "adm-task-open")
              : action("View " + singular, "book", () => open(r, inspect)),
            !inbox && update && !r.isArchived && !r.isSystem && !held(r)
              ? action("Edit " + singular, "pen", () => open(r, editor))
              : null,
          ),
      });
    const archiveRoute = editableRoute("PATCH", suffix + "/archive");
    const prior = archiveLog.read();
    if (!managed && prior?.module === m.name)
      controls.append(
        button("Last archive results", "book", () => {
          const batch = archiveLog.read();
          if (batch?.module === m.name) archiveResults(batch);
          else notify("Results are unavailable for this session.");
        }),
      );
    const eligible = (r) =>
      !r.isArchived &&
      !held(r) &&
      !r.isSystem &&
      typeof r[id] === "string" &&
      /^[a-z0-9][a-z0-9_.@:-]{0,199}$/i.test(r[id]) &&
      Number.isSafeInteger(r.version) &&
      items.filter((other) => other[id] === r[id]).length === 1;
    async function exclusion(record) {
      if (signal.aborted) return "The record list changed.";
      try {
        const response = await api({
          action: "call",
          route: find.id,
          params: params(record),
          archiveScope: info.archiveScope,
        });
        if (response.status === 404) return "Missing, archived or inaccessible.";
        if (response.status !== 200) return "Read failed · " + statusText(response.status);
        const latest = response.body?.data;
        if (latest?.[id] !== record[id]) return "Record identity changed.";
        if (latest.isSystem || latest.isArchived) return "Protected or archived record.";
        if (latest.version !== record.version) return "Version changed. Refresh and review again.";
        return "";
      } catch {
        return "Could not verify this record. Reload and check your session.";
      }
    }
    function reviewArchive(rows) {
      const reason = textField("", { required: "" });
      const progress = el(
        "p",
        { class: "adm-note", role: "status" },
        "Versions are checked before review and again when you archive.",
      );
      const preview = el("div", { class: "adm-archive-preview" });
      const describe = (exclusions = []) =>
        preview.replaceChildren(
          ...rows.map((r, i) =>
            keyValue(
              r.name || m.name,
              r[id] + " · v" + r.version + (exclusions[i] ? " · " + exclusions[i] : ""),
            ),
          ),
        );
      describe();
      form(
        "Archive selected records",
        [preview, label("Reason", reason), progress],
        "Review archive",
        async () => {
          const finalReason = reason.value.trim();
          if (!finalReason) throw Error("Provide a reason for the archive.");
          if (pending) throw Error("Check the prior request status before starting an archive.");
          reason.readOnly = true;
          try {
            const exclusions = [];
            for (const record of rows) {
              progress.textContent = "Checking " + (exclusions.length + 1) + " / " + rows.length;
              exclusions.push(await exclusion(record));
            }
            describe(exclusions);
            const count = exclusions.filter((message) => !message).length;
            progress.textContent = count + " eligible · " + (rows.length - count) + " excluded";
            if (!count) throw Error("No eligible records. Reload the list before selecting again.");
            if (
              !(await confirmChange(
                "Review " + rows.length + (rows.length === 1 ? " record" : " records"),
                [
                  group(badge(count + " eligible"), badge(rows.length - count + " excluded")),
                  ...rows.map((r, i) =>
                    keyValue(
                      r.name || m.name,
                      r[id] +
                        " · " +
                        (exclusions[i] ? "Excluded · " + exclusions[i] : "Eligible · v" + r.version),
                    ),
                  ),
                  keyValue("Reason", finalReason),
                  note("Each write checks access and the selected version. Changed records will be skipped."),
                ],
                "Archive " + count + (count === 1 ? " record" : " records"),
              ))
            )
              return false;
            const batch = {
              module: m.name,
              entries: rows.map((r, i) => ({
                id: r[id],
                state: "skipped",
                detail: exclusions[i] || "Stopped before submission.",
              })),
            };
            if (!archiveLog.save(batch)) throw Error("Enable session storage before archiving.");
            let saved = true;
            for (const [i, r] of rows.entries()) {
              if (exclusions[i]) continue;
              const entry = batch.entries[i];
              progress.textContent = "Processing " + (i + 1) + " / " + rows.length;
              if (pending || signal.aborted || !saved) {
                if (pending) entry.detail = "Skipped while an earlier outcome is unknown.";
                continue;
              }
              const issue = await exclusion(r);
              if (issue || signal.aborted || pending) {
                entry.detail = issue || "Stopped before submission.";
                saved = archiveLog.save(batch);
                continue;
              }
              entry.attempt = crypto.randomUUID();
              Object.assign(entry, archiveOutcome());
              if (!archiveLog.save(batch)) {
                Object.assign(entry, { state: "skipped", detail: "Could not retain a receipt." });
                delete entry.attempt;
                saved = false;
                continue;
              }
              try {
                const result = await commit(
                  {
                    action: "call",
                    route: archiveRoute.id,
                    body: { version: r.version, reason: finalReason },
                    params: params(r),
                    archiveScope: info.archiveScope,
                  },
                  entry.attempt,
                );
                Object.assign(entry, archiveOutcome(result));
              } catch (e) {
                const rejection = archiveLog.read()?.entries[i];
                if (rejection?.attempt === entry.attempt && rejection.state !== "unknown")
                  Object.assign(entry, rejection);
                else if (!pending) {
                  entry.state = "failed";
                  entry.detail = "Request blocked. Reload and verify project access.";
                }
              }
              saved = archiveLog.save(batch);
            }
            saved = archiveLog.save(batch);
            const result = archiveResults(batch, finalReason, saved);
            result.addEventListener("close", refresh, { once: true });
          } finally {
            reason.readOnly = false;
          }
        },
        { drawer: rows.length > 4 },
      );
    }
    const bulk =
      !managed && archiveRoute && find && info.nodeGuard && items.some(eligible)
        ? {
            verb: "Archive selected",
            eligible,
            itemId: (r) => r[id],
            run: reviewArchive,
            blocked: pending ? "Check status and refresh results before archiving." : null,
          }
        : null;
    let roleMatrix, table;
    content.replaceChildren();
    const showTable = () => grid({
      title: inbox ? "Task inbox" : title,
      bulk: tasksOnly ? null : bulk,
      glyph: managed ? "actor" : "table",
      tool: controls,
      key: inbox ? inboxKey : m.name,
      items: inbox ? items.filter(r => r._next) : tasksOnly === "overdue" ? items.filter(r => r._late) :
        tasksOnly ? items.filter((r) => r._task) : items,
      returnKey: availableViews ? (r) => r[id] : undefined,
      columns: cols,
      onRows: role ? drawMatrix : undefined,
      description: inbox ? prerequisite ? null :
        (workflow.hasDecisions ? "Your decisions, corrections and pending requests in " :
          "Your review steps and pending requests in ") + m.name + ". " +
        (page > 1 || meta.hasNext ? "Search and sort this batch of up to 200 visible records. " : "") +
        "The service checks access and expiry again when you act."
        : tasksOnly === "overdue"
        ? "Past a visible deadline on this page, using your device clock. The service checks the final time and access."
        : tasksOnly
        ? "Records on this page with a human review step. The service checks who can decide."
        : meta.hasNext || page > 1 ? "Search and sorting apply to this page of 50 records." : null,
      empty: inbox ? prerequisite || (page > 1 || meta.hasNext
        ? "No tasks for you in this batch. Try another batch or choose Review tasks."
        : "No tasks for you in this module. Choose Review tasks to check other visible reviews.")
        : tasksOnly === "overdue" ? "No overdue records on this page. Choose All records to see other statuses."
        : tasksOnly ? "No review tasks on this page. Choose All records to see other statuses."
        : "No " + title.toLowerCase() + " yet.",
    });
    function refreshQueue() {
      const host = root.parentElement;
      const loaded = refresh();
      const target = host?.firstElementChild;
      Promise.resolve(loaded).then(() => {
        if (target?.isConnected && document.activeElement === document.body) {
          const filter = target.querySelector(".adm-task-filter");
          if (filter) focusChoice(filter);
        }
      });
    }
    if (availableViews) {
      const filter = taskFilter(tasksOnly, (mode) => {
        if (table.querySelector(".adm-bulk:not([hidden])")) notify("Selection cleared after filtering.");
        tasksOnly = mode;
        if (inbox || mode === "inbox") {
          const url = new URL(location.href);
          url.searchParams.set("module", m.name);
          if (mode === "inbox") url.searchParams.set("queue", "inbox");
          else url.searchParams.delete("queue");
          history.replaceState({ ...history.state, [filterKey]: mode }, "", url);
          refreshQueue();
          return;
        }
        history.replaceState({ ...history.state, [filterKey]: mode }, "");
        const pager = table.querySelector(":scope > footer");
        table = showTable();
        if (pager) table.append(pager);
        content.replaceChildren(table);
        focusChoice(filter);
      }, workflow);
      controls.prepend(filter);
    }
    table = showTable();
    if (meta.hasNext || page > 1) {
      const change = (n) => {
        if (table.querySelector(".adm-bulk:not([hidden])")) notify("Selection cleared after changing pages.");
        history.replaceState({ ...history.state, [key]: n }, "");
        if (inbox) refreshQueue();
        else refresh();
      };
      table.append(
        el(
          "footer",
          {},
          page > 1 ? button(inbox ? "Previous batch" : "Previous", null, () => change(page - 1)) : null,
          note((inbox ? "Batch " : "Page ") + page + (meta.pages ? " of " + meta.pages : "")),
          meta.hasNext ? button(inbox ? "Next batch" : "Next", null, () => change(page + 1)) : null,
        ),
      );
    }
    content.prepend(table);
    function drawMatrix(rows) {
      roleMatrix?.remove();
      const matrix = rows.filter((r) => !r.isArchived);
      if (!matrix.length) return;
      const editable = (r) => find && update && !r.isSystem;
      const inspect = canInspectRole && find ? button("Inspect role access", "search", () =>
        inspectRoleAccess({
          roles: matrix, service: design.name, parent: ctx.grantWorkspace,
          detail, grid, request: requestInOrder, signal, trigger: inspect,
        }),
      ) : null;
      roleMatrix = grid({
        title: "Permission matrix",
        glyph: "secret",
        tool: inspect,
        description: matrix.some(editable)
          ? "Active roles on this page. Select a role with an edit icon to review its permissions."
          : "Active roles on this page.",
        items: grants.map((grant) => ({ grant })),
        columns: [
          column("grant", "Permission"),
          ...matrix.map((r) => ({
            title: r.name,
            heading: editable(r)
              ? () => {
                  const edit = button(
                    r.name,
                    "pen",
                    () => {
                      edit.focus({ preventScroll: true });
                      open(r, editor);
                    },
                    "plain adm-matrix-role",
                  );
                  edit.setAttribute("aria-label", "Edit role " + r.name);
                  return edit;
                }
              : null,
            draw: ({ grant }) => (granted(r.permissions, grant) ? badge("Granted") : "—"),
          })),
        ],
      });
      content.append(roleMatrix);
    }
  }
  function rememberEndpoint(route) {
    // A direct link identifies the generated operation only. ID values,
    // query values, JSON and bearer credentials stay out of its URL.
    const url = new URL(location.href);
    if (url.searchParams.has("module")) url.searchParams.set("module", route.module);
    url.searchParams.set("endpoint", route.id);
    history.replaceState({ ...history.state, endpoint: route.id }, "", url);
  }
  const grantsFor = (r) => [...new Set([r.permission, r.contract?.read].filter(Boolean))];
  function contractDetails(r) {
    const c = r.contract;
    const section = (title, fields) =>
      fields?.length
        ? grid({
            title,
            key: r.id + " " + title,
            search: false,
            items: fields.map((f) => ({
              name: f.name,
              type: f.type,
              required: f.required === undefined ? undefined : f.required ? "Yes" : "No",
              choices: f.values?.join(", "),
            })),
            columns: [
              column("name", "Name"),
              column("type", "Type"),
              column("required", "Required"),
              column("choices", "Allowed values"),
            ],
          })
        : null;
    return [
      section("Query parameters", c.query),
      section("JSON body", c.body),
      c.limit
        ? note(
            "data.items contains up to " +
              c.limit +
              " visible records. data.truncated is true when more records match.",
          )
        : null,
      section(c.limit ? "Response fields · data.items" : "Response fields · data", c.response),
    ];
  }
  function docs() {
    root.classList.add("adm-docs");
    const swagger = swaggerLink(host, info.swagger);
    const docsPrefix = design.runtime === "node" && info.documentationPrefix;
    const client = (docsPrefix || (design.runtime === "go" && info.clientExports)) && !deployment
      ? clientExport({
          project: ctx.workspace.design.name, modules: modules.length, revision: ctx.workspace.revision, signal,
          documentationPrefix: docsPrefix,
          prepare: (kind, stop) => inOrder(() => api(
            docsPrefix
              ? { action: "exportDocs", prefix: docsPrefix, documentationScope: info.documentationScope }
              : { action: "exportClient", kind }, stop,
          )),
          compile: docsPrefix && !info.contractTools ? null : (kind, documents, stop) =>
            inOrder(() => api({ action: "contractTools", kind, documents }, stop)),
          check: (stop) => inOrder(async () => {
            const selected = await api({ action: "describe" }, stop);
            const active = docsPrefix
              ? selected.documentationPrefix === docsPrefix && selected.documentationScope === info.documentationScope
              : selected.clientExports;
            return active && selected.archiveScope === info.archiveScope && selected.revision;
          }),
        })
      : null;
    const rows = routes.map((r) => ({ ...r, permission: grantsFor(r).join(" + ") }));
    const help = swagger
      ? null
      : host
        ? "Swagger UI could not be verified. Check /docs and /docs.json. If the OpenAPI server URL uses a fixed port, set it to / and restart."
        : "Start this project from Server to open Swagger UI. " +
          (rows.some((r) => r.example)
            ? "Choose Inspect → Explain access to try a fictional request on supported routes."
            : "You can inspect the generated routes here while the server is stopped.");
    main.append(
      grid({
        title: "Generated routes",
        glyph: "book",
        returnKey: (route) => route.id,
        tool: group(
          swagger,
          button("Compare OpenAPI", "file", (event) => compareDocuments({
            trigger: event.currentTarget, signal, grid, detail, project: design.name,
            live: swagger ? () => requestInOrder({action:"readOpenAPI"}) : null,
          })),
          client,
          goto("API testing", "api"),
        ),
        // This local read follows the saved routes from the latest describe.
        // Refreshing documentation must not replace a separate editor draft.
        description: deployment || info.membership?.invalid ? help : matrixEntry({
          help, project: ctx.workspace.design.name, revision: info.revision, signal, grid, detail, request: requestInOrder, refresh,
        }),
        items: rows,
        columns: [
          column("module", "Module"),
          { key: "method", title: "Method", draw: (r) => badge(r.method) },
          column("path", "Path"),
          column("permission", "Permission"),
          {
            title: "Details",
            draw: (r) =>
              button("Inspect", null, (event) => {
                const trigger = event.currentTarget;
                const m = modules.find((m) => m.name === r.module);
                const inputs = protectedWriteFields(m, r);
                const drawer = detail(r.method + " " + r.path, [
                  keyValue("Permission", r.permission),
                  note(r.description || r.contract?.name || "Generated route"),
                  ...(r.example ? [button("Explain access", "secret", (e) => permissionExample({
                    route: r, trigger: e.currentTarget, signal, revision: ctx.workspace.revision,
                    check: (facts, dialog) => requestInOrder({ action: "explainPermission", route: r.id, ...facts }, dialog),
                  }))] : []),
                  ...parentGuidance(m, r),
                  ...(r.contract
                    ? contractDetails(r)
                    : [
                        grid({
                          title: "Module fields",
                          items: m.fields,
                          columns: [
                            column("name", "Name"),
                            column("type", "Type"),
                            column("required", "Required"),
                            column("array", "Array"),
                          ],
                          search: false,
                        }),
                      ]),
                  ...(inputs.length
                    ? [
                        grid({
                          title: "Protected inputs",
                          description:
                            r.method === "POST"
                              ? "Write-only values are excluded from record responses."
                              : "Omit a field to keep its saved value.",
                          items: inputs,
                          columns: [
                            column("name", "Name"),
                            column("type", "Type"),
                            ...(r.method === "POST" ? [column("required", "Required")] : []),
                          ],
                          search: false,
                        }),
                      ]
                    : []),
                  button("Test request", "terminal", () => {
                    drawer.close();
                    trigger.focus({ preventScroll: true });
                    go("api", r.module);
                    rememberEndpoint(r);
                  }),
                ]);
              }),
          },
        ],
        empty: "Generate at least one route to view its documentation.",
      }),
    );
  }
  function tester() {
    if (!routes.length) {
      main.append(stack(note("No generated routes. Add endpoints and regenerate this project.")));
      return;
    }
    // IAM modules are excluded from generic record editing, but their
    // documented endpoints are valid API destinations.
    const target = requested.length === 1 ? modules.find((m) => m.name === requested[0]) : current;
    const linked = new URL(location.href).searchParams.getAll("endpoint");
    const saved = Object.hasOwn(history.state || {}, "endpoint");
    let selected =
      linked.length || saved
        ? routes.find(
            (r) =>
              (!saved || r.id === history.state.endpoint) &&
              (!linked.length || (linked.length === 1 && linked[0] === r.id)),
          )
        : routes.find((r) => r.module === target?.name && r.method === "GET" && r.path === target?.base) ||
          routes.find((r) => r.module === target?.name) ||
          routes[0];
    if (!selected || (requested.length && (requested.length !== 1 || requested[0] !== selected.module))) {
      main.append(
        stack(
          error("This endpoint is unavailable. Choose a generated route to continue."),
          goto("Documentation", "docs"),
        ),
      );
      return;
    }
    const formArea = el("div", { class: "body" }),
      result = el("div"),
      drafts = new Map();
    const content = (fields) =>
      JSON.stringify([
        fields.query.value,
        fields.body.value,
        fields.settings.profile,
        fields.settings.variables.value,
        fields.settings.headers.value,
        fields.settings.problemDetails,
        fields.fileRequest,
        fields.file?.id,
        ...Object.values(fields.params).map((field) => field.value),
      ]);
    const jsonDraft = (fields) =>
      JSON.stringify([fields.query.value, fields.body.value, fields.settings.headers.value]);
    const editedDraft = (fields) =>
      fields.submitted !== content(fields) || fields.jsonSubmitted !== jsonDraft(fields);
    const edited = () => [...drafts.values()].some(editedDraft);
    ctx.guard(edited, () => drafts.clear());
    window.addEventListener(
      "beforeunload",
      (event) => {
        if (edited()) {
          event.preventDefault();
          event.returnValue = "";
        }
      },
      { signal },
    );
    function clearBearer() {
      for (const fields of drafts.values()) fields.settings.bearer.value = "";
    }
    let moduleFilter = "";
    const studio = apiStudio({
      ctx,
      main,
      info,
      call: requestInOrder,
      clearBearer,
      writePending: () => !!pending,
      selected: () => selected,
      ui: { form, grid, confirmChange, keyValue, badge, copyId, detail },
      async open(plan) {
        const route = routes.find((r) => r.id === plan.route);
        if (!route) throw Error("This route changed. Review the generated documentation.");
        if (!plan.id) {
          clearBearer();
          moduleFilter = "";
          selected = route;
          rememberEndpoint(route);
          update();
          return true;
        }
        studio.checkTemplate(route, plan);
        const previous = drafts.get(route.id);
        if (
          previous &&
          editedDraft(previous) &&
          !(await confirmChange(
            "Unsaved changes",
            [note("Replace the current draft for " + route.id + " with " + plan.name + "?")],
            "Replace draft",
            "Keep editing",
          ))
        )
          return false;
        clearBearer();
        drafts.delete(route.id);
        selected = route;
        moduleFilter = "";
        rememberEndpoint(route);
        update(plan);
        return true;
      },
    });
    const moduleOptions = Object.fromEntries(
      [...new Set(routes.map((route) => route.module))].map((key) => [key, key]),
    );
    function update(plan) {
      const r = selected;
      const module = modules.find((m) => m.name === r.module);
      function chooseRoute(route) {
        clearBearer();
        selected = route;
        rememberEndpoint(route);
        update();
        formArea.querySelector('[aria-label^="Endpoint ·"]')?.focus({ preventScroll: true });
      }
      const select = picker(
        "Endpoint",
        Object.fromEntries(
          routes
            .filter((route) => !moduleFilter || route.module === moduleFilter)
            .map((route) => [route.id, route.id]),
        ),
        selected.id,
        (id) => chooseRoute(routes.find((route) => route.id === id)),
      );
      const moduleChoice =
        Object.keys(moduleOptions).length > 1
          ? label(
              "Module",
              picker("Module filter", { "": "All modules", ...moduleOptions }, moduleFilter, (value) => {
                moduleFilter = value;
                chooseRoute(
                  !value || value === selected.module
                    ? selected
                    : routes.find((route) => route.module === value),
                );
              }),
            )
          : null;
      const protectedInputs = protectedWriteFields(module, r);
      const controls = drafts.get(r.id) || {
        query: textField("", {
          placeholder:
            r.contract?.query?.map((f) => f.name + "=").join("&") ||
            (r.method === "GET" && !r.contract ? "limit=20" : "Optional"),
        }),
        body: multiline("{}", { autocomplete: "off", "aria-label": "JSON body" }),
        settings: requestSettings(),
        issue: error(""),
        params: Object.fromEntries([...r.path.matchAll(/\{(\w+)\}/g)].map((m) => [m[1], textField()])),
      };
      if (plan) applyTemplate(controls, plan);
      if (module?.upload && r.method === "POST" && r.path === module.base + "/{" + module.idField + "}/files")
        controls.fileRequest = { kind: "multipart" };
      controls.submitted ??= content(controls);
      controls.jsonSubmitted ??= jsonDraft(controls);
      drafts.set(r.id, controls);
      const destinations = studio.destinations(r);
      const attachment = !!controls.fileRequest;
      const reference = controls.fileRequest?.kind === "reference";
      const { issue } = controls;
      const queryInputs = r.contract?.query || [];
      const named = new Map();
      const params = new URLSearchParams(controls.query.value);
      function change(key, value) {
        if (value === "") params.delete(key);
        else params.set(key, value);
        controls.query.value = params.toString();
        result.replaceChildren();
        clearFailure(issue);
      }
      const guided = queryInputs.length && !controls.raw;
      const queryArea = [];
      if (guided) {
        const fields = queryInputs.map(({ name, type, values, maxLength }) => {
          const value = params.get(name) || "";
          const field = values
            ? picker(
                name,
                Object.fromEntries([["", "Choose"], ...values.map((v) => [v, v])]),
                value,
                (next) => change(name, next),
              )
            : textField(value, { maxlength: maxLength || 512, required: "" });
          if (!values) field.oninput = () => change(name, field.value);
          named.set(name, field);
          return label(name + " · " + type, field);
        });
        queryArea.push(
          group(
            el("strong", {}, "Required query parameters"),
            button("Use raw query", null, () => {
              clearFailure(issue);
              controls.raw = true;
              update();
              controls.query.focus();
            }),
          ),
          el("div", { class: "adm-actions adm-query-fields" }, ...fields),
        );
      } else {
        queryArea.push(label("Query parameters", controls.query));
        if (queryInputs.length)
          queryArea.push(
            button("Use guided fields", null, () => {
              const raw = new URLSearchParams(controls.query.value);
              if (
                [...raw].some(([key, value]) => {
                  const field = queryInputs.find((f) => f.name === key);
                  return (
                    !field ||
                    raw.getAll(key).length > 1 ||
                    (field.values && !field.values.includes(value)) ||
                    (field.maxLength && value.length > field.maxLength)
                  );
                })
              )
                return showFailure(
                  "Use each declared query parameter once with its allowed value.",
                  issue,
                  controls.query,
                );
              clearFailure(issue);
              controls.raw = false;
              update();
              formArea.querySelector(".adm-actions .control :is(button,input)")?.focus();
            }),
          );
      }
      function requestFailure(message, field) {
        if (field?.closest(".studio-fields[hidden]"))
          formArea.querySelector('.studio-disclosure[aria-expanded="false"]')?.click();
        showFailure(message, issue, field);
      }
      const send = primary("Send request", "arrow", async () => {
        send.disabled = true;
        clearFailure(issue);
        const snapshot = content(controls);
        const destination = controls.fileRequest?.field;
        const credential = controls.settings.bearer.value;
        let field;
        let reviewCancelled = false;
        const current = () =>
          !signal.aborted &&
          selected === r &&
          send.isConnected &&
          snapshot === content(controls) &&
          controls.settings.bearer.value === credential;
        try {
          if (attachment && (pending || studio.filePending()))
            throw Error("Check status on the main page before starting another operation.");
          const values = substitutions(controls.settings, attachment);
          for (const [key, input] of Object.entries(controls.params)) {
            if (!/^[a-z0-9][a-z0-9_.@:-]{0,199}$/i.test(values.simple(input.value.trim()))) {
              field = input;
              throw Error("Check the record identifier for " + key + ".");
            }
          }
          const params = Object.fromEntries(
            Object.entries(controls.params).map(([k, v]) => [k, values.simple(v.value.trim())]),
          );
          const search = new URLSearchParams(attachment ? "" : controls.query.value);
          if (guided) {
            for (const [key, control] of named) {
              if (!search.get(key)) {
                field = control;
                throw Error("Choose a value for " + key + ".");
              }
            }
          }
          const query = values.simple(Object.fromEntries(search));
          field = controls.query;
          if (search.size !== Object.keys(query).length) throw Error("Use each query parameter once.");
          field = null;
          let payload = {
            action: "call",
            route: r.id,
            params,
            query,
            archiveScope: info.archiveScope,
            ...values.probe,
            ...(Object.keys(values.headers).length && { headers: values.headers }),
          };
          if (r.method !== "GET") {
            if (attachment) {
              if (!controls.file) throw Error("Choose one verified file version before sending.");
              if (reference && !controls.file.grant)
                throw Error("Grant access before sending this file reference.");
              const target = {
                module: r.module,
                fileId: controls.file.id,
                sha256: controls.file.sha256,
                recordId: params[module.idField],
                archiveScope: info.archiveScope,
              };
              if (reference) {
                target.field = destination;
                result.replaceChildren(stack(note("Checking the record and empty field…")));
                const { version } = await requestInOrder({ action: "reference-review", ...target });
                if (!current()) return;
                result.replaceChildren();
                if (!Number.isSafeInteger(version) || version < 1)
                  throw Error("Review the current record version.");
                payload = { action: "reference-save", ...target, version };
              } else payload = { action: "upload", ...target };
            } else {
              field = controls.body;
              payload.body = values.body(parseObject(controls.body.value));
            }
            const targets = r.bulk ? payload.body.items || payload.body.ids : undefined;
            if (r.bulk && (!Array.isArray(targets) || !targets.length || targets.length > 100))
              throw Error("Specify 1–100 items or IDs.");
            field = null;
            if (
              !(await confirmChange(
                "Review API write",
                [
                  note(r.id),
                  keyValue("Target", Object.values(params).join(", ") || r.module),
                  ...(reference
                    ? [
                        keyValue("Record field", r.module + " · " + destination),
                        keyValue("Record version", String(payload.version)),
                        note("Only the empty field will change. The selected file stays in private storage."),
                      ]
                    : []),
                  ...(attachment
                    ? [
                        keyValue(
                          "File",
                          controls.file.name +
                            " · v" +
                            controls.file.version +
                            " · " +
                            controls.file.type +
                            " · " +
                            controls.file.size +
                            " bytes",
                        ),
                      ]
                    : []),
                  ...(Array.isArray(targets)
                    ? [
                        keyValue("Count", targets.length),
                        keyValue(
                          "Items",
                          targets
                            .map((v, i) =>
                              typeof v === "string" ? v : v?.id || v?.name || "Item " + (i + 1),
                            )
                            .join(", "),
                        ),
                      ]
                    : []),
                ],
                "Send " + r.method,
              ))
            ) {
              reviewCancelled = true;
              return;
            }
          }
          if (!current()) return;
          result.replaceChildren(stack(note("Sending request…")));
          const response = r.method === "GET" ? await requestInOrder(payload) : await commit(payload);
          if (current()) {
            if (response?.status >= 200 && response.status < 300) {
              if (attachment) {
                controls.file = null;
                update();
              } else controls.jsonSubmitted = jsonDraft(controls);
              controls.submitted = content(controls);
            }
            result.replaceChildren(
              response
                ? panel(
                    "HTTP " + response.status,
                    "terminal",
                    note(response.duration + " ms"),
                    stack(
                      ...(response.problem && !response.bodyWithheld
                        ? [note(response.problem === "verified"
                          ? "Problem details verified. Private error text stays hidden."
                          : "Problem details unavailable. Check the service version and error format.")]
                        : []),
                      reference
                        ? note("Saved a file reference in " + r.module + "." + destination + ".")
                        : response.bodyWithheld
                          ? note("Response hidden because the request included protected fields.")
                          : response.problem === "verified"
                            ? note("Checked application/problem+json with type, title, status, code, detail and fields.")
                            : code(response.body),
                    ),
                  )
                : note("Check status before trying again."),
            );
            if (attachment && response && document.activeElement === document.body) {
              const heading = result.querySelector("h2");
              heading.tabIndex = -1;
              heading.focus();
            }
          }
        } catch (e) {
          if (!current()) return;
          result.replaceChildren();
          requestFailure(e.message, e.invalidControl || field);
        } finally {
          send.disabled = false;
          if (reviewCancelled && current()) send.focus();
        }
      });
      const reset = () => {
        clearFailure(issue);
        result.replaceChildren();
      };
      formArea.replaceChildren(
        el("div", { class: "studio-target" }, moduleChoice, label("Endpoint", select)),
        group(...grantsFor(r).map(badge), note(r.description || r.contract?.name || "")),
        ...Object.entries(controls.params).map(([k, v]) => label(k, v)),
        ...(attachment ? [] : queryArea),
        ...parentGuidance(module, r),
        ...studio.bodyMode(controls, destinations, () => {
          reset();
          update();
        }),
        ...(!attachment && protectedInputs.length
          ? [
              note(
                "Raw JSON stays visible in this editor. Use Records to enter protected values in masked fields.",
              ),
            ]
          : []),
        ...(!attachment && r.contract?.body?.length
          ? [
              note(
                "JSON fields · " +
                  r.contract.body
                    .map((f) => f.name + " (" + f.type + (f.values ? " · " + f.values.join(", ") : "") + ")")
                    .join(" · "),
              ),
            ]
          : []),
        ...(attachment
          ? [studio.attachment(controls, destinations, reset, requestFailure)]
          : [
              ...(r.method === "GET" ? [] : [label("JSON body", controls.body)]),
              ...(!destinations.length &&
              module?.attachmentReader &&
              design.runtime === "node" &&
              r.method === "PATCH"
                ? [
                    group(
                      note("For a verified file reference, choose an empty field in File storage."),
                      goto("Open File storage", "files"),
                    ),
                  ]
                : []),
            ]),
        ...studio.options(r, controls, reset),
        issue,
        el(
          "div",
          { class: "studio-submit" },
          studio.remember(controls, r, requestFailure),
          !host ? note("Start the service to send requests.") : send,
        ),
      );
      result.replaceChildren();
    }
    formArea.addEventListener("input", () => result.replaceChildren());
    update();
    studio.mount(panel("Request", "terminal", group(badge(design.name)), formArea), result);
  }
  async function archiveReview(container, service) {
    const prefix = service ? "archive-service" : "archive";
    const reload = () =>
      archiveReview(container, service).catch((e) => {
        if (container.isConnected && !signal.aborted)
          container.replaceChildren(error(e.message), button("Reload review", null, reload));
      });
    // The automatic retention check and a quick Read history share one
    // project session. Finish each read before issuing the next one.
    const { archive } = await requestInOrder({ action: prefix + "-review", ...service });
    if (signal.aborted || !container.isConnected) return;
    if (!archive) {
      container.replaceChildren(
        note(
          service
            ? "To lock event metadata, provision service-archive.json for this record in the private console directory."
            : "To lock console activity, configure archive.json for S3 Object Lock in the private console directory.",
        ),
      );
      return;
    }
    function show(snapshot) {
      if (signal.aborted || !container.isConnected) return;
      const summary = () => [
        keyValue("Object", snapshot.object),
        keyValue("Retain through", snapshot.until),
        keyValue("SHA-256", snapshot.sha256),
      ];
      const sending = snapshot.state === "draft";
      const noun = service ? "event" : "receipt";
      const count = snapshot.count + " " + noun + (snapshot.count === 1 ? "" : "s");
      const status = el(
        "p",
        { class: "adm-note", role: "status" },
        sending
          ? service
            ? snapshot.count
              ? "Ready to lock " + count + "."
              : "No eligible events."
            : "Review a copy of all " + snapshot.count + " console receipts."
          : snapshot.state === "verified"
            ? "Verified retention for " + count + " · Version " + snapshot.version
            : "Archive outcome unknown. Check access and retention before taking further action.",
      );
      const scope = () =>
        service
          ? note(
              "Up to 100 visible events for this record, excluding history reads and exports. The archive includes actions, times and hashed references. It excludes field changes, people and credentials.",
            )
          : note(
              "This includes operation names, references, times and outcomes. It excludes request bodies and tokens.",
            );
      const control = button(
        sending
          ? service
            ? "Review event archive"
            : "Review archive"
          : snapshot.state === "verified"
            ? "Verify retention"
            : "Check status",
        "encrypted",
        async () => {
          if (
            sending &&
            !(await confirmChange(
              "Lock " + noun + " archive",
              [
                note(
                  "Upload " +
                    count +
                    " (" +
                    snapshot.bytes +
                    " bytes) from " +
                    design.name +
                    " to the named object. Compliance retention prevents deletion through the date shown.",
                ),
                ...(service
                  ? [
                      keyValue(service.module + " record", service.recordId),
                      keyValue("First event", snapshot.oldest),
                      keyValue("Last event", snapshot.newest),
                    ]
                  : []),
                ...summary(),
                scope(),
              ],
              "Lock " + count,
            ))
          )
            return;
          if (signal.aborted || !container.isConnected) return;
          control.disabled = true;
          status.textContent = sending ? "Sending archive…" : "Checking retention…";
          try {
            show(
              await api({
                action: sending ? (service ? prefix : prefix + "-submit") : prefix + "-verify",
                ...service,
                approval: snapshot.approval,
                confirmed: sending,
              }),
            );
          } catch (e) {
            if (signal.aborted || !container.isConnected) return;
            if (sending && e.httpStatus !== 422 && e.httpStatus !== 409)
              show({ ...snapshot, state: "unknown" });
            else container.replaceChildren(error(e.message), button("Reload review", null, reload));
          }
        },
      );
      control.disabled = !snapshot.count;
      container.replaceChildren(
        panel(
          service ? "Event retention" : "Locked archive",
          "encrypted",
          control,
          stack(status, ...(service ? [scope()] : []), ...summary()),
        ),
      );
    }
    show(archive);
  }

  async function audit() {
    let data = await requestInOrder({ action: "activity" });
    if (signal.aborted) return;
    const outcome = el("p", { role: "status", class: "adm-note" });
    const archiveArea = el("div", {}, note("Checking archive settings…"));
    const fileArea = design.runtime === "go" && !deployment && !ctx.workspace.workspaceTarget
      ? el("div", { class: "archive-operator" }, note("Checking the staged file…"))
      : null;
    const saveCheckpoint = button("Save checkpoint", "download", () => {
      const url = URL.createObjectURL(new Blob([data.checkpoint + "\n"], { type: "text/plain" }));
      const link = el("a", { href: url, download: "kimepop-activity-" + data.total + ".txt" });
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    saveCheckpoint.disabled = !data.checkpoint;
    const verify = button("Verify checkpoint", "check", () => {
      outcome.textContent = "";
      const field = textField("", { required: "", autocomplete: "off", spellcheck: false });
      form(
        "Verify checkpoint",
        [
          note("Paste a checkpoint saved independently for this project. Later receipts may follow it."),
          label("Saved checkpoint", field),
        ],
        "Check history",
        async () => {
          const result = await requestInOrder({ action: "verify-checkpoint", checkpoint: field.value.trim() });
          if (!signal.aborted)
            outcome.textContent =
              "Verified the first " +
              result.verified +
              " of " +
              result.total +
              " receipts against the supplied checkpoint.";
        },
      );
    });
    const integrity = () =>
      data.total
        ? "Local checks passed for " + data.total + (data.total === 1 ? " receipt." : " receipts.") +
          " Keep the checkpoint outside this computer to detect changes to the saved history."
        : "Save a checkpoint after the first write, or check a previously saved one.";
    const summary = note(integrity());
    const activity = () => grid({
        title: "Console activity",
        glyph: "document",
        items: data.events,
        description:
          "The latest 1,000 read-only console receipts in this project. Requests and outcomes share a reference. Payloads and tokens are excluded.",
        columns: [
          { key: "at", title: "Time", type: "timestamp", draw: (r) => new Date(r.at).toLocaleString() },
          column("description", "Operation"),
          { key: "state", title: "State", draw: (r) => badge(r.state) },
          column("status", "HTTP"),
          { title: "Reference", draw: (r) => copyId(r.id) },
        ],
        empty: "Write activity appears after the first operation.",
      });
    let list = activity();
    main.append(
      panel("History integrity", "encrypted", group(saveCheckpoint, verify), stack(summary, outcome)),
      archiveArea,
      fileArea,
      list,
    );
    archiveReview(archiveArea).catch((e) => {
      if (!signal.aborted)
        archiveArea.replaceChildren(error(e.message), button("Reload review", null, refresh));
    });
    if (fileArea) fileArchive(ctx, fileArea, inOrder, async () => {
      try {
        const latest = await requestInOrder({ action: "activity" });
        if (signal.aborted || latest.total === data.total) return;
        // Keep a reader's active search or row focus intact as the job ends.
        if (list.contains(document.activeElement) || archiveArea.contains(document.activeElement))
          throw Error();
        data = latest;
        summary.textContent = integrity();
        saveCheckpoint.disabled = !data.checkpoint;
        const next = activity();
        list.replaceWith(next);
        list = next;
        await archiveReview(archiveArea);
      } catch {
        if (!signal.aborted) outcome.textContent = "Reload Audit log to see the latest activity.";
      }
    });
    const historyRoutes = routes.filter((r) => r.method === "GET" && r.path.endsWith("}/audit"));
    if (live && historyRoutes.length) {
      let route = historyRoutes[0];
      const id = textField();
      main.append(
        panel(
          "Service history",
          "book",
          null,
          stack(
            label(
              "Module",
              choose(
                "Module",
                historyRoutes.map((r) => r.module),
                route.module,
                (v) => (route = historyRoutes.find((r) => r.module === v)),
              ),
            ),
            label("Record ID", id),
            button("Read history", null, async () => {
              try {
                const selected = route;
                const key = selected.path.match(/\{(\w+)\}/)[1];
                const target = id.value;
                const response = await get(selected, { [key]: target });
                if (signal.aborted || selected !== route || target !== id.value) return;
                const destination = el("div", {}, note("Checking event retention…"));
                const events = array(response.data);
                detail("Record history", [
                  keyValue(selected.module + " record", target),
                  destination,
                  grid({
                    title: "Events",
                    items: events.map((r) => ({
                      time: r.occurredAt || r.time || r.at,
                      action: r.action || r.eventName || r.event,
                      workflowEvent: r.workflowEvent,
                      details: r,
                    })),
                    columns: [
                      column("time", "Time", "timestamp"),
                      column("action", "Action"),
                      column("workflowEvent", "Workflow event"),
                      {
                        title: "Details",
                        draw: (r) =>
                          el(
                            "details",
                            { class: "adm-event" },
                            el("summary", {}, "Inspect", icon("down")),
                            code(r.details),
                          ),
                      },
                    ],
                    localState: {},
                    description: events.length >= 100 || response.meta?.hasNext
                      ? "Search the latest 100 visible events for this record."
                      : "Search the visible events for this record by action, time or workflow event.",
                    empty: "No visible history for this record.",
                  }),
                ]);
                const inspect = () =>
                  archiveReview(destination, {
                    module: selected.module,
                    recordId: target,
                    archiveScope: info.archiveScope,
                  }).catch((e) => {
                    if (!signal.aborted && destination.isConnected)
                      destination.replaceChildren(error(e.message), button("Reload review", null, inspect));
                  });
                inspect();
              } catch (e) {
                onError(e);
              }
            }),
          ),
        ),
      );
    }
  }
  async function reports() {
    const rows = available.filter(
      (m) =>
        !["userId", "roleId", "sessionId"].includes(m.idField) &&
        !["users", "roles", "sessions"].includes(m.name) &&
        routeOf(m, "GET"),
    );
    const books = new Map();
    const report = (module, operation, data = {}) =>
      requestInOrder({ action: "report", archiveScope: info.archiveScope, module, operation, ...data });
    async function counts(m) {
      if (!dev) return report(m.name, "list");
      const list = routeOf(m, "GET");
      async function total(query) {
        const response = await api({
          action: "call",
          archiveScope: info.archiveScope,
          route: list.id,
          query: { limit: "1", ...query },
        });
        assertResult(response);
        return response.body.meta.total;
      }
      const active = await total({}),
        all = await total({ includeArchived: "true" });
      if (!Number.isSafeInteger(all) || !Number.isSafeInteger(active) || active < 0 || active > all)
        throw Error("No consistent count. Refresh reports.");
      return { active, archived: all - active };
    }
    if (!rows.length) {
      main.append(stack(note("No readable collection routes.")));
      return;
    }
    const entries = [];
    const loading = note("Reading live totals…");
    main.append(loading);
    for (const m of rows) {
      if (signal.aborted) return;
      try {
        const book = await counts(m);
        if (!dev) books.set(m.name, book);
        entries.push({
          name: m.name,
          active: book.active,
          archived: book.archived,
          count: book.active + book.archived,
        });
      } catch {
        entries.push({ name: m.name, error: "Unavailable" });
      }
    }
    if (signal.aborted) return;
    loading.remove();
    const readable = entries.filter((e) => !e.error);
    if (!readable.length) {
      main.append(error("No exact totals available. Check list permissions and API connectivity."));
      return;
    }
    const { reportDesigner, csvJob } = await import("./report-designer.js");
    if (signal.aborted) return;
    let dashboard;
    if (books.size) {
      dashboard = reportDesigner({
        books,
        report,
        signal,
        scope: info.archiveScope,
        refresh,
        form,
        confirmChange,
        group,
        stack,
        primary,
        note,
        error,
        textField,
        keyValue,
      });
      main.append(dashboard.section);
    } else {
      main.append(note("Sign in with JWT authentication to save and run grouped reports."));
    }
    const { progress, start } = csvJob({ signal, group, note, error });
    const body = el("div", { class: "adm-report-stack" }),
      summary = panel("Record counts", "quantity", button("Refresh", null, refresh), stack(body, progress));
    let visible = [];
    const download = button("Export counts", "download", () => {
      const captured = [...visible];
      start({
        state: "running",
        title: "Record counts",
        detail: captured.map((e) => e.name + " (" + e.count + ")").join(", "),
        file: "record-counts.csv",
        prepare: async (cancelled) => {
          const lines = ["module,active,archived,total"];
          for (const e of captured) {
            if (cancelled()) return;
            const now = await counts(rows.find((m) => m.name === e.name));
            if (now.active !== e.active || now.archived !== e.archived)
              throw Error("Record counts changed. Refresh the dashboard before exporting.");
            lines.push([e.name, e.active, e.archived, e.count].join(","));
          }
          return lines.join("\r\n") + "\r\n";
        },
      });
    });
    function summarize(list) {
      visible = list.filter((e) => !e.error);
      const total = (k) => visible.reduce((sum, e) => sum + e[k], 0),
        max = Math.max(1, ...visible.map((e) => e.count));
      const chart = el("div", { class: "adm-chart" });
      for (const row of visible) {
        const meter = el("meter", { min: 0, max, value: row.count, "aria-label": row.name });
        chart.append(el("div", {}, el("strong", {}, row.name), meter, el("span", {}, String(row.count))));
      }
      download.disabled = !visible.length;
      if (!visible.length) {
        body.replaceChildren(note("No readable collections match your search."));
        return;
      }
      body.replaceChildren(
        note(
          "The chart, totals and CSV cover " +
            visible.length +
            (visible.length === 1 ? " matching collection" : " matching collections") +
            " with list access. Counts include archived records and are read separately.",
        ),
        group(
          keyValue("Total records", total("count")),
          keyValue("Active", total("active")),
          keyValue("Archived", total("archived")),
        ),
        chart,
      );
    }
    main.append(
      summary,
      grid({
        title: "By module",
        tool: download,
        onRows: summarize,
        items: entries,
        columns: [
          column("name", "Module"),
          column("active", "Active"),
          column("archived", "Archived"),
          column("count", "Total"),
          column("error", "Availability"),
        ],
      }),
    );
    // Browser Back restores the register position after saved charts have drawn.
    await dashboard?.ready;
  }
  async function tenants() {
    if (!design.enterprise) {
      const loading = note("Checking the deployment and database profile…");
      main.append(loading);
      let state;
      try {
        state = await request("/settings", { action: "read" });
      } finally {
        loading.remove();
      }
      if (signal.aborted) return;
      const { binding, revision } = state;
      if (!ctx.workspace.deployment) {
        const { tenantDirectory } = await import("./tenants.js");
        if (signal.aborted) return;
        await tenantDirectory(ctx, {
          main,
          grid,
          form,
          confirmChange,
          copyId,
          allowTransfers: !binding && !state.oidcAccess && !ctx.workspace.workspaceTarget,
          keyValue,
          badge,
          group,
          primary,
          stack,
          note,
          error,
          scope,
        });
        if (signal.aborted) return;
      }
      const profile = state.profiles.find((p) => p.id === state.active);
      const pending = "kimepop.tenant." + info.scope;
      const attempt = sessionStorage.getItem(pending);
      if (attempt) {
        if (state.tenantReceipt === attempt) {
          sessionStorage.removeItem(pending);
          notice.replaceChildren(note("Confirmed · Tenant settings saved."));
        } else {
          notice.replaceChildren(
            error("Outcome unknown. Check the deployment before making a new change."),
            button("Check status", null, refresh),
            button("Review saved settings", null, () => {
              sessionStorage.removeItem(pending);
              refresh();
            }),
          );
        }
      }
      const details = (tenant, issuer, audience) => [
        group(keyValue("Service", design.name), keyValue("Database profile", profile?.name)),
        group(keyValue("Tenant ID", tenant), keyValue("Authentication", "JWT")),
        keyValue("Token issuer", issuer),
        keyValue("Token audience", audience),
      ];
      const edit = () => {
        // Each binding begins with the saved identity. Discarding a draft
        // must not move its tenant or audience into the next dialog.
        const name = textField(info.tenant);
        const service = textField(info.audience);
        const issuer = textField(state.values.JWT_ISSUER || "", { required: "", maxlength: 128 });
        const key = secretField();
        name.required = service.required = true;
        name.maxLength = 63;
        service.maxLength = 128;
        let defaultIssuer = "",
          defaultAudience = "";
        name.oninput = () => {
          const prefix = name.value ? "urn:kimepop:" + name.value + ":" : "";
          if (!issuer.value || issuer.value === defaultIssuer)
            issuer.value = defaultIssuer = prefix && prefix + "issuer";
          if (!service.value || service.value === defaultAudience)
            service.value = defaultAudience = prefix && prefix + "service:" + design.name;
        };
        name.oninput();
        const entries = binding
          ? [keyValue("Tenant ID", binding.tenant)]
          : [
              keyValue("Database profile", profile.name),
              label("Tenant ID", name),
              label("Token issuer", issuer),
              label("Token audience", service),
              note("Include the tenant ID as a separate segment in both names."),
            ];
        form(
          binding ? "Rotate signing key" : "Bind tenant",
          [
            ...entries,
            label("Private signing key", key),
            note(
              "Use a random key of at least 32 bytes from your secret manager. Keep a secure copy for the token issuer.",
            ),
          ],
          binding ? "Review rotation" : "Review binding",
          async () => {
            const next = binding || {
              tenant: name.value,
              issuer: issuer.value,
              audience: service.value,
              profile: profile.id,
            };
            if (new TextEncoder().encode(key.value).length < 32 || /\s/.test(key.value))
              throw Object.assign(Error("Use at least 32 bytes without spaces."), { invalidControl: key });
            if (
              !(await confirmChange(
                binding ? "Replace the signing key" : "Bind this project copy",
                [
                  ...details(next.tenant, next.issuer, next.audience),
                  note(
                    binding
                      ? "The next start rejects tokens signed with the old key. Update the issuer too. Existing refresh sessions may remain valid."
                      : "This permanently locks one project copy to this database profile, tenant and JWT scope in the console. It replaces the access-token signing key. No records are moved or filtered.",
                  ),
                ],
                binding ? "Replace key" : "Bind deployment",
              ))
            )
              return false;
            const attempt = crypto.randomUUID();
            sessionStorage.setItem(pending, attempt);
            let saved = false;
            const targetURL = location.href;
            try {
              await request("/settings", {
                ...(binding
                  ? { action: "update", values: { JWT_SECRET: key.value } }
                  : { action: "bind-tenant", ...next, secret: key.value }),
                revision,
                confirmed: true,
                attempt,
              });
              sessionStorage.removeItem(pending);
              saved = true;
            } catch (e) {
              if (e.httpStatus === 422 || e.httpStatus === 409) {
                sessionStorage.removeItem(pending);
                throw e;
              }
            } finally {
              key.value = "";
            }
            // The host serializes the reads needed to reopen this deployment
            // with actions such as Start. Announce readiness once they settle.
            if (signal.aborted) return;
            await refresh();
            if (saved && location.href === targetURL)
              notify(binding ? "Signing key rotated." : "Tenant deployment bound.");
          },
        );
      };
      const tool = host
        ? goto("Manage server", "server")
        : !profile
          ? goto("Database connections", "connections")
          : binding
            ? button("Rotate signing key", "secret", edit)
            : primary("Bind tenant", "layers", edit);
      if (attempt && attempt !== state.tenantReceipt) tool.disabled = true;
      main.append(
        panel(
          "Dedicated deployment",
          "layers",
          tool,
          stack(
            badge(binding ? "Bound" : "Unbound"),
            ...(binding
              ? details(binding.tenant, binding.issuer, binding.audience)
              : [
                  note(
                    profile
                      ? "Active database profile · " +
                          profile.name +
                          ". Confirm this database belongs only to the intended tenant."
                      : "Activate a named database profile for this tenant before binding the project.",
                  ),
                ]),
            host ? note("Stop the managed server before changing the deployment.") : null,
            note(
              binding?.isolated
                ? "This deployment accepts signed requests for tenant " +
                    binding.tenant +
                    " and purpose " +
                    binding.purpose +
                    " only."
                : "Bind this project when it serves a single tenant. For multiple tenants, create isolated deployments from the shared project.",
            ),
            group(
              goto("Environment", "environment"),
              profile ? goto("Database connections", "connections") : null,
            ),
          ),
        ),
      );
      return;
    }
    main.append(
      panel(
        "Verified scope",
        "layers",
        goto("Environment", "environment"),
        stack(
          group(
            keyValue("Tenant", info.tenant),
            keyValue("Audience", info.audience),
            keyValue("Purpose", info.purpose),
          ),
          note(
            "The database and issuer must agree on tenant, audience and purpose. Service requests require mutual TLS.",
          ),
          ["sqlite", "postgres"].includes(design.database) && !ctx.workspace.deployment
            ? el(
                "details",
                { class: "adm-event" },
                el("summary", {}, "Offline tenant operations", icon("down")),
                note(design.database === "postgres"
                  ? "Export an encrypted archive, import into an empty destination or prepare a new schema for a restricted NOLOGIN role."
                  : "Export an encrypted archive or import it into a separate, empty SQLite database."),
                note("Stop the service and its workers. Ask the local operator to start the console with KIMEPOP_GUI_TENANT_OPERATIONS set to a private profile for this project."),
                note("Review one operation here. Credentials and traffic stay unchanged. See docs/CONSOLE-TENANT-OPERATIONS.md for setup and recovery."),
              )
            : null,
        ),
      ),
    );
    if (!info.tenant || !info.audience || !info.purpose) return;
    if (info.tenantOperations) {
      const { tenantTransfer } = await import("./tenant-transfer.js");
      if (signal.aborted) return;
      await tenantTransfer(ctx, {main, note, stack, confirmChange, error, badge, scope, copyId});
      if (signal.aborted) return;
      // Tenant policy runs generated service code. Never launch it as a
      // side effect of opening the host's private transfer review.
      const inspect = button("Open tenant policy", "arrow", async () => {
        inspect.disabled=true;
        try {
          await showTenantPolicy();
          entry.remove();
        } catch (problem) {
          inspect.disabled=false;
          status.textContent=problem.message;
        }
      });
      const status=el("p",{role:"status",class:"adm-note"});
      const entry=panel("Tenant policy","actor",inspect,stack(note("Run the service’s policy reader against the current database."),status));
      main.append(entry);
      return;
    }
    return showTenantPolicy();
  }
  async function showTenantPolicy() {
    const { profile, records } = await api({ action: "tenantShow" });
    if (signal.aborted) return;
    const tools =
      profile.state === "deactivated"
        ? null
        : button("Configure tenant", "sliders", () => {
            const display = textField(profile.displayName),
              operator = textField(),
              reason = textField(),
              limit = textField(profile.recordLimit),
              days = textField(profile.retentionDays),
              minimum = textField(profile.minimumRetentionDays ?? "", { inputmode: "numeric", maxlength: 5 }),
              holdId = textField("", { maxlength: 256 }),
              holdRef = textField("", { maxlength: 80 }),
              roles = multiline(json(profile.roles || {}));
            let state = profile.state || "active", holdModule = "", releaseHold = "";
            const holds = array(profile.holds);
            const candidates = modules.filter(m => m.domain !== "iam" && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(m.name));
            const moduleNames = Object.fromEntries([["", "No new hold"], ...candidates.map(m => [m.name, m.name])]);
            form(
              "Configure tenant",
              [
                label("Display name", display),
                label(
                  "State",
                  choose(
                    "State",
                    profile.version ? ["active", "suspended", "deactivated"] : ["active"],
                    state,
                    (v) => (state = v),
                  ),
                ),
                label("Record limit (0 is unlimited)", limit),
                label("Retention days", days),
                label("Minimum preservation days", minimum),
                note("Preservation prevents early deletion of records and attachments. Leave blank to keep the current minimum."),
                el("strong", {}, "Legal holds"),
                note("A hold blocks record changes and controlled downloads. Add or release one hold per review. A different operator must release it."),
                label("Hold module", picker("Hold module", moduleNames, holdModule, v => holdModule = v)),
                label("Held record ID", holdId),
                label("Hold reference", holdRef),
                ...(holds.length ? [label("Release hold", picker("Release hold",
                  Object.fromEntries([["", "Keep all holds"], ...holds.map(h =>
                    [h.reference, h.reference + " · " + h.module + " · " + h.id])]), "", v => releaseHold = v))] : []),
                label("Role grants (JSON)", roles),
                note("Tenant roles only narrow signed permissions. An empty object keeps issuer grants."),
                label("Operator ID", operator),
                label("Change reference", reason),
              ],
              "Review tenant",
              async () => {
                const next = {
                  tenant: info.tenant,
                  service: info.audience,
                  operator: operator.value,
                  reason: reason.value,
                  state,
                  version: profile.version + 1,
                  displayName: display.value,
                  recordLimit: Number(limit.value),
                  retentionDays: Number(days.value),
                  roles: parseObject(roles.value),
                };
                if (minimum.value.trim()) {
                  if (!/^\d{1,5}$/.test(minimum.value) || Number(minimum.value) > 36500)
                    throw Error("Enter 0 to 36,500 minimum preservation days.");
                  next.minimumRetentionDays = Number(minimum.value);
                }
                if (holdModule || holdId.value || holdRef.value) {
                  if (!holdModule || !holdId.value.trim() || !holdRef.value.trim())
                    throw Error("Choose a module and enter both the record ID and hold reference.");
                  if (releaseHold) throw Error("Place and release holds in separate reviews.");
                  next.placeHold = { module: holdModule, id: holdId.value.trim(), reference: holdRef.value.trim() };
                }
                if (releaseHold) {
                  const held = holds.find(h => h.reference === releaseHold);
                  if (!held?.placedBy || held.placedBy.toLowerCase() === operator.value.trim().toLowerCase())
                    throw Object.assign(Error("A different operator must release this hold."), {
                      invalidControl: operator,
                    });
                  next.releaseHold = releaseHold;
                }
                if (
                  !operator.value ||
                  !reason.value ||
                  ![next.recordLimit, next.retentionDays].every((n) => Number.isSafeInteger(n) && n >= 0)
                )
                  throw Error("Enter an operator, reference and non-negative limits.");
                if (
                  !(await confirmChange(
                    "Apply tenant policy",
                    [
                      note(
                        state === "deactivated"
                          ? "Deactivation is permanent."
                          : state === "suspended"
                            ? "Suspension blocks new requests and background work."
                            : "Check the allowed role grants and limits.",
                      ),
                      ...(releaseHold ? [code(holds.find(h => h.reference === releaseHold))] : []),
                      code(next),
                    ],
                    "Apply tenant policy",
                  ))
                )
                  return false;
                await run({ action: "tenantConfig", profile: next });
              },
              { drawer: true },
            );
          });
    main.append(
      panel(
        "Tenant policy",
        "actor",
        tools,
        stack(
          group(
            keyValue("Name", profile.displayName),
            keyValue("State", profile.state || "Unconfigured"),
            keyValue("Records", records),
            keyValue("Version", profile.version),
            keyValue("Minimum preservation", (profile.minimumRetentionDays ?? 0) + " days"),
            keyValue("Legal holds", array(profile.holds).length),
          ),
          ...array(profile.holds).map(h => keyValue(h.reference, h.module + " · " + h.id + " · " + h.placedBy)),
          code(profile.roles || {}),
        ),
      ),
    );
  }
  const loading = note("Loading " + view + "…");
  main.append(loading);
  try {
    await render();
  } catch (e) {
    onError(e);
  } finally {
    loading.remove();
  }
}
