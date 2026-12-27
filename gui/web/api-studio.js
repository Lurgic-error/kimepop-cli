import { responsiveChoices, focusChoice, el, button, action, input, label, picker, icon, checkbox, swaggerLink } from "./ui.js";
import { asBase64, documentPicker } from "./operations.js";

const note = (text) => el("p", { class: "adm-note" }, text);
const row = (...items) => el("div", { class: "adm-actions" }, ...items);
const primary = (title, glyph, onClick) => button(title, glyph, onClick, "primary");
const error = (message) => el("p", { role: "alert" }, message);
const json = (value) => JSON.stringify(value, null, 2);
const textArea = (text, attrs = {}) =>
  el("textarea", { autocomplete: "off", spellcheck: "false", ...attrs }, text);
const passcode = () => input("", { type: "password", maxlength: 8192, autocomplete: "off" });
const profiles = { session: "Current session", anonymous: "Anonymous", temporary: "Temporary bearer" };
const problemType = "application/problem+json";
const assertions = {
  list: "List of records",
  object: "Object",
  exists: "Field present",
  absent: "Field absent",
  equals: "Exact value",
  size: "Array length",
  denied: "Error without data",
};
const issues = {
  passed: "Passed",
  status: "Unexpected HTTP status",
  protected: "Protected field returned",
  denial: "Invalid error response",
  problem: "Problem details missing or invalid",
  envelope: "Invalid response format",
  assertion: "Response check failed",
  unavailable: "Service unavailable",
  timeout: "Time limit reached",
};
const remedies = {
  status: "Check the endpoint, access profile and expected HTTP status.",
  protected: "Review field access on the service before sharing its response.",
  denial: "Check that the service rejects this read without returning record data.",
  problem: "Check the service version and error format. Earlier services may return their usual JSON errors.",
  envelope: "Check the service response format against the endpoint documentation.",
  assertion: "Compare the response path and expected value with the test data.",
  unavailable: "Check the service in Server and verify its connection.",
  timeout: "Check service response times or split the collection into smaller runs.",
};
const variablesOf = (plan) => [
  ...new Set(
    [
      ...Object.values(plan.params).filter((key) => !(plan.generated && key === "missingId")),
      ...Object.values(plan.query),
      ...Object.values(plan.headers).filter((value) => value !== problemType),
      ...Object.values(plan.body),
      plan.expect?.variable,
    ].filter(Boolean),
  ),
];
const checkName = (e, problems) =>
  e
    ? "HTTP " +
      e.status +
      " · " +
      assertions[e.kind] +
      (problems && e.kind === "denied" ? " · Problem details" : "") +
      (e.path ? " at " + e.path : "") +
      (e.variable ? " · {{" + e.variable + "}}" : "")
    : "Manual review";
const variable = (value) => typeof value === "string" && value.match(/^\{\{([a-zA-Z]\w{0,62})\}\}$/)?.[1];
const template = (values) =>
  Object.fromEntries(
    Object.entries(values).map(([k, v]) => [
      k,
      variable(v) || k.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()),
    ]),
  );
const pretty = (values) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, "{{" + v + "}}"]));
function readJSON(control, section) {
  try {
    const value = JSON.parse(control.value.trim() || "{}");
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {}
  throw Object.assign(Error("Enter a JSON object for " + section + "."), { invalidControl: control });
}
function replace(value, variables, scalar = false) {
  const name = variable(value);
  if (name) {
    if (!Object.hasOwn(variables, name))
      throw Error("Supply " + name + " in Environment values under Request options.");
    const entry = variables[name];
    if (scalar && (entry === null || typeof entry === "object"))
      throw Error("Use a single value for " + name + ".");
    return scalar ? String(entry) : entry;
  }
  if (Array.isArray(value)) return value.map((v) => replace(v, variables, scalar));
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, replace(v, variables, scalar)]));
  return value;
}

export function requestSettings() {
  return {
    profile: "session",
    problemDetails: false,
    bearer: passcode(),
    variables: textArea("{}", { maxlength: 65536, "aria-label": "Environment values" }),
    headers: textArea("{}", { maxlength: 4096, "aria-label": "Request headers" }),
  };
}

function requestHeaders(settings, saved = false) {
  const headers = readJSON(settings.headers, "request headers");
  if (Object.keys(headers).some(key => key.toLowerCase() === "accept"))
    throw Object.assign(Error("Remove Accept here and use the Request problem details checkbox."), { invalidControl: settings.headers });
  return {
    ...(saved ? template(headers) : headers),
    ...(settings.problemDetails && { accept: problemType }),
  };
}

export function substitutions(settings, fileRequest = false) {
  const variables = readJSON(settings.variables, "environment values");
  const headers = fileRequest ? {} : requestHeaders(settings);
  return {
    simple: (value) => replace(value, variables, true),
    body: (value) => replace(value, variables),
    headers: replace(headers, variables, true),
    probe:
      settings.profile === "session"
        ? {}
        : {
            action: "studio",
            operation: "probe",
            profile: settings.profile,
            ...(settings.profile === "temporary" ? { bearer: settings.bearer.value.trim() } : {}),
          },
  };
}

export function applyTemplate(fields, plan) {
  const { settings } = fields;
  fields.fileRequest = plan.file;
  fields.file = null;
  for (const [key, name] of Object.entries(plan.params))
    fields.params[key].value =
      plan.generated && name === "missingId" ? crypto.randomUUID() : "{{" + name + "}}";
  fields.query.value = decodeURIComponent(new URLSearchParams(pretty(plan.query)).toString());
  fields.body.value = json(pretty(plan.body));
  fields.raw = true;
  settings.profile = plan.profile;
  settings.bearer.value = "";
  const { accept, ...headers } = plan.headers;
  settings.problemDetails = accept === problemType;
  settings.headers.value = json(pretty(headers));
  const names = variablesOf({ ...plan, expect: undefined });
  settings.expanded = names.length > 0 || plan.profile !== "session" || settings.problemDetails;
  settings.variables.value = "{}";
}

function studioTransfer(ctx, notice, confirmChange, otherWrite) {
  const key = "kimepop.operation." + location.hash;
  const { signal } = ctx;
  const send = (payload) => ctx.request("/operations", payload);
  let attempt,
    busy = false,
    editor;
  const pending = () => busy || !!attempt;
  const store = () => send({ action: "status" });
  const active = (id) => !signal.aborted && attempt === id;
  const verified = (file) => file && !file.transferring && (!file.mirror || file.mirror.state === "Verified");
  function clear(id) {
    try {
      if (sessionStorage.getItem(key) === id) sessionStorage.removeItem(key);
    } catch {}
    if (id === attempt) attempt = undefined;
  }
  function finish(id, message) {
    clear(id);
    notice.replaceChildren(note(message));
  }
  function unknown(
    message = "Outcome unknown. Check the previous console operation before continuing.",
    unsent,
  ) {
    const id = attempt;
    const check = button("Check status", "refresh", () => lookup(id));
    notice.replaceChildren(note(message), check);
    if (unsent)
      notice.append(
        button("Cancel unsent request", null, async () => {
          if (!active(id) || busy) return;
          const yes = await confirmChange(
            "Cancel unsent request",
            [
              note(
                "Block late delivery of one " +
                  (unsent === "link" ? "access grant" : "file upload") +
                  ". An operation already received will continue.",
              ),
              note("Request " + id),
            ],
            "Block delivery",
          );
          if (yes && active(id)) await lookup(id, true);
        }),
      );
    requestAnimationFrame(() => {
      if (check.isConnected && !document.querySelector("dialog[open]")) check.focus();
    });
  }
  async function lookup(id, cancel = false) {
    if (!active(id) || busy) return;
    busy = true;
    notice.replaceChildren(note("Checking the console receipt…"));
    try {
      const read = () => send({ action: "lookup", id, fileReceipt: true });
      let receipt = await (cancel ? send({ action: "cancelUnreceived", id, confirmed: true }) : read());
      if (!active(id)) return;
      // Late delivery won the lock. The cancellation response omits the file.
      // Read the committed receipt under its original ID without resubmitting.
      if (cancel && receipt.state === "received") {
        receipt = await read();
        if (!active(id)) return;
      }
      if (receipt.state === "cancelled")
        return finish(id, "Cancelled. Late delivery of the unsent request is blocked.");
      if (receipt.state === "rejected")
        return finish(
          id,
          "The console rejected this request before it started. Review the project and try again.",
        );
      if (receipt.state === "pending") return unknown("The console is still processing this request.");
      if (receipt.state === "unreceived" && ["upload", "link"].includes(receipt.operation))
        return unknown("No submission received yet. Check again or block late delivery.", receipt.operation);
      if (receipt.state !== "received" || !receipt.received) return unknown();
      if (!receipt.file || !["upload", "link"].includes(receipt.file.operation))
        return finish(
          id,
          "The console received the previous operation. Check the saved result in its original view.",
        );
      const state = await store();
      if (!active(id)) return;
      if (state.storageError) throw Error();
      const file = state.files.find((f) => f.id === receipt.file.id);
      if (!verified(file))
        return finish(
          id,
          "The console received the request. The original version is unavailable or still needs verification in File storage.",
        );
      const result =
        receipt.file.operation === "upload"
          ? "Upload confirmed."
          : file.grant
            ? "Access grant received."
            : "Access grant received but no longer active.";
      const use = button("Use recovered version", "check", () => {
        if (!active(id)) return;
        if (!editor?.accept(file)) {
          instruction.textContent = "Open an empty, compatible file request before using this version.";
          return;
        }
        finish(id, "Version selected. Review the target before sending a service request.");
      });
      const instruction = note(
        "Use the recovered version in an empty file request or dismiss this result. No service request was sent.",
      );
      notice.replaceChildren(
        note(
          result + " " + file.name + " · v" + file.version + " · " + file.type + " · " + file.size + " bytes",
        ),
        instruction,
        use,
        button("Dismiss result", null, () =>
          finish(id, "Result dismissed. The stored version is unchanged."),
        ),
      );
      use.focus();
    } catch {
      if (active(id)) unknown("Status unavailable. Check the same request again.");
    } finally {
      busy = false;
    }
  }
  async function submit(state, payload, current) {
    if (pending() || otherWrite()) throw Error("Check the previous operation before continuing.");
    if (!current() || signal.aborted) throw Error("The selection changed. No file operation was sent.");
    busy = true;
    try {
      const { id } = await send({ action: "reserveOperation", operation: payload.action });
      if (!id || !current() || signal.aborted)
        throw Error("The selection changed. No file operation was sent.");
      try {
        if (sessionStorage.getItem(key)) throw Error();
        sessionStorage.setItem(key, id);
      } catch {
        throw Error(
          "Nothing was submitted. Allow tab storage for receipt recovery or check the previous operation.",
        );
      }
      attempt = id;
      try {
        const result = await send({
          ...payload,
          id,
          prepared: true,
          confirmed: true,
          revision: ctx.workspace.revision,
          version: state.version,
        });
        if (!active(id)) return;
        const file =
          payload.action === "upload" ? result.files[0] : result.files.find((f) => f.id === payload.file);
        if (!file || result.storageError || !current()) return unknown();
        if (!verified(file))
          return finish(
            id,
            "The local version was stored. Verify its remote copy in File storage before continuing.",
          );
        clear(id);
        notice.replaceChildren();
        return file;
      } catch (e) {
        if (!active(id)) return;
        if (e.httpStatus && e.httpStatus < 500) {
          clear(id);
          throw e;
        }
        unknown();
      }
    } finally {
      busy = false;
    }
  }
  function restore() {
    try {
      attempt = sessionStorage.getItem(key);
    } catch {}
    if (attempt) unknown();
  }
  return { submit, restore, pending, store, verified, connect: (binding) => (editor = binding) };
}

// This view shares the project's protected session, request review, file
// storage, form guard, sortable grid and result drawer with record admin.
export function apiStudio({ ctx, main, info, call, ui, selected, open, clearBearer, writePending }) {
  const { grid, copyId, form, confirmChange, detail, keyValue, badge } = ui;
  const signal = ctx.signal;
  const tabs = { request: "Request", collections: "Collections", history: "History" };
  if (ctx.workspaceEndpoints) tabs.explorer = "Explorer";
  const selector = el("div", { class: "studio-selector", role: "group", "aria-label": "API testing views" });
  const work = el("div", { class: "studio-work" });
  const status = el("div", { class: "studio-feedback", role: "status" });
  const fileStatus = el("div", { class: "studio-feedback", role: "status" });
  const Request = el("div", { class: "studio-work" });
  const other = el("div", { class: "studio-work" });
  const container = el(
    "div",
    { class: "studio" },
    el(
      "div",
      { class: "studio-tools" },
      selector,
      row(
        swaggerLink(info.host, info.swagger),
        button("Documentation", "book", () => ctx.go("docs")),
      ),
    ),
    status,
    fileStatus,
    work,
  );
  const pendingKey = "kimepop.studio." + info.scope;
  let pending,
    book,
    active,
    collection,
    epoch = 0;
  const command = (operation, options = {}) => call({ action: "studio", operation, ...options });
  const requests = () => book.requests.filter((r) => r.collection === collection);
  try {
    pending = sessionStorage.getItem(pendingKey);
  } catch {}
  // File storage owns its receipt. A service request and a library change
  // keep separate approvals and receipts. Never remember a file or record.
  const transfer = studioTransfer(ctx, fileStatus, confirmChange, () => !!pending || writePending());
  for (const [key, title] of Object.entries(tabs)) {
    const tab = button(title, null, () => show(key));
    tab.dataset.studio = key;
    selector.append(tab);
  }
  responsiveChoices(selector);
  function issue(e) {
    if (!signal.aborted && !pending)
      status.replaceChildren(
        error(e.message),
        button("Refresh library", null, () => show(active, true)),
      );
  }
  async function load(refresh = false) {
    if (!book || refresh) book = await command("library");
    signal.throwIfAborted();
    return book;
  }
  async function show(key, refresh = false) {
    if (!Object.hasOwn(tabs, key) || signal.aborted) return;
    const ticket = ++epoch;
    if (!pending && (key !== active || refresh)) status.replaceChildren();
    if (key !== "request") clearBearer();
    active = key;
    const url = new URL(location.href);
    if (key === "request") url.searchParams.delete("studio");
    else url.searchParams.set("studio", key);
    history.replaceState(history.state, "", url);
    for (const tab of selector.querySelectorAll("[data-studio]")) tab.setAttribute("aria-pressed", String(tab.dataset.studio === key));
    work.replaceChildren(key === "request" ? Request : other);
    if (key === "request" && refresh && !pending) {
      // Keep the request draft intact. A refused save leaves an obsolete
      // collection version which must not be reused, even if this read fails.
      book = undefined;
      status.replaceChildren(note("Refreshing library…"));
      try {
        await load();
        if (ticket !== epoch || pending) return;
        status.replaceChildren(note("Library refreshed."));
      } catch (e) {
        if (ticket === epoch) issue(e);
      }
      if (!signal.aborted && ticket === epoch && !pending && document.activeElement === document.body)
        focusResult(status.querySelector("button") || selector);
      return;
    }
    if (key !== "request") {
      other.replaceChildren(
        note(key === "explorer" ? "Reading workspace endpoints…" : "Loading saved checks…"),
      );
      try {
        if (key === "explorer") {
          const directory = await ctx.workspaceEndpoints.load();
          if (!signal.aborted && ticket === epoch) explorer(directory);
          return;
        }
        await load(refresh);
        if (signal.aborted || ticket !== epoch) return;
        if (key === "history") historyGrid();
        else collections();
      } catch (e) {
        if (!signal.aborted && ticket === epoch)
          other.replaceChildren(
            error(e.message),
            button("Retry", null, () => show(key, true)),
          );
      }
    }
  }
  function explorer(directory, focus) {
    const services = directory.services;
    const filter = history.state?.apiService ?? "";
    const selectedModule = history.state?.apiModule ?? "";
    function filterBy(service, module, control) {
      history.replaceState({ ...history.state, apiService: service, apiModule: module, apiReturn: null }, "");
      explorer(directory, control);
    }
    if (filter && !services.some((s) => s.name === filter)) {
      other.replaceChildren(
        error("This service is no longer available in the workspace."),
        button("Show all services", null, () => filterBy("", "", "service")),
      );
      return;
    }
    const scope = services.filter((s) => !filter || s.name === filter);
    const modules = [...new Set(scope.flatMap((s) => s.endpoints.map((r) => r.module)))].sort();
    if (selectedModule && !modules.includes(selectedModule)) {
      other.replaceChildren(
        error("This module is no longer available in the selected services."),
        button("Show all modules", null, () => filterBy(filter, "", "module")),
      );
      return;
    }
    const select = picker(
      "Service filter",
      Object.fromEntries([["", "All services"], ...services.map((s) => [s.name, s.name])]),
      filter,
      (name) => filterBy(name, name === filter ? selectedModule : "", "service"),
    );
    const moduleFilter = picker(
      "Module filter",
      Object.fromEntries([["", "All modules"], ...modules.map((name) => [name, name])]),
      selectedModule,
      (name) => filterBy(filter, name, "module"),
    );
    const entries = scope.flatMap((s) =>
      s.endpoints
        .filter((r) => !selectedModule || r.module === selectedModule)
        .map((r) => ({
          ...r,
          service: s.name,
          revision: s.revision,
          runtime: s.runtime === "go" ? "Go" : "Node.js",
          key: r.operationKey || s.name + " " + r.module + " " + r.id,
        })),
    );
    const table = grid({
      title: "Workspace endpoints",
      glyph: "book",
      key: "apiDirectory." + filter + (selectedModule ? ":" + selectedModule : ""),
      items: entries,
      pageSize: 20,
      tool: el("div", { class: "studio-filters" }, select, moduleFilter),
      returnKey: (r) => r.key,
      description:
        "Paths use the generated prefix. Opening an endpoint loads that service’s configured path and its own account. No request is sent.",
      empty: "No generated endpoints in this selection.",
      columns: [
        { key: "service", title: "Service" },
        { key: "runtime", title: "Runtime" },
        { key: "module", title: "Module" },
        { key: "id", title: "Endpoint" },
        ...(entries.some(entry => entry.operationKey) ? [{
          key: "operationKey", title: "Operation ID",
          draw: entry => entry.operationKey ? el("code", {}, entry.operationKey) : "—",
        }] : []),
        {
          title: "Request",
          draw: (entry) => {
            const go = button("Open", null, async () => {
              go.disabled = true;
              const tick = epoch;
              try {
                history.replaceState(
                  {
                    ...history.state,
                    apiReturn: entry.key,
                    apiScroll: document.querySelector("#editor").scrollTop,
                  },
                  "",
                );
                const target = await ctx.workspaceEndpoints.open(
                  entry,
                  directory.revision,
                  () => epoch === tick,
                );
                if (target && epoch === tick && !signal.aborted && (await open(target)))
                  await show("request");
              } catch (e) {
                if (!signal.aborted && epoch === tick) issue(e);
              } finally {
                go.disabled = false;
              }
            });
            go.setAttribute("aria-label", "Open " + entry.service + " " + entry.id);
            return go;
          },
        },
      ],
    });
    other.replaceChildren(table);
    if (focus === "service") select.focus();
    if (focus === "module") moduleFilter.focus();
    const back = history.state?.apiReturn;
    if (back) {
      const row = [...other.querySelectorAll("[data-return-key]")].find((e) => e.dataset.returnKey === back);
      if (row) {
        document.querySelector("#editor").scrollTop = history.state.apiScroll || 0;
        row.querySelector("button")?.focus({ preventScroll: true });
      } else {
        status.replaceChildren(note("The previous endpoint is no longer in this selection."));
        select.focus({ preventScroll: true });
      }
      history.replaceState({ ...history.state, apiReturn: null }, "");
    }
  }
  function clearPending() {
    pending = null;
    try {
      sessionStorage.removeItem(pendingKey);
    } catch {}
  }
  // Wait for the confirmation form to close before directing focus to the result.
  function focusResult(control) {
    requestAnimationFrame(() => {
      if (signal.aborted || !control?.isConnected || document.querySelector("dialog[open]")) return;
      if (control === selector) focusChoice(selector);
      else control.focus();
    });
  }
  function runOutcome(id) {
    const run = book.history.find((r) => r.id === id);
    if (!run) {
      status.replaceChildren(note("Run confirmed. Its report is no longer in the latest 50 runs."));
      return;
    }
    const failed = run.results.filter((r) => !r.passed).length;
    const summary =
      run.collection + " · " + (run.results.length - failed) + " passed · " + failed + " failed";
    const view = button("Open run report", "book", () => report(run, view));
    view.setAttribute("aria-description", summary);
    status.replaceChildren(el("strong", { class: failed ? "studio-failed" : "" }, summary), view);
    focusResult(view);
  }
  function recovery(message) {
    const id = pending;
    const check = button("Check status", "refresh", async () => {
      if (!id || pending !== id) return;
      check.disabled = true;
      let confirmed = false;
      try {
        const receipt = await command("receipt", { id });
        if (signal.aborted || pending !== id) return;
        if (receipt.id !== id) throw Error("Receipt mismatch.");
        if (receipt.state === "complete") {
          // Keep the same attempt across a second interruption while retrieving the result.
          confirmed = true;
          await load(true);
          if (signal.aborted || pending !== id) return;
          clearPending();
          await show(receipt.operation === "run" ? "history" : "collections");
          if (receipt.operation === "run") runOutcome(id);
          else status.replaceChildren(note("Confirmed. The saved library is up to date."));
        } else if (receipt.state === "pending") recovery("Still running. Check this attempt again shortly.");
        else if (receipt.state === "unconfirmed") {
          await load(true);
          if (signal.aborted || pending !== id) return;
          await show("collections");
          const retry = recovery(
            "No receipt found. Review saved requests and history before starting another action.",
          );
          status.append(
            button("I checked the library", null, () => {
              if (pending !== id || retry.disabled) return;
              clearPending();
              status.replaceChildren();
              focusResult(selector);
            }),
          );
        } else throw Error("Unexpected receipt state.");
      } catch {
        if (!signal.aborted && pending === id)
          recovery(
            confirmed
              ? "Operation confirmed. Could not load the results. Check status again."
              : "Status unavailable. Keep this attempt and check again.",
          );
      }
    });
    status.replaceChildren(note(message), check);
    focusResult(check);
    return check;
  }
  async function save(operation, options, success) {
    if (transfer.pending()) throw Error("Check the file operation before saving or running a collection.");
    if (pending) throw Error("Check the previous operation before continuing.");
    const id = crypto.randomUUID();
    try {
      sessionStorage.setItem(pendingKey, id);
    } catch {
      throw Error("Allow session storage for receipt recovery.");
    }
    pending = id;
    status.replaceChildren(note(operation === "run" ? "Running the collection…" : "Saving the library…"));
    try {
      book = await command(operation, { id, confirmed: true, version: book.version, ...options });
    } catch (e) {
      if ([409, 422].includes(e.httpStatus)) {
        clearPending();
        status.replaceChildren(
          note("Changes were not saved."),
          button("Refresh library", null, () => show(active, true)),
        );
        throw e;
      }
      recovery("Outcome unknown. Check this attempt before starting another action.");
      return;
    }
    clearPending();
    if (signal.aborted) return;
    collection = options.collection || options.request?.collection || collection;
    await show(operation === "run" ? "history" : "collections");
    if (operation === "run") runOutcome(id);
    else {
      status.replaceChildren(note(success));
      focusChoice(selector);
    }
  }
  function remember(fields, route, requestFailure) {
    return button("Save request", "save", async (e) => {
      const trigger = e.currentTarget;
      trigger.disabled = true;
      try {
        await load();
        if (signal.aborted || selected() !== route || !trigger.isConnected) return;
        const title = input("", { maxlength: 60, required: "", placeholder: "List products" });
        const group = input(collection || "", { maxlength: 60, required: "", placeholder: "Inventory" });
        const expected = input("200", { type: "number", min: 200, max: 499, required: "" });
        const field = input("data", { maxlength: 256 });
        const comparison = input("expected", { maxlength: 63 });
        const read = route.method === "GET";
        const current = info.modules.find((m) => m.name === route.module);
        let kind =
          fields.settings.profile === "anonymous"
            ? "denied"
            : current?.base === route.path
              ? "list"
              : "object";
        expected.value = kind === "denied" ? "401" : "200";
        const body = el("div", { class: "studio-fields" });
        function rules() {
          body.replaceChildren(
            label("Expected status", expected),
            label(
              "Response check",
              picker("Response check", assertions, kind, (key) => {
                kind = key;
                if (kind === "denied" && Number(expected.value) < 400) expected.value = "403";
                if (kind !== "denied" && Number(expected.value) >= 400) expected.value = "200";
                updateRule();
              }),
            ),
          );
        }
        function updateRule() {
          body.querySelectorAll(".studio-extra").forEach((node) => node.remove());
          if (kind !== "denied") {
            const element = label("Response path", field);
            element.classList.add("studio-extra");
            body.append(element);
          }
          if (["size", "equals"].includes(kind)) {
            const element = label("Expected variable", comparison);
            element.classList.add("studio-extra");
            body.append(element);
          }
        }
        rules();
        updateRule();
        const file = fields.fileRequest;
        const rawQuery = new URLSearchParams(file ? "" : fields.query.value);
        if (rawQuery.size !== new Set(rawQuery.keys()).size)
          return requestFailure("Use each query parameter once.", fields.query);
        const request = {
          route: route.id,
          profile: fields.settings.profile,
          params: template(Object.fromEntries(Object.entries(fields.params).map(([k, v]) => [k, v.value]))),
          query: template(Object.fromEntries(rawQuery)),
          ...(file
            ? { file, headers: {}, body: {} }
            : {
                headers: requestHeaders(fields.settings, true),
                body: read ? {} : template(readJSON(fields.body, "request body")),
              }),
        };
        const keys = variablesOf(request);
        const edition = epoch;
        const review = el("p", { class: "adm-note", role: "status", hidden: "" });
        let refreshRequired = false;
        const valid = () => !signal.aborted && editor.open && trigger.isConnected &&
          epoch === edition && selected() === route && !pending;
        const editor = form(
          "Save request",
          [
            note(route.id + " · " + profiles[request.profile]),
            ...(request.headers.accept ? [note("Request problem details for errors.")] : []),
            label("Request name", title),
            label("Collection name", group),
            ...(read ? [body] : [note("Writes stay manual and require a separate review each time.")]),
            ...(file ? [note(fileLabel(file) + ". Select the file and review the record each time.")] : []),
            note(
              "Use non-sensitive names. Request values, files and credentials stay out of the saved template.",
            ),
            ...(keys.length ? [note("Variables · " + keys.join(", "))] : []),
            review,
          ],
          () => refreshRequired ? "Refresh library" : "Save request",
          async () => {
            if (!valid()) throw Error("Reopen this request with the current service and endpoint.");
            review.hidden = true;
            if (refreshRequired) {
              // A version conflict is a confirmed refusal. Read in the same
              // session, keep all inputs and require a separate save.
              let latest;
              try {
                latest = await command("library");
              } catch (error) {
                if (error.httpStatus) throw error;
                throw Error("Could not refresh the library. Check the connection and try again.");
              }
              if (!valid()) throw Error("Reopen this request with the current service and endpoint.");
              book = latest;
              refreshRequired = false;
              status.replaceChildren(note("Library refreshed."));
              review.textContent = "Library refreshed. Review the request and save when ready.";
              review.hidden = false;
              requestAnimationFrame(() => { if (valid()) title.focus(); });
              return false;
            }
            return save(
              "save",
              {
                request: {
                  ...request,
                  name: title.value.trim(),
                  collection: group.value.trim(),
                  ...(read
                    ? {
                        expect: {
                          kind,
                          status: Number(expected.value),
                          ...(kind === "denied" ? {} : { path: field.value.trim() }),
                          ...(["size", "equals"].includes(kind) ? { variable: comparison.value.trim() } : {}),
                        },
                      }
                    : {}),
                },
              },
              "Request saved.",
            ).catch((error) => {
              // The host returns plain text for a stale library and other
              // validation errors. Only a version conflict needs a new read.
              refreshRequired = error.httpStatus === 422 && error.message.startsWith("The collection changed.");
              throw error;
            });
          },
          { wide: true },
        );
      } catch (e) {
        if (e.invalidControl) requestFailure(e.message, e.invalidControl);
        else issue(e);
      } finally {
        trigger.disabled = false;
      }
    });
  }

  function generate() {
    const modules = info.modules.filter(
      (m) =>
        m.base &&
        m.idField &&
        m.domain !== "iam" &&
        info.routes.some(
          (r) =>
            r.method === "GET" && r.module === m.name && r.path === m.base && r.permission && !r.contract,
        ),
    );
    if (!modules.length) return issue(Error("Generate a business collection with list access first."));
    let module = modules.find((m) => m.name === selected().module) || modules[0];
    const name = input("", { required: "", maxlength: 60, placeholder: "Inventory" });
    const plan = el("div", { class: "studio-fields" });
    let extra = "none";
    let includeRecord = false;
    const record = checkbox(
      "Check an existing test record",
      false,
      (value) => {
        includeRecord = value;
        preview();
      },
      true,
    );
    function preview() {
      const detail = info.routes.some(
        (r) =>
          r.method === "GET" &&
          r.module === module.name &&
          r.path === module.base + "/{" + module.idField + "}",
      );
      const files = info.routes.some(
        (r) =>
          r.method === "GET" &&
          r.module === module.name &&
          r.path === module.base + "/{" + module.idField + "}/files",
      );
      record.hidden = !detail;
      if (!detail) {
        includeRecord = false;
        record.querySelector("input").checked = false;
      }
      plan.replaceChildren(
        note("Read the collection and check the response shape, including protected fields."),
        ...(!info.dev
          ? [note("Expect an anonymous read to return HTTP 401 without record data.")]
          : [note("Development access is enabled. Anonymous denial cannot be verified.")]),
        ...(detail ? [note("Read a random missing record and expect HTTP 404.")] : []),
        ...(includeRecord
          ? [
              note(
                "Supply recordId at run time. The response must contain that exact ID." +
                  (files
                    ? " Also verify the attachment list" + (info.dev ? "." : " and its anonymous denial.")
                    : ""),
              ),
            ]
          : []),
        ...(extra !== "none"
          ? [
              note(
                extra === "forbidden"
                  ? "Use a different credential without this permission, role or scope. Expect HTTP 403."
                  : "Use a revoked or expired test credential. Expect HTTP 401.",
              ),
            ]
          : []),
      );
    }
    preview();
    form(
      "Generate checks",
      [
        label(
          "Module",
          picker(
            "Test module",
            Object.fromEntries(modules.map((m) => [m.name, m.name])),
            module.name,
            (value) => {
              module = modules.find((m) => m.name === value);
              preview();
            },
          ),
        ),
        label("Collection name", name),
        ...(!info.dev
          ? [
              label(
                "Second credential",
                picker(
                  "Second credential",
                  {
                    none: "No second credential",
                    forbidden: "Restricted access",
                    unauthenticated: "Invalid credential",
                  },
                  extra,
                  (value) => {
                    extra = value;
                    preview();
                  },
                ),
              ),
            ]
          : []),
        record,
        plan,
        note("Creates saved GET checks. Running them needs a test account with read access."),
      ],
      "Create checks",
      () =>
        save(
          "generate",
          { module: module.name, collection: name.value.trim(), extra, includeRecord },
          "Checks created.",
        ),
    );
  }
  function run() {
    const cases = requests();
    const reads = cases.filter((p) => p.expect);
    const variables = [...new Set(reads.flatMap(variablesOf))];
    const env = textArea("{}", {
      maxlength: 65536,
      placeholder: '{"limit": 5}',
      "aria-label": "Run variables",
    });
    const temp = reads.some((r) => r.profile === "temporary");
    const bearer = passcode();
    const manual = cases.length - reads.length;
    const contents = [
      note(
        collection +
          " · " +
          reads.length +
          (reads.length === 1 ? " read check" : " read checks") +
          skipped(manual),
      ),
      ...reads.map((plan) =>
        keyValue(plan.name, plan.route + " · " + profiles[plan.profile] + " · " + checkName(plan.expect, plan.headers.accept)),
      ),
      ...(variables.length
        ? [
            note("Supply these JSON values for this run only · " + variables.join(", ")),
            label("Run variables", env),
          ]
        : []),
      ...(temp
        ? [
            label("Temporary bearer", bearer),
            note("Only temporary requests use this credential. It is never saved."),
          ]
        : []),
    ];
    form(
      "Run collection",
      contents,
      "Run checks",
      () =>
        save("run", {
          collection,
          variables: readJSON(env, "run variables"),
          ...(temp ? { bearer: bearer.value.trim() } : {}),
        }),
      { drawer: reads.length > 4 },
    );
  }

  function collections() {
    const labels = [...new Set(book.requests.map((r) => r.collection))];
    if (!labels.includes(collection)) collection = labels[0];
    const make = button("Generate checks", "plus", generate);
    const block = grid({
      title: "Saved requests",
      glyph: "folder",
      items: requests(),
      key: "studio." + collection,
      tool: row(
        make,
        ...(requests().some((r) => r.expect) && info.host ? [primary("Run collection", "arrow", run)] : []),
      ),
      description: !info.host
        ? "Start the service from Server to run saved checks."
        : requests().length
          ? "Runs include all saved reads in this collection. Writes need a separate review."
          : undefined,
      empty: "Save a request or generate checks for a module to start a collection.",
      columns: [
        { key: "name", title: "Name" },
        { key: "route", title: "Endpoint" },
        { key: "profile", title: "Access", draw: (r) => profiles[r.profile] },
        { title: "Check", draw: (r) => r.file ? "Manual review · " + fileLabel(r.file) : checkName(r.expect, r.headers.accept) },
        {
          title: "Actions",
          draw: (r) =>
            row(
              button("Open", null, async () => {
                try {
                  if (await open(r)) await show("request");
                } catch (e) {
                  issue(e);
                }
              }),
              action("Remove " + r.name, "trash", async () => {
                if (
                  await confirmChange(
                    "Remove saved request",
                    [
                      note("Remove 1 template from " + r.collection + "."),
                      keyValue(r.name, r.route),
                      note("Past test results will remain available."),
                    ],
                    "Remove request",
                  )
                ) {
                  try {
                    await save("remove", { requestId: r.id }, "Request removed.");
                  } catch (e) {
                    issue(e);
                  }
                }
              }),
            ),
        },
      ],
    });
    const filter = labels.length
      ? picker(
          "Collection",
          Object.fromEntries(labels.map((value) => [value, value])),
          collection,
          (value) => {
            collection = value;
            collections();
            other.querySelector(".picker")?.focus();
          },
        )
      : null;
    other.replaceChildren(...(filter ? [label("Collection", filter)] : []), block);
  }
  function skipped(count) {
    return count ? " · " + count + (count === 1 ? " manual write skipped" : " manual writes skipped") : "";
  }
  function report(value, trigger) {
    const download = button("Download report", "download", () => {
      const href = URL.createObjectURL(new Blob([json(value) + "\n"], { type: "application/json" }));
      const link = el("a", { href, download: "api-run-" + value.id + ".json" });
      link.click();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
    });
    function resultRow(result) {
      const outcome = badge(issues[result.reason]);
      const message = error("");
      if (!result.passed) outcome.classList.add("studio-failed");
      const plan =
        !result.passed &&
        book.requests.find(
          (r) =>
            r.id === result.id &&
            r.collection === value.collection &&
            r.route === result.route &&
            r.profile === result.profile &&
            info.routes.some((route) => route.id === r.route && route.module === result.module),
        );
      const inspect = plan
        ? button("Inspect request", null, async () => {
            inspect.disabled = true;
            try {
              if (!(await open(plan)) || signal.aborted) return;
              dialog.close();
              await show("request");
              Request.querySelector('[aria-label^="Endpoint ·"]')?.focus();
            } catch (e) {
              message.textContent = e.message;
            } finally {
              inspect.disabled = false;
            }
          })
        : null;
      inspect?.setAttribute("aria-description", result.name + " · Opens the saved template without sending.");
      return el(
        "div",
        { class: "studio-result" },
        keyValue(result.name, result.route + " · " + profiles[result.profile]),
        note("Expected " + checkName(result.expect, result.problemDetails)),
        row(
          outcome,
          note(
            result.status == null
              ? "No response"
              : "Received HTTP " + result.status + " · " + result.duration + " ms",
          ),
        ),
        remedies[result.reason] ? note(remedies[result.reason]) : null,
        inspect,
        inspect ? message : null,
      );
    }
    const dialog = detail("Test report", [
      keyValue("Collection", value.collection),
      copyId(value.id),
      note(new Date(value.at).toLocaleString() + " · " + value.duration + " ms" + skipped(value.manual)),
      ...value.results.map(resultRow),
      note("Downloads every result from this run. Responses and credentials are excluded."),
      download,
    ]);
    dialog.addEventListener(
      "close",
      () => {
        if (trigger?.isConnected) trigger.focus({ preventScroll: true });
      },
      { once: true },
    );
  }
  function historyGrid() {
    const runs = book.history.map((value) => ({
      ...value,
      passed: value.results.filter((x) => x.passed).length,
    }));
    other.replaceChildren(
      grid({
        title: "Test history",
        glyph: "timeOnly",
        items: runs,
        description: "The latest 50 runs in this project and tenant. Open a report for each response check.",
        columns: [
          { key: "collection", title: "Collection" },
          { key: "at", title: "Started", draw: (r) => new Date(r.at).toLocaleString() },
          { key: "passed", title: "Checks passed", draw: (r) => badge(r.passed + " / " + r.results.length) },
          { key: "duration", title: "Time (ms)" },
          {
            title: "Results",
            draw: (r) => {
              const view = button("View report", null, () =>
                report(
                  book.history.find((v) => v.id === r.id),
                  view,
                ),
              );
              view.setAttribute("aria-description", r.collection + " · " + new Date(r.at).toLocaleString());
              return view;
            },
          },
        ],
        empty: "Run a collection to see its results here.",
      }),
    );
  }
  function options(r, fields, reset) {
    const settings = fields.settings;
    const options = el("div", { class: "studio-fields" });
    const advanced = button(
      "Request options",
      null,
      () => {
        settings.expanded = !settings.expanded;
        expand();
      },
      "studio-disclosure",
    );
    advanced.append(icon("down"));
    const expand = () => {
      options.hidden = !settings.expanded;
      advanced.setAttribute("aria-expanded", String(!options.hidden));
    };
    const temporary = label("Temporary bearer", settings.bearer);
    function access() {
      temporary.hidden = settings.profile !== "temporary";
      if (temporary.hidden) settings.bearer.value = "";
    }
    if (r.method === "GET" && !info.dev)
      options.append(
        label(
          "Authentication",
          picker("Authentication", profiles, settings.profile, (value) => {
            settings.profile = value;
            access();
            reset();
          }),
        ),
        temporary,
      );
    options.append(
      note(
        fields.fileRequest
          ? "Use {{name}} for the record ID. Supply its value here for this request only."
          : "Reference a value with {{name}} in a query, path, header or JSON field. Values stay in this editor.",
      ),
      label("Environment values", settings.variables),
    );
    if (!fields.fileRequest)
      options.append(
        note("Use a JSON object with accept-language, if-match, if-none-match or prefer."),
        label("Request headers", settings.headers),
        checkbox("Request problem details", settings.problemDetails, (checked) => {
          settings.problemDetails = checked;
          reset();
        }, true),
        note("Ask for application/problem+json. Saved error checks require that format."),
      );
    access();
    expand();
    return [advanced, options];
  }
  function fileLabel(file) {
    return file.kind === "multipart" ? "Multipart upload" : "File reference · " + file.field;
  }
  function destinations(route) {
    const module = info.modules.find((m) => m.name === route.module);
    if (
      !module?.attachmentReader ||
      module.upload ||
      module.domain === "iam" ||
      !info.nodeGuard ||
      route.method !== "PATCH" ||
      route.path !== module.base + "/{" + module.idField + "}" ||
      !info.routes.some((r) => r.module === module.name && r.method === "GET" && r.path === route.path)
    )
      return [];
    return module.fields.filter((f) => !f.array && ["file", "image", "document"].includes(f.type));
  }
  function checkTemplate(route, plan) {
    if (!Object.hasOwn(plan, "file")) return;
    const module = info.modules.find((m) => m.name === route.module);
    const valid =
      plan.file?.kind === "multipart"
        ? module?.upload &&
          route.method === "POST" &&
          route.path === module.base + "/{" + module.idField + "}/files"
        : plan.file?.kind === "reference" && destinations(route).some((f) => f.name === plan.file.field);
    if (!valid || plan.profile !== "session")
      throw Error(
        "This file destination changed. Review the current record fields before creating a request.",
      );
  }
  function bodyMode(fields, choices, update) {
    if (!choices.length) return [];
    const group = el("div", {
      class: "studio-selector studio-body-mode",
      role: "group",
      "aria-label": "Request body",
    });
    for (const [title, reference] of [
      ["JSON", false],
      ["Stored file", true],
    ]) {
      const selected = !!fields.fileRequest === reference;
      const choose = button(title, null, () => {
        if (selected) return;
        fields.file = null;
        if (reference)
          fields.fileRequest = { kind: "reference", field: fields.previousDestination ?? choices[0].name };
        else {
          fields.previousDestination = fields.fileRequest.field;
          fields.fileRequest = null;
        }
        update();
        const mode = Request.querySelector(".studio-body-mode");
        if (mode) focusChoice(mode);
      });
      choose.setAttribute("aria-pressed", String(selected));
      group.append(choose);
    }
    return [responsiveChoices(group)];
  }
  function attachment(fields, choices, reset, requestFailure) {
    const reference = fields.fileRequest.kind === "reference";
    const current = el("div", { class: "studio-fields studio-file" });
    const route = selected();
    const module = info.modules.find((m) => m.name === route.module);
    const imageOnly = () => choices.find((f) => f.name === fields.fileRequest?.field)?.type === "image";
    const record = () =>
      substitutions(fields.settings, true).simple(fields.params[module.idField].value.trim());
    const focus = () => current.querySelector("button")?.focus();
    transfer.connect({
      accept(file) {
        if (!current.isConnected || fields.file || (imageOnly() && !file.type.startsWith("image/")))
          return false;
        fields.file = file;
        paint();
        reset();
        focus();
        return true;
      },
    });
    const destination = reference
      ? label(
          "Record field",
          picker(
            "Record field",
            Object.fromEntries(choices.map((f) => [f.name, f.name + " (" + f.type + ")"])),
            fields.fileRequest.field,
            (field) => {
              if (fields.fileRequest.field === field) return;
              fields.fileRequest = { kind: "reference", field };
              fields.file = null;
              paint();
              reset();
            },
          ),
        )
      : null;
    function storeDialog(state, valid) {
      const { storage, providers } = state;
      const remote = storage.provider && storage.provider !== "local";
      const profile =
        remote && providers.find((p) => p.id === storage.provider && p.binding === storage.binding);
      if (remote && !profile)
        throw Error("The storage provider changed. Review File storage before uploading.");
      const types = storage.types.filter((type) => !imageOnly() || type.startsWith("image/"));
      if (!types.length) throw Error("File storage does not allow images. Choose a compatible field.");
      const doc = documentPicker("File", types.join(","), storage.limit);
      const input = doc.ui.querySelector("input");
      const modal = form(
        "Upload file",
        [
          note(
            "One file up to " +
              storage.limit.toLocaleString() +
              " bytes. A repeated name creates a separate version.",
          ),
          doc.ui,
          note(
            "Store privately in this console" +
              (profile ? " and send one copy to S3 · " + profile.label : "") +
              "." +
              (storage.days ? " Deletion is blocked for " + storage.days + " days." : "") +
              " No record will change.",
          ),
        ],
        "Store file",
        async () => {
          const file = doc.read();
          if (!types.includes(file.type))
            throw Object.assign(Error("Choose a file in one of the allowed formats."), {
              invalidControl: input,
            });
          modal.querySelector('button[type="submit"]').textContent = "Storing file…";
          doc.ui.inert = true;
          try {
            const data = asBase64(new Uint8Array(await file.arrayBuffer()));
            const stored = await transfer.submit(
              state,
              {
                action: "upload",
                profileBinding: storage.binding || "",
                name: file.name,
                type: file.type,
                data,
              },
              () => valid() && modal.open && input.files[0] === file,
            );
            if (stored && valid()) {
              fields.file = stored;
              paint();
              reset();
            }
          } finally {
            doc.ui.inert = false;
          }
        },
      );
      modal.classList.add("studio-upload");
      modal.querySelector('button[type="submit"]').setAttribute("aria-live", "polite");
      return modal;
    }
    async function grantDialog(state, valid) {
      const file = fields.file;
      const recordId = record();
      if (!/^[a-z0-9][a-z0-9_.@:-]{0,127}$/i.test(recordId))
        throw Object.assign(Error("Enter the target record identifier first."), {
          invalidControl: fields.params[module.idField],
        });
      if (state.server.status !== "Running" || state.server.origin !== info.host)
        throw Error("Reopen the current running service and review the record.");
      const version = state.files.find((f) => f.id === file.id);
      if (!transfer.verified(version) || version.sha256 !== file.sha256 || version.grant)
        throw Error("The file or its grant changed. Choose the current version in File storage.");
      const review = {
        action: "reference-review",
        module: module.name,
        field: fields.fileRequest.field,
        recordId,
        fileId: file.id,
        sha256: file.sha256,
        archiveScope: info.archiveScope,
      };
      const checked = await call(review);
      if (!valid() || record() !== recordId) return;
      const actor = input("", { required: "", maxlength: 128, autocomplete: "off" });
      const modal = form(
        "Grant access",
        [
          keyValue("Stored file", file.name + " · v" + file.version + " · " + file.size + " bytes"),
          keyValue("Record", module.name + " · " + recordId + " · v" + checked.version),
          label("User ID", actor),
          note(
            "Enter the account ID that will send the request. Access lasts 15 minutes for this user and record on this server.",
          ),
          note(
            "Granting access retains this private version indefinitely, even after revocation. The record is unchanged until you send the service request.",
          ),
        ],
        "Grant access",
        async () => {
          const user = actor.value.trim();
          if (!/^[a-zA-Z0-9_.@:-]{1,128}$/.test(user))
            throw Object.assign(Error("Enter a valid account ID."), { invalidControl: actor });
          modal.querySelector('button[type="submit"]').textContent = "Granting access…";
          actor.readOnly = true;
          try {
            const currentRecord = await call(review);
            if (checked.version !== currentRecord.version || !valid() || record() !== recordId)
              throw Error("The record changed. Close this grant and review the current version.");
            const granted = await transfer.submit(
              state,
              {
                action: "link",
                file: file.id,
                sha256: file.sha256,
                module: module.name,
                recordId,
                actor: user,
                serverStarted: state.server.started,
              },
              () => valid() && modal.open && record() === recordId,
            );
            if (granted && valid()) {
              fields.file = granted;
              paint();
              reset();
            }
          } finally {
            actor.readOnly = false;
          }
        },
      );
      modal.querySelector('button[type="submit"]').setAttribute("aria-live", "polite");
      return modal;
    }
    async function prepare(e, grant = false) {
      const trigger = e.currentTarget,
        target = fields.fileRequest,
        file = fields.file;
      const valid = () =>
        trigger.isConnected && !signal.aborted && target === fields.fileRequest && fields.file === file;
      trigger.disabled = true;
      const loading = el(
        "p",
        { role: "status", class: "adm-note" },
        grant ? "Checking the record…" : "Reading upload settings…",
      );
      current.append(loading);
      try {
        if (transfer.pending() || pending || writePending())
          throw Error("Check the previous operation before continuing.");
        const state = await transfer.store();
        if (!valid()) return;
        if (state.storageError || state.otherHost)
          throw Error("Review File storage in the active console before continuing.");
        const dialog = grant ? await grantDialog(state, valid) : storeDialog(state, valid);
        dialog?.addEventListener(
          "close",
          () => {
            if (!signal.aborted && current.isConnected && !transfer.pending())
              trigger.isConnected ? trigger.focus() : focus();
          },
          { once: true },
        );
      } catch (e) {
        if (valid()) requestFailure(e.message, e.invalidControl);
      } finally {
        loading.remove();
        trigger.disabled = false;
      }
    }
    function paint() {
      const file = fields.file;
      if (file)
        current.replaceChildren(
          keyValue(
            file.name,
            "v" + file.version + " · " + file.type + " · " + file.size.toLocaleString() + " bytes",
          ),
          note(
            reference
              ? file.grant
                ? "A grant is active. The service checks the exact user and record before saving."
                : "Stored privately. Grant access to one user and record before sending the request."
              : "Stored privately. Send a multipart request to attach this version to the record.",
          ),
          row(
            reference && !file.grant ? button("Grant access", null, (e) => prepare(e, true)) : null,
            button("Remove file", "x", () => {
              fields.file = null;
              paint();
              reset();
              current.querySelector("button")?.focus();
            }),
          ),
        );
      else
        current.replaceChildren(
          note(
            reference
              ? "Link one verified version to an empty field. The account needs a file grant for this record."
              : "Send one verified version as multipart form data. The service checks record access.",
          ),
          row(
            button("Upload file", "plus", (e) => prepare(e)),
            button("Choose stored file", "folder", async (e) => {
              const trigger = e.currentTarget;
              const target = fields.fileRequest;
              trigger.disabled = true;
              const loading = el("p", { role: "status", class: "adm-note" }, "Loading verified versions…");
              current.append(loading);
              try {
                const state = await ctx.request("/operations", {
                  revision: ctx.workspace.revision,
                  action: "status",
                });
                if (!trigger.isConnected || signal.aborted || target !== fields.fileRequest) return;
                if (state.storageError)
                  throw Error(
                    "Private storage is unavailable. Check File storage before selecting a version.",
                  );
                const imageOnly = choices.find((f) => f.name === target.field)?.type === "image";
                const compatible = state.files.filter((f) => !imageOnly || f.type.startsWith("image/"));
                if (!compatible.length)
                  throw Error(
                    "Add " +
                      (imageOnly ? "an image" : "a file") +
                      " in File storage or choose Upload file here.",
                  );
                const verified = compatible.filter(transfer.verified);
                if (!verified.length)
                  throw Error(
                    "Check the transfer and verify the version in File storage before selecting it.",
                  );
                const files = reference ? verified.filter((f) => f.grant) : verified;
                if (!files.length)
                  throw Error(
                    "Grant access in File storage for " +
                      (imageOnly ? "an image" : "a file") +
                      " on this record.",
                  );
                let file = files.length === 1 ? files[0] : undefined;
                const select = picker(
                  "Stored file",
                  Object.fromEntries([
                    ...(file ? [] : [["", "Choose a version"]]),
                    ...files.map((f) => [
                      f.id,
                      f.name + " · v" + f.version + " · " + f.type + " · " + f.size + " bytes",
                    ]),
                  ]),
                  file?.id || "",
                  (id) => (file = files.find((f) => f.id === id)),
                );
                const chooser = form(
                  "Choose stored file",
                  [label("File version", select), note("Choosing the file will not send it.")],
                  "Use file",
                  () => {
                    if (!file)
                      throw Object.assign(Error("Choose one file version."), { invalidControl: select });
                    if (!trigger.isConnected || signal.aborted || target !== fields.fileRequest) return;
                    fields.file = file;
                    paint();
                    reset();
                  },
                );
                select.focus();
                chooser.addEventListener(
                  "close",
                  () => {
                    if (!signal.aborted && current.isConnected && fields.fileRequest === target)
                      trigger.isConnected ? trigger.focus() : focus();
                  },
                  { once: true },
                );
              } catch (e) {
                if (!signal.aborted && trigger.isConnected && target === fields.fileRequest)
                  requestFailure(e.message);
              } finally {
                loading.remove();
                trigger.disabled = false;
              }
            }),
            button("Open File storage", null, () => ctx.go("files")),
          ),
        );
    }
    paint();
    return el("div", { class: "studio-fields" }, destination, current);
  }
  function mount(...request) {
    Request.append(...request);
    main.append(container);
    const links = new URL(location.href).searchParams.getAll("studio");
    if (links.length > 1 || (links.length && !Object.hasOwn(tabs, links[0]))) {
      work.replaceChildren(error("This API testing view is unavailable. Choose a view above."));
    } else show(links[0] || "request");
    if (pending) recovery("Outcome unknown. Check this saved attempt before starting another action.");
  }
  transfer.restore();
  return { mount, remember, options, attachment, destinations, bodyMode, checkTemplate, filePending: transfer.pending };
}
