import { focusChoice, responsiveChoices, el, icon, button, input, label, picker, checkbox, modal, panel, notify, swaggerLink } from "./ui.js";

const workerTasks = {
  integrity: "File verification",
  backupCheck: "Backup verification",
  releaseCheck: "Release file verification",
};
const tasks = {
  schema: "Database verification",
  doctor: "Project diagnostics",
  tests: "Generated tests",
  health: "Server health",
  ...workerTasks,
};
const formats = {
  "text/plain": "Text (.txt)",
  "application/pdf": "PDF (.pdf)",
  "image/png": "PNG (.png)",
  "image/jpeg": "JPEG (.jpg)",
};
const eventLabels = { failure: "Failed tasks", success: "Successful tasks", domain: "Domain events" };
const packageLabels = {
  ledger: "Accounting entries",
  payments: "Payment processing",
  geo: "Geographic data",
  cases: "Case management",
  licensing: "Licence records",
  inspections: "Inspection records",
  syncing: "Synchronization",
  locale: "Localization",
  exchange: "Data exchange",
  assist: "Assistive tools",
  adapters: "Database adapters",
};
const when = (stamp) =>
  stamp ? new Date(stamp).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—";
const duration = (run) =>
  run.finished
    ? ((run.finished - run.started) / 1000).toLocaleString(undefined, { maximumFractionDigits: 2 }) + " s"
    : "—";
const note = (text) => el("p", { class: "ops-note" }, text);
const mono = (text) => el("code", {}, text ?? "—");
const actions = (...items) => el("div", { class: "ops-actions" }, ...items);
const list = (...items) => el("div", { class: "ops-list" }, ...items);
const title = (text, hint) =>
  el("div", { class: "ops-copy" }, el("strong", {}, text), hint ? note(hint) : null);
const item = (text, hint, ...tools) => el("div", { class: "ops-item" }, title(text, hint), ...tools);
const blank = (text) => el("p", { class: "ops-blank", role: "status" }, text);
const status = (text) => el("span", { class: "ops-badge", "data-status": text }, text);
const runStatus = (run) => (run.result ? "Confirmed " + run.result.status : run.status);
const stat = (label, value) => el("div", {}, el("dt", {}, label), el("dd", {}, value ?? "—"));
const stats = (...items) => el("dl", { class: "ops-stats" }, ...items);
const primary = (text, glyph, fn) => button(text, glyph, fn, "primary");
const check = (ok, reason) => {
  if (!ok) throw Error(reason);
};
const capture = async (value) => {
  try {
    await navigator.clipboard.writeText(value);
    notify("Copied");
  } catch {
    modal("Copy value", el("div", { class: "body" }, mono(value)));
  }
};
function disable(btn, reason) {
  if (reason) {
    btn.disabled = true;
    btn.title = reason;
  }
  return btn;
}
function settingsChecks(options, selected) {
  const values = new Set(selected);
  const controls = Object.entries(options).map(([key, text]) =>
    checkbox(text, values.has(key), (on) => (on ? values.add(key) : values.delete(key)), true),
  );
  return { controls, values };
}
export function asBase64(bytes) {
  let part = "";
  for (let i = 0; i < bytes.length; i += 0x4000)
    part += String.fromCharCode(...bytes.subarray(i, i + 0x4000));
  return btoa(part);
}
export function documentPicker(name, accept, limit) {
  const control = el("input", { type: "file", accept, "aria-label": name });
  // Storage accepts MIME types. Signed bundles use the .json extension
  // and have their own content and signature checks.
  const types = accept.split(",").filter((type) => type.includes("/"));
  const hint = types.length
    ? note("Allowed formats · " + types.map((type) => formats[type] || type).join(", "))
    : null;
  if (hint) {
    hint.id = "formats-" + crypto.randomUUID();
    control.setAttribute("aria-describedby", hint.id);
  }
  const meta = el("div", { class: "ops-file", role: "status" });
  const remove = button("Remove file", "x", () => {
    control.value = "";
    control.dispatchEvent(new Event("input", { bubbles: true }));
    control.dispatchEvent(new Event("change", { bubbles: true }));
    control.focus();
  });
  const refresh = () => {
    const f = control.files[0];
    meta.replaceChildren(
      ...(f
        ? [title(f.name, (f.type || "Unknown type") + " · " + f.size.toLocaleString() + " bytes"), remove]
        : []),
    );
    meta.hidden = !f;
  };
  control.addEventListener("change", refresh);
  refresh();
  return {
    ui: el("div", { class: "stack" }, hint, label(name, control), meta),
    read: () => {
      const f = control.files[0];
      const invalid = (message) => Object.assign(Error(message), { invalidControl: control });
      if (!f || !f.size || f.size > limit)
        throw invalid("Choose one nonempty file up to " + limit.toLocaleString() + " bytes.");
      if (types.length && !types.includes(f.type))
        throw invalid("Choose a file in one of the allowed formats.");
      return f;
    },
  };
}

// A concurrent operator change may briefly refuse the first read on Events.
// Only the two passive reads can wait for the host. A claim, permission
// request, receipt check or mutation must never pass through this helper.
async function eventStatus(request, desktop, signal, current = () => true) {
  // A second tab can reserve a job while the notification watcher starts.
  // Give that one-time read one later attempt. Inbox polling keeps its budget.
  const waits = desktop ? [100, 200, 400, 800, 2000, 0] : [100, 200, 400, 800, 0];
  for (const wait of waits) {
    signal.throwIfAborted();
    if (!current()) return;
    try {
      return await request("/operations", { action: desktop ? "desktopStatus" : "status" });
    } catch (error) {
      if (error.httpStatus !== 409 || !wait) throw error;
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  }
}

// Keep one watcher for the current project, even while another view is open.
// Opt-in lives in this browser. The host releases only category counts.
let desktop;
const desktopChanges = new EventTarget();
export function watchDesktop(request) {
  desktop?.stop();
  const controller = new AbortController(),
    { signal } = controller;
  let key,
    scope,
    timer,
    epoch = 0,
    hidden = false,
    active;
  const available =
    window.isSecureContext &&
    typeof window.Notification === "function" &&
    typeof Notification.requestPermission === "function";
  const api = (payload) => request("/operations", payload);
  const info = (desktop = {
    available,
    ready: false,
    retrying: false,
    checkSettings,
    enabled: false,
    asking: false,
    error: "",
    toggle,
    stop: () => {
      controller.abort();
      cancel();
    },
  });
  function changed() {
    if (!signal.aborted) desktopChanges.dispatchEvent(new Event("change"));
  }
  function cancel() {
    epoch++;
    clearTimeout(timer);
    active?.close();
    active = null;
  }
  function recent() {
    const since = Number(localStorage.getItem(key));
    return Number.isSafeInteger(since) && since > 0 ? since : 0;
  }
  function disable(error = "") {
    cancel();
    info.enabled = false;
    info.error = error;
    try {
      localStorage.removeItem(key);
    } catch {
      info.error = "Could not update this browser. Block notifications in site settings to turn them off.";
    }
    changed();
  }
  function resume() {
    if (!key || hidden || signal.aborted) return;
    cancel();
    let since;
    try {
      since = recent();
    } catch {
      return disable("Allow local storage to save this choice.");
    }
    if (since && Notification.permission !== "granted") return disable();
    info.enabled = Boolean(since);
    info.error = "";
    changed();
    if (info.enabled) poll(since, epoch);
  }
  async function poll(since, generation) {
    const current = () =>
      !signal.aborted && epoch === generation && Notification.permission === "granted" && recent() === since;
    try {
      if (!current()) return;
      const counts = await api({ action: "claimDesktop", scope, since });
      if (!current()) return;
      const text = Object.keys(eventLabels)
        .filter((k) => Number.isInteger(counts[k]) && counts[k] > 0)
        .map((k) => eventLabels[k] + " · " + counts[k])
        .join("\n");
      if (text) {
        const error = () => {
          if (generation === epoch)
            disable("The browser could not display a notification. Check the inbox and browser settings.");
        };
        try {
          const n = new Notification("Kimepop", { body: text, silent: true });
          active = n;
          n.onclick = () => {
            window.focus();
            n.close();
          };
          n.onerror = error;
        } catch {
          return error();
        }
      }
      if (info.error) {
        info.error = "";
        changed();
      }
    } catch {
      if (generation === epoch && !info.error) {
        info.error =
          "Delivery uncertain. Check the inbox. Future events will resume when the host is available.";
        changed();
      }
    }
    if (generation === epoch) timer = setTimeout(() => poll(since, generation), 5000);
  }
  async function toggle() {
    if (info.asking || !key || signal.aborted) return;
    if (info.enabled) return disable();
    const generation = epoch;
    info.asking = true;
    info.error = "";
    changed();
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        if (permission === "default") info.error = "Permission was dismissed. Notifications remain off.";
        return;
      }
      const result = await api({ action: "desktopStatus" });
      if (
        generation !== epoch ||
        signal.aborted ||
        scope !== result.scope ||
        Notification.permission !== "granted"
      )
        return;
      localStorage.setItem(key, String(result.now));
      resume();
    } catch {
      info.error = "Could not save this choice. Check the local host and browser settings.";
    } finally {
      info.asking = false;
      changed();
    }
  }
  if (!available) {
    changed();
    return;
  }
  window.addEventListener(
    "storage",
    (e) => {
      if (e.key === key || e.key === null) resume();
    },
    { signal },
  );
  window.addEventListener(
    "pagehide",
    () => {
      hidden = true;
      cancel();
    },
    { signal },
  );
  window.addEventListener(
    "pageshow",
    () => {
      if (hidden) {
        hidden = false;
        resume();
      }
    },
    { signal },
  );
  navigator.permissions
    ?.query({ name: "notifications" })
    .then((result) => {
      result.addEventListener(
        "change",
        () => {
          if (!info.asking) resume();
        },
        { signal },
      );
    })
    .catch(() => {});
  async function checkSettings() {
    if (signal.aborted || info.ready || info.retrying) return;
    if (info.error) {
      info.error = "";
      info.retrying = true;
      changed();
    }
    try {
      const result = await eventStatus(request, true, signal);
      if (signal.aborted) return;
      scope = result.scope;
      key = "kimepop.desktop." + scope;
      info.retrying = false;
      info.ready = true;
      resume();
    } catch (e) {
      if (signal.aborted) return;
      info.retrying = false;
      info.error = e.httpStatus === 409
        ? "The console is busy. Check settings when the current task finishes."
        : [401, 403].includes(e.httpStatus)
          ? "Check your access to this project before trying again."
          : e.httpStatus
            ? "Could not open notification settings. Try again."
            : "Could not reach the local console. Check that it is running.";
      changed();
    }
  }
  checkSettings();
}
function desktopCard(channels) {
  const d = desktop;
  const blocked = d?.available && Notification.permission === "denied";
  const title = !d
    ? "Checking browser…"
    : !d.available
      ? "This browser does not support desktop notifications."
      : d.asking
        ? "Waiting for browser permission…"
        : blocked
          ? "Notifications are blocked in this browser. Allow them in site settings to opt in."
          : !d.ready
            ? "Checking browser…"
            : d.enabled
              ? channels.length
                ? "Enabled in this browser"
                : "Enabled · Collection paused"
              : "Off in this browser";
  const retry = d?.available && !d.ready && (d.retrying || d.error);
  const action = retry
    ? button(d.retrying ? "Checking settings…" : "Check settings", null, d.checkSettings)
    : button(d?.enabled ? "Disable notifications" : "Enable notifications", null, () => d.toggle());
  action.dataset.desktop = "";
  if (d?.retrying) action.setAttribute("aria-disabled", "true");
  if (!retry) action.disabled = !d?.ready || d.asking || (!d.enabled && (blocked || !channels.length));
  return panel(
    "Desktop notifications",
    "document",
    action,
    el(
      "div",
      { "aria-live": "polite" },
      item(
        d?.error || title,
        (channels.length ? "" : "Select events in Event settings. ") +
          "Only counts by category appear, including on the lock screen. Keep a project tab open. Checks every 5 seconds cover up to 2 minutes of new unread events. Browser and system settings control delivery.",
      ),
    ),
  );
}

export async function renderOperations(ctx) {
  const { root, signal, view, workspace, request, design, go } = ctx;
  const targets = view === "releases" ? new URLSearchParams(location.search).getAll("workspaceTarget") : [];
  const boundTarget = view === "releases" ? workspace.workspaceTarget : undefined;
  const invalidTarget = targets.length > 1 || (targets.length === 1 &&
    (!["staging", "production"].includes(targets[0]) || (boundTarget && targets[0] !== boundTarget)));
  const workspaceTarget = boundTarget || targets[0];
  const targetScope = workspaceTarget ? { workspaceTarget } : {};
  function checkReviewTarget(result) {
    check(!invalidTarget && (!workspaceTarget || result.environment === workspaceTarget),
      "The release does not match the selected workspace target. Reopen Releases from Workspace operations.");
  }
  const storage = "kimepop.operation." + location.hash;
  const call = (payload) => request("/operations", payload);
  const pane = el("div", { class: "ops-page" });
  const message = el("div", { class: "ops-message", role: "status", "aria-live": "polite" });
  root.append(message, pane);
  let state,
    timer,
    attempt,
    sequence = 0,
    sending = false,
    unreadOnly = window.history.state?.unreadOnly === true;
  let runFilter =
    typeof window.history.state?.runFilter === "string" ? window.history.state.runFilter.slice(0, 96) : "";
  const sort = window.history.state?.runOrder;
  let order =
    sort && ["started", "title", "duration", "status"].includes(sort.key) && [1, -1].includes(sort.direction)
      ? sort
      : { key: "started", direction: -1 };
  function remember(id) {
    // The reservation alone changes no project data. Keep writes blocked until
    // this tab can recover the same ID after a lost response and a reload.
    try {
      if (id) sessionStorage.setItem(storage, id);
      else if (attempt && sessionStorage.getItem(storage) === attempt) sessionStorage.removeItem(storage);
    } catch {
      if (id) throw Error("Nothing was submitted. Allow tab storage or free space to save the recovery ID.");
    }
    attempt = id;
  }
  function feedback(text, action) {
    message.replaceChildren(el("span", {}, text));
    if (action) message.append(action);
  }
  function unknown() {
    feedback(
      "Outcome unknown. Check the previous request before sending another.",
      button("Check status", null, () => load(true)),
    );
  }
  async function reserve(operation) {
    const { id } = await call({ action: "reserveOperation", operation });
    check(!signal.aborted && !!id, "The operation was not sent. Reopen the project and try again.");
    remember(id);
    return id;
  }
  function cancelUnsent(id, operation) {
    const label = operation
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replaceAll("-", " ")
      .toLowerCase();
    popup(
      "Cancel one unsent request?",
      [
        note(
          "The host has no submission for this " +
            label +
            " request. Block late delivery of this ID without sending it again. Already received work will continue.",
        ),
        title("Request ID"),
        mono(id),
      ],
      "Block delivery",
      async () => {
        check(attempt === id && !signal.aborted, "Check the current request first.");
        try {
          await call({ action: "cancelUnreceived", id, confirmed: true });
          if (!signal.aborted) await load(true);
        } catch {
          if (!signal.aborted) unknown();
        }
      },
    );
  }
  async function send(data) {
    check(!sending && !attempt, "Check the previous request before submitting again.");
    sending = true;
    sequence++;
    clearTimeout(timer);
    try {
      const id = await reserve(data.action);
      const updated = await call({
        ...data,
        id,
        prepared: true,
        revision: workspace.revision,
        version: state.version,
      });
      remember(null);
      if (signal.aborted) return;
      // Retain the last checked queue while waiting for this run's receipt.
      if (view === "jobs" && state.deadlines) updated.deadlines ??= state.deadlines;
      state = updated;
      const run = state.runs.find((r) => r.id === id);
      message.replaceChildren();
      if (!run) {
        if (["checkMirror", "retryMirror", "upload"].includes(data.action)) {
          const item =
            data.action === "upload" ? state.files[0] : state.files.find((f) => f.id === data.file);
          if (item?.mirror && item.mirror.state !== "Verified")
            feedback(
              "Local version retained · S3 " + item.mirror.state.toLowerCase() + ". Review the file below.",
            );
          else notify(item?.mirror ? "S3 copy verified" : "File stored");
        } else notify(data.action === "recoverFile" ? "Local version restored" : "Changes saved");
      }
      render();
    } catch (error) {
      if (!attempt || (error.httpStatus && error.httpStatus < 500)) {
        remember(null);
        throw error;
      }
      unknown();
    } finally {
      sending = false;
    }
  }
  function restoreControl(key, label) {
    const row = key
      ? Array.from(pane.querySelectorAll("[data-return-key]")).find((r) => r.dataset.returnKey === key)
      : pane;
    if (!row) {
      notify("The previous item is no longer in this view.");
      (pane.querySelector("[data-run-filter]") || document.querySelector("h1"))?.focus();
      return;
    }
    const buttons = Array.from(row.querySelectorAll("button:enabled, a.swagger-link"));
    const target = buttons.find((b) => b.getAttribute("aria-label") === label) || (key && buttons[0]);
    if (target) target.focus({ preventScroll: true });
  }
  function popup(name, parts, verb, submit, editable = false, reviewField) {
    const opener = document.activeElement;
    const returnKey = opener.closest("[data-return-key]")?.dataset.returnKey;
    const alert = el("p", { role: "alert", tabindex: -1 });
    const body = el("div", { class: "body" }, ...parts, alert);
    // Only local validation and read-only review errors expire with the
    // input. Keep write and recovery messages until reconciled.
    const field = reviewField || body.querySelector('input[type="file"]');
    const hint = field?.getAttribute("aria-describedby");
    if (field) {
      alert.id = "review-" + crypto.randomUUID();
      field.addEventListener("input", () => {
        if (!field.hasAttribute("aria-invalid") || field.disabled) return;
        field.removeAttribute("aria-invalid");
        if (hint) field.setAttribute("aria-describedby", hint);
        else field.removeAttribute("aria-describedby");
        alert.textContent = "";
      });
    }
    const save = primary(verb, null, async () => {
      const fields = body.querySelectorAll(":is(button,input,textarea,select):enabled");
      for (const field of fields) field.disabled = true;
      save.disabled = cancel.disabled = close.disabled = true;
      alert.textContent =
        verb === "Store file" && destination()
          ? "Uploading and verifying the S3 copy…"
          : verb === "Restore version"
            ? "Restoring verified bytes…"
            : "Checking…";
      try {
        if ((await submit()) === false) {
          for (const field of fields) field.disabled = false;
          save.disabled = cancel.disabled = close.disabled = false;
          alert.textContent = "";
          return;
        }
        dialog.close();
        if (returnKey && !opener.isConnected && !signal.aborted && !document.querySelector("dialog[open]"))
          restoreControl(returnKey, opener.getAttribute("aria-label"));
      } catch (e) {
        alert.textContent =
          e.httpStatus || e.constructor === Error ? e.message : "Check the input and try again.";
        for (const field of fields) field.disabled = false;
        save.disabled = cancel.disabled = close.disabled = false;
        if (dialog.open) {
          if (field && (e.invalidControl === field || (reviewField && e.httpStatus === 422))) {
            field.setAttribute("aria-invalid", "true");
            field.setAttribute("aria-describedby", hint ? hint + " " + alert.id : alert.id);
            if (!reviewField) field.closest(".control").after(alert);
            field.focus();
          } else {
            alert.focus();
            alert.scrollIntoView({ block: "center" });
          }
        }
      }
    });
    const cancel = button("Cancel", null, () => exit());
    const dialog = modal(name, body, el("footer", {}, cancel, save));
    dialog.classList.add("ops-form");
    const close = dialog.querySelector("header button");
    const values = () =>
      JSON.stringify(
        Array.from(body.querySelectorAll("input, textarea, .picker"), (node) =>
          node.matches(".picker")
            ? node.getAttribute("aria-label")
            : node.type === "checkbox"
              ? node.checked
              : node.value,
        ),
      );
    const initial = editable && values();
    const dirty = () => editable && dialog.open && initial !== values();
    if (editable) {
      const events = new AbortController();
      dialog.addEventListener("close", () => events.abort(), { once: true });
      window.addEventListener(
        "beforeunload",
        (e) => {
          if (!dirty()) return;
          e.preventDefault();
          e.returnValue = "";
        },
        { signal: events.signal },
      );
      window.navigation?.addEventListener(
        "navigate",
        (e) => {
          if (!dialog.open || !e.destination.sameDocument || e.navigationType !== "traverse" || !e.cancelable)
            return;
          if (!dirty() && !save.disabled) return dialog.close();
          e.preventDefault();
          exit(() => window.navigation.traverseTo(e.destination.key));
        },
        { signal: events.signal },
      );
    }
    function exit(next) {
      if (save.disabled) return;
      if (!dirty()) return dialog.close();
      if (document.querySelectorAll("dialog[open]").length > 1) return;
      const guard = modal(
        "Discard unsaved changes?",
        el("p", { class: "body" }, "Your edits to " + name.toLowerCase() + " have not been saved."),
      );
      guard.append(
        el(
          "footer",
          {},
          button("Keep editing", null, () => guard.close()),
          button("Discard changes", null, () => {
            guard.close();
            dialog.close();
            next?.();
          }),
        ),
      );
    }
    close.addEventListener(
      "click",
      (e) => {
        e.stopImmediatePropagation();
        exit();
      },
      true,
    );
    dialog.oncancel = (e) => {
      e.preventDefault();
      exit();
    };
    dialog.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target.matches("input[type=text]")) {
        e.preventDefault();
        save.click();
      }
    });
    return dialog;
  }
  function confirm(heading, detail, verb, payload) {
    popup(heading, [note(detail)], verb, () => send({ ...payload, confirmed: true }));
  }
  // Explicit checks on a saved project. They are never schedule choices.
  const checks = {
    doctorStrict: {
      title: "Strict diagnostics",
      hint: "Treat unfinished work as a failure, even when regular diagnostics pass.",
      button: "Run strict check",
    },
    ...(design.runtime === "go" && {
      verify: {
        title: "Go verification",
        hint: "Check source and dependencies, run go vet and tests with race detection, then build.",
        button: "Verify project",
      },
      benchmark: {
        title: "Go benchmarks",
        hint: "Measure time and memory per operation for the project’s benchmark functions.",
        button: "Run benchmarks",
      },
    }),
  };
  const runTask = (task) => {
    const check = checks[task];
    if (check)
      return confirm(
        "Run " + (task === "doctorStrict" ? check.title.toLowerCase() : check.title) + "?",
        "Check the saved project " + design.name + ". " + check.hint +
          (task === "doctorStrict" ? "" : " This runs local code and requires cached Go dependencies."),
        task === "doctorStrict" ? "Run check" : check.button,
        { action: "run", task },
      );
    confirm(
      "Run " + tasks[task].toLowerCase() + "?",
      task === "tests"
        ? "Run the saved " +
            (design.runtime === "go" ? "Go" : "Node.js") +
            " suite for " +
            design.name +
            ". Include generated service link tests when present. Project tests execute local code."
        : "Run " + tasks[task].toLowerCase() + " on " + design.name + " using the current project settings.",
      task === "tests" ? "Run tests" : "Run check",
      { action: "run", task },
    );
  };
  const checkNow = () => load();
  async function lookupRun(id) {
    feedback("Checking saved receipt…");
    try {
      const receipt = await call({ action: "lookup", id });
      if (signal.aborted) return;
      if (!receipt.run || receipt.run.id !== id)
        throw Error("No saved result. Check the operator’s runner log.");
      message.replaceChildren();
      showRun(receipt.run);
    } catch (e) {
      if (!signal.aborted)
        feedback(
          "Result unavailable. Check the operator’s runner log.",
          button("Check status", null, () => lookupRun(id)),
        );
    }
  }
  function suiteDetails(run) {
    if (!run.suites)
      return note("This older run has totals only. Run the suite again to inspect individual results.");
    if (!run.suites.length)
      return note("No test suites reported results. Check the local runner configuration.");
    const columns = {
      name: "Suite",
      status: "Result",
      passed: "Passed",
      failed: "Failed",
      skipped: "Skipped",
      todo: "TODO",
    };
    const overview =
      run.suiteTotal > run.suites.length
        ? "Showing " +
          run.suites.length +
          " of " +
          run.suiteTotal +
          " suites, prioritizing failures. Totals cover all suites."
        : run.suiteTotal +
          (run.suiteTotal === 1 ? " suite" : " suites") +
          (run.suiteFailures ? " · " + run.suiteFailures + " failed" : "");
    return reportTable(
      "Test suites",
      title(
        overview,
        (design.runtime === "go"
          ? "One row per package. Skips explicitly marked TODO count as unfinished tests."
          : "One row per test file. TODO means a test has not been implemented.") +
          (run.suites.some((s) => s.name.startsWith("Private ")) ? " Private labels hide custom paths." : ""),
      ),
      columns,
      run.suites,
    );
  }
  function benchmarkDetails({ total, rows }) {
    return reportTable(
      "Benchmark measurements",
      title(
        total > rows.length ? "First " + rows.length + " of " + total + " measurements" : "Measurements",
        "Numbers follow local output order. Time is in nanoseconds, memory in bytes and allocations per operation. Run kimepop-go benchmark locally to see private names.",
      ),
      { name: "Run", iterations: "Iterations", ns: "ns/op", bytes: "B/op", allocations: "Allocs/op" },
      rows.map((row, index) => ({ ...row, name: "#" + (index + 1) })),
    );
  }
  function reportTable(label, summary, columns, values) {
    const headings = el("tr"),
      entries = el("tbody");
    const collator = new Intl.Collator(undefined, { numeric: true });
    let key, ascending;
    const suiteName = (name) =>
      el("span", {}, ...name.split("/").flatMap((part, i) => (i ? ["/", el("wbr"), part] : [part])));
    const rows = values.map((row) => ({
      row,
      node: el(
        "tr",
        {},
        ...Object.entries(columns).map(([k, label]) =>
          el(
            "td",
            {},
            el("span", { class: "suite-label", "aria-hidden": true }, label),
            k === "status"
              ? status(row.status)
              : k === "name"
                ? suiteName(row.name)
                : el("span", {}, row[k] ?? "—"),
          ),
        ),
      ),
    }));
    entries.append(...rows.map((r) => r.node));
    for (const [column, name] of Object.entries(columns)) {
      const heading = el("th", { scope: "col", "aria-sort": "none" });
      const toggle = button(
        name,
        null,
        () => {
          ascending = column !== key || !ascending;
          key = column;
          for (const prior of headings.children) prior.setAttribute("aria-sort", "none");
          heading.setAttribute("aria-sort", ascending ? "ascending" : "descending");
          const ordered = rows
            .slice()
            .sort(
              ({ row: a }, { row: b }) =>
                (ascending ? 1 : -1) *
                  (typeof a[key] === "number" && typeof b[key] === "number"
                    ? a[key] - b[key]
                    : collator.compare(a[key], b[key])) || collator.compare(a.name, b.name),
            );
          entries.replaceChildren(...ordered.map((r) => r.node));
        },
        "plain",
      );
      toggle.append(el("span", { class: "suite-sort", "aria-hidden": true }));
      heading.append(toggle);
      headings.append(heading);
    }
    return el(
      "div",
      { class: "ops-suites" },
      summary,
      el("table", { "aria-label": label }, el("thead", {}, headings), entries),
    );
  }
  function showRun(run) {
    const content = el(
      "div",
      { class: "body" },
      title(run.title, when(run.started)),
      status(runStatus(run)),
      ...(run.result
        ? [
            title("Signed result", run.result.status + " · " + run.result.completedAt),
            title("Result SHA-256"),
            mono(run.result.digest),
            title("Signer fingerprint"),
            mono(run.result.authority),
            title("Recorded", when(run.result.recorded)),
            title("Initial status", run.status),
          ]
        : [note(run.message || "Duration · " + duration(run))]),
      ...(run.check ? [title("Release", run.check.project + " · " + run.check.version), releaseScope(run.check)] : []),
      ...(run.release
        ? [
            title(
              run.release.project + " → " + run.release.environment,
              run.release.version + " · " + run.release.action,
            ),
            title("Approval ID"),
            mono(run.release.approval),
            button("Copy approval ID", "copy", () => capture(run.release.approval)),
            ...(run.release.approvalAuthority
              ? [title("Approval key fingerprint"), mono(run.release.approvalAuthority)]
              : []),
            title("Approval expires", when(run.release.expires)),
            title("Release commit"),
            mono(run.release.commit),
            title("Artifact SHA-256"),
            mono(run.release.artifact),
            title("Runner SHA-256"),
            mono(run.release.runner),
          ]
        : []),
      run.worker ? title("Background worker", "Scheduled for " + when(run.due)) : null,
      ...(run.backup
        ? [
            title("Snapshot ID"),
            mono(run.backup),
            button("Open backups", "save", () => {
              dialog.close();
              go("backups");
            }),
          ]
        : []),
      run.checks ? list(...run.checks.map((step) => item(step.name, null, status(step.status)))) : null,
      run.benchmarks ? benchmarkDetails(run.benchmarks) : null,
      run.counts ? counters(run.counts) : null,
      run.counts ? suiteDetails(run) : null,
      title("Run ID"),
      mono(run.id),
      button("Copy run ID", "copy", () => capture(run.id)),
      title("Source revision"),
      mono(run.revision),
    );
    const dialog = modal("Run details", content);
    if (run.counts || run.checks || run.benchmarks) dialog.classList.add("ops-suite-details");
    dialog.classList.add("ops-detail");
    if (state.otherHost) return;
    if (run.kind === "backup" && run.status === "Outcome unknown") {
      content.append(
        button("Check backup status", "check", () => {
          dialog.close();
          perform({ action: "checkBackup", run: run.id });
        }),
      );
    }
    if (run.release && run.status === "Outcome unknown" && !run.result && state.resultKey)
      content.append(
        button("Check outcome", "check", () => {
          dialog.close();
          checkOutcome(run);
        }),
      );
    if (
      (Object.hasOwn(tasks, run.kind) || Object.hasOwn(checks, run.kind)) &&
      run.finished &&
      run.status !== "Outcome unknown" &&
      !state.current
    ) {
      content.append(
        button("Run again", "terminal", () => {
          dialog.close();
          runTask(run.kind);
        }),
      );
    }
  }
  function counters(counts) {
    return stats(
      stat("Tests passed", counts.passed),
      stat("Failed", counts.failed),
      stat(counts.todo == null ? "Skipped or TODO" : "Skipped", counts.skipped),
      counts.todo == null ? null : stat("TODO", counts.todo),
    );
  }
  function history(runs, heading = "Run history") {
    const refresh = button("Refresh", null, checkNow);
    if (!runs.length)
      return panel(
        heading,
        "timeOnly",
        refresh,
        blank("No runs yet. Completed and active tasks will appear here."),
      );
    const columns = [
      ["title", "Task"],
      ["started", "Started"],
      ["status", "Status"],
    ];
    if (runs.some((r) => r.finished)) columns.push(["duration", "Duration"]);
    const rowValue = (r, k) =>
      k === "duration" ? (r.finished ? r.finished - r.started : null) : k === "status" ? runStatus(r) : r[k];
    const ordered = [...runs].sort((a, b) => {
      const x = rowValue(a, order.key),
        y = rowValue(b, order.key);
      if (x == null || y == null) return (x == null) - (y == null);
      return order.direction * (typeof x === "number" ? x - y : x.localeCompare(y));
    });
    const headers = columns.map(([key, text]) => {
      const active = order.key === key;
      const trigger = button(
        text,
        null,
        () => {
          order = { key, direction: active ? -order.direction : 1 };
          window.history.replaceState({ ...window.history.state, runOrder: order }, "");
          render();
          pane.querySelector('[data-sort="' + key + '"]')?.focus({ preventScroll: true });
        },
        "plain",
      );
      trigger.dataset.sort = key;
      if (active) trigger.append(el("span", { "aria-hidden": true }, order.direction > 0 ? "↑" : "↓"));
      return el(
        "th",
        { scope: "col", "aria-sort": active ? (order.direction > 0 ? "ascending" : "descending") : "none" },
        trigger,
      );
    });
    const rows = ordered.map((run) =>
      el(
        "tr",
        { "data-return-key": "run-" + run.id },
        el(
          "td",
          {},
          button(run.title, null, () => showRun(run), "plain ops-link"),
        ),
        el("td", { "data-name": "Started" }, when(run.started)),
        el("td", { "data-name": "Status" }, status(runStatus(run))),
        columns.length === 4 ? el("td", { "data-name": "Duration" }, duration(run)) : null,
      ),
    );
    const search = input(runFilter, {
      "aria-label": "Filter runs",
      placeholder: "Task, status or run ID",
      maxlength: 96,
      "data-run-filter": "",
    });
    const result = el("div", {});
    const table = el(
      "table",
      { class: "ops-table", "aria-label": heading },
      el("thead", {}, el("tr", {}, ...headers)),
    );
    const clear = button("Clear filter", "x", reset);
    function reset() {
      search.value = "";
      apply();
      search.focus();
    }
    function apply() {
      if (search.value !== runFilter) {
        runFilter = search.value;
        window.history.replaceState({ ...window.history.state, runFilter }, "");
      }
      clear.disabled = !runFilter;
      const term = runFilter.trim().toLowerCase();
      let hasDuration = false;
      const matches = rows.filter((_, i) => {
        const r = ordered[i];
        if (term && ![r.title, runStatus(r), r.id].some((value) => value.toLowerCase().includes(term)))
          return false;
        if (r.finished) hasDuration = true;
        return true;
      });
      if (headers[3]) headers[3].hidden = !hasDuration;
      for (const row of matches) if (row.cells[3]) row.cells[3].hidden = !hasDuration;
      table.tBodies[0]?.remove();
      if (matches.length) table.append(el("tbody", {}, ...matches));
      result.replaceChildren(matches.length ? table : blank("No matching runs."));
    }
    search.addEventListener("input", apply);
    search.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && search.value) {
        event.preventDefault();
        reset();
      }
    });
    apply();
    const controls = actions(search, clear, refresh);
    controls.classList.add("ops-run-search");
    return panel(heading, "timeOnly", controls, result);
  }
  function installReview(plan) {
    const body = [
      note(
        "Install " +
          plan.count +
          " direct packages and their dependencies from the public npm registry for " +
          design.name +
          "? This creates node_modules and a new package-lock.json in the service folder.",
      ),
      title("Direct packages", plan.packages.join(", ")),
      note(
        plan.native
          ? "The better-sqlite3 native installer will run on this computer. Application install scripts stay disabled."
          : "Install scripts stay disabled. No service or database will start.",
      ),
    ];
    popup("Install dependencies?", body, "Install dependencies", () =>
      send({ action: "installPackages", confirmed: true, review: plan.review }),
    );
  }
  function serverPage() {
    const { server, current } = state;
    const active = server.status === "Running";
    const reload = state.reload;
    const reviewed = active ? (reload?.count && server.revision) : reload?.revision;
    const outdated = reviewed && reviewed !== workspace.revision && "Reopen the project to use its latest revision.";
    const actionsRow = actions();
    const missing = !active && state.packages?.status === "missing";
    const installed =
      !active && state.runs[0]?.kind === "installPackages" && state.runs[0].status === "Passed";
    const needsReload = installed && state.runs[0].revision === workspace.revision;
    const changing = state.runs.find((r) => r.id === current);
    const loading = {
      start: "Starting…",
      restart: "Restarting…",
      stop: "Stopping…",
      installPackages: "Installing…",
    }[changing?.kind];
    if (loading || ["Starting", "Stopping"].includes(server.status)) {
      const progress = status(server.stage || loading || server.status);
      progress.setAttribute("role", "status");
      actionsRow.append(progress);
    } else if (active) {
      actionsRow.append(
        disable(button("Restart server", null, () =>
          confirm(
            "Restart " + design.name + "?",
            "Stop " +
              server.origin +
              " and launch the saved project on a new loopback port. Active requests may be interrupted.",
            "Restart server",
            { action: "restart" },
          ),
        ), outdated),
        button("Stop server", null, () =>
          confirm(
            "Stop " + design.name + "?",
            "Stop " + server.origin + ". Active requests and API access on this port will end.",
            "Stop server",
            { action: "stop" },
          ),
        ),
      );
    } else if (missing) {
      const review = primary("Review install", "cube", () => {
        review.focus({ preventScroll: true });
        installReview(state.packages);
      });
      actionsRow.append(disable(review, !ctx.persisted && "Review your changes first."));
    } else if (needsReload) {
      const setup = primary("Continue setup", "arrow", () => {
        const dest = new URL(location.href);
        dest.search = "?view=setup";
        location.replace(dest);
      });
      actionsRow.append(disable(setup, !ctx.persisted && "Review your changes first."));
    } else
      actionsRow.append(
        disable(primary("Start server", "terminal", () =>
          confirm(
            "Start " + design.name + "?",
            "Execute the saved project against its configured database. The API listens on a private loopback port with the project’s current authentication settings.",
            "Start server",
            { action: "start" },
          ),
        ), outdated),
      );
    const summary = stats(
      stat("Process", status(server.status)),
      stat("Runtime", design.runtime === "go" ? "Go" : "Node.js"),
      stat("Started", when(server.started)),
    );
    const tools = [];
    if (missing)
      tools.push(
        item(
          "Node.js dependencies",
          "Install the generated packages before starting this service. You can also run npm install in its folder.",
        ),
      );
    else if (!active && state.packages?.status === "manual")
      tools.push(
        item(
          "Check Node.js dependencies",
          "Review package.json and run the project’s usual installer in this service folder. Kimepop leaves existing packages, lock files and custom settings untouched.",
          button("Refresh status", "refresh", checkNow),
        ),
      );
    else if (installed && ctx.persisted)
      tools.push(
        item(
          "Dependencies installed",
          state.runs[0].cleanupPending
            ? state.runs[0].message
            : "Continue with the saved package-lock.json and check your database.",
          needsReload ? null : button("Continue setup", "arrow", () => go("setup")),
        ),
      );
    if (active) {
      const swagger = loading ? null : swaggerLink(server.origin, server.swagger);
      tools.push(
        item(
          "Local address",
          mono(server.origin),
          actions(
            button("Copy address", "copy", () => capture(server.origin)),
            swagger,
            disable(button("Test API", "terminal", () => go("api")), outdated),
          ),
        ),
      );
      if (!loading && !swagger)
        tools.push(
          item(
            "Swagger UI unavailable",
            "Check that /docs and /docs.json use this service’s address, then restart.",
            button("Documentation", "book", () => go("docs")),
          ),
        );
      if (server.auditReadOnly)
        tools.push(
          blank(
            "Audited writes require a MongoDB replica set or mongos. Switch connections and restart before editing records.",
          ),
        );
      if (!outdated && server.revision !== workspace.revision)
        tools.push(blank("Source changed after startup. Restart to load the saved revision."));
    } else
      tools.push(
        item(
          "Local access",
          "Loopback only. The port is assigned when the server starts.",
          button("Environment", "sliders", () => go("environment")),
        ),
      );
    if (outdated)
      tools.push(item(active ? "Source reloaded" : "Source changed", outdated,
        disable(button("Reopen project", "refresh", () => location.reload()), !ctx.persisted && "Review your changes first.")));
    const reason = {
      source: "The saved files or development settings changed.",
      session: "Another session opened this service.",
      access: "The host lost access to the source folder.",
      process: "The server stopped unexpectedly or could not start.",
    }[reload?.reason];
    if (reload?.state === "available" && !active && !loading && !needsReload && !missing) {
      const watch = button("Start with reload", "refresh", () => {
        watch.focus({ preventScroll: true });
        confirm(
          "Start " + design.name + " with reload?",
          "Use a trusted folder and test data. Saving JavaScript under src restarts this service with dev authentication on a new loopback port. Requests may be interrupted. Stop or manually restart the server to end automatic reload.",
          "Start with reload", { action: "start", watch: true },
        );
      });
      tools.push(item("Development reload", reason || "Restart automatically when you save JavaScript in src.",
        disable(watch, outdated || (current ? "Wait for the current operation." : !ctx.persisted && "Review your changes first."))));
    } else if (reload?.state === "watching") {
      tools.push(item("Development reload", "Watching JavaScript in src · " + reload.count +
        (reload.count === 1 ? " reload" : " reloads") + ". Stop or restart to end automatic reload."));
    } else if (reload?.state === "paused") {
      tools.push(item("Development reload", "Paused. " + reason + " Review the project before starting with reload again."));
    }
    tools.push(
      item(
        "Database",
        design.runtime === "go" ? design.database : design.nodeDatabase,
        button("Connections", "db", () => go("connections")),
      ),
    );
    if (active && !design.enterprise) {
      const check = server.readiness;
      const result = { passed: "Passed", failed: "Failed", legacy: "Process only" }[check?.state];
      const summary = changing?.kind === "health"
        ? "Checking the service and database…"
        : result
          ? el("span", { class: "ops-readiness" },
              status(result),
              el("time", { datetime: new Date(check.at).toISOString() },
                "Checked " + new Date(check.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })),
              check.state === "legacy" ? "Upgrade this service to check database readiness." : null)
          : "Check the service and database connection.";
      tools.push(
        item(
          "Readiness",
          summary,
          disable(button("Check health", "check", () => runTask("health")), outdated),
        ),
      );
    }
    return [
      panel("Local server", "terminal", actionsRow, list(summary, ...tools)),
      history(
        state.runs.filter((r) => ["start", "restart", "stop", "health", "installPackages"].includes(r.kind)),
      ),
    ];
  }
  async function backupDialog() {
    let target;
    try {
      feedback("Checking the active database…");
      target = await call({ action: "backupTarget" });
      if (signal.aborted) return;
      message.replaceChildren();
    } catch (e) {
      if (!signal.aborted)
        feedback(
          e.message,
          button("Connections", "db", () => go("connections")),
        );
      return;
    }
    const destination = input("", { maxlength: 40, placeholder: "Daily snapshots" });
    const minutes = input("1440", { inputmode: "numeric", maxlength: 5 });
    const keep = input("7", { inputmode: "numeric", maxlength: 2 });
    let approved = false;
    const dialog = popup(
      "Schedule database backup",
      [
        title(
          target.connection + " · " + target.database,
          target.driver + (target.tenant ? " · Tenant " + target.tenant : ""),
        ),
        label("Private destination name", destination),
        label("Interval in minutes", minutes),
        label("Snapshots to keep", keep),
        note(
          "Keep 2–20 snapshots on this computer. Backups run in the open project host and wait for the service to stop. Source or connection changes pause the schedule.",
        ),
        checkbox(
          "After a successful backup, remove only this schedule’s oldest excess snapshot.",
          false,
          (on) => {
            approved = on;
            const error = dialog.querySelector('[role="alert"]');
            if (approved && error.textContent.startsWith("Confirm the retention")) error.textContent = "";
          },
          true,
        ),
        note("Manual backups stay in place. Restore a copy from Backups."),
      ],
      "Schedule backup",
      () => {
        check(
          /^\d+$/.test(minutes.value) && /^\d+$/.test(keep.value),
          "Enter whole numbers for the interval and retention.",
        );
        check(approved, "Confirm the retention rule before scheduling.");
        return send({
          action: "schedule",
          task: "backup",
          minutes: Number(minutes.value),
          keep: Number(keep.value),
          destination: destination.value.trim(),
          binding: target.binding,
          confirmed: true,
        });
      },
      true,
    );
  }
  function scheduleDialog(s) {
    let task = s?.task || "doctor";
    const minutes = input(s?.minutes ?? 60, { inputmode: "numeric", maxlength: 5 });
    let worker = !!s?.worker;
    const selector = el("div", {}),
      hint = note("");
    function refreshTask() {
      if (worker && !Object.hasOwn(workerTasks, task)) task = "integrity";
      selector.replaceChildren(
        label(
          "Task",
          picker("Task", worker ? workerTasks : tasks, task, (value) => (task = value)),
        ),
      );
      hint.textContent = worker
        ? "Read-only checks continue after the console closes. Start the worker on the Jobs page to activate them."
        : "Runs in the open project host. A source change pauses the schedule. Tests execute the saved project’s code.";
    }
    refreshTask();
    popup(
      s ? "Edit schedule" : "Add schedule",
      [
        checkbox(
          "Use background worker",
          worker,
          (value) => {
            worker = value;
            refreshTask();
          },
          true,
        ),
        selector,
        label("Interval in minutes", minutes),
        hint,
        note("Missed intervals are combined into one run. Saving enables the schedule."),
      ],
      "Save schedule",
      () => {
        check(/^\d+$/.test(minutes.value), "Use whole minutes.");
        return send({ action: "schedule", task, worker, minutes: Number(minutes.value), schedule: s?.id });
      },
      true,
    );
  }
  function workerCard() {
    const mode = state.worker.status;
    const enabled = state.schedules.filter((s) => s.worker && s.enabled);
    const description = enabled.map((s) => tasks[s.task] + " every " + s.minutes + " min");
    const on = mode === "Running";
    const detail =
      mode === "Interrupted"
        ? "Worker interrupted. Start again to resume future checks. Unresolved runs stay in history."
        : on
          ? "Started " + when(state.worker.started) + ". Checks continue after the console closes."
          : "Check stored file, backup and release digests while the console is closed. No project code runs.";
    const verb = on ? "Stop worker" : "Start worker";
    const message = on
      ? "Finish any active check, then pause background scheduling."
      : "Start a local process that stays active after closing the browser or GUI. It reads private storage, verifies checksums and records results locally.";
    const action = button(verb, "terminal", () =>
      confirm(
        verb + " for " + design.name + "?",
        message +
          " " +
          enabled.length +
          " enabled " +
          (enabled.length === 1 ? "schedule" : "schedules") +
          (description.length ? " · " + description.join(", ") : "."),
        verb,
        { action: "worker", enabled: !on },
      ),
    );
    return panel(
      "Background worker",
      "terminal",
      ["Starting", "Stopping"].includes(mode) ? status(mode) : action,
      item(
        enabled.length + " enabled background " + (enabled.length === 1 ? "schedule" : "schedules"),
        detail,
        status(mode),
      ),
    );
  }
  function deadlineCard() {
    const plan = state.deadlines;
    if (!plan) return null;
    if (plan.blocked)
      return panel("Deadline checks", "timeOnly",
        button("Connections", "db", () => go("connections")), item("Check the service database", plan.blocked));
    const labels = {
      status: "Refresh deadlines", activate: "Activate checks", "run-once": "Run due check",
      retry: "Retry check", cancel: "Cancel check",
    };
    const queue = plan.queue || [];
    const current = new Set(plan.checks.map(c => c.id));
    const active = queue.filter(row => ["waiting", "running"].includes(row.status));
    const obsolete = active.some(row => !current.has(row.id));
    const pending = plan.checks.filter(c => !queue.some(row => row.id === c.id));
    const { notice, expiry } = plan;
    const timer = plan.checks.find(c => c.expireFrom);
    const configured = (!notice || notice.configured) && (!expiry || expiry.configured);
    const routing = c => {
      if (timer && c.id === timer.id) return " · " + timer.expireFrom + " → expired after " + timer.afterMinutes +
        " minutes, up to " + timer.withinMinutes + " minutes from status entry. Uses the UTC work calendar.";
      const n = plan.checks.find(check => check.id === c.id)?.notification;
      if (!n) return "";
      const message = n.template === "follow-up" ? "Follow-up needed" : "Deadline passed";
      const scope = n.from ? n.from + " → " + n.to : "Any overdue transition";
      return " · " + scope + " · “" + message + "” to " + n.team +
        (n.escalation ? ", then " + n.escalation + " after " + n.after + " minutes overdue" : "");
    };
    function gatewaySetup() {
      const copy = JSON.stringify(notice.template, null, 2);
      const dialog = modal("Gateway setup", el("div", { class: "body" },
        title(design.name, plan.connection + " · " + plan.database),
        note("An operator sets up one private profile for this service, connection and source version. Copy the empty template and complete it outside the project. Never put keys in the design."),
        title("1. Choose the private folder", "Start Kimepop with KIMEPOP_GUI_DEADLINE_DIR pointing to a private directory outside the project. On macOS and Linux use mode 700."),
        title("2. Save this file", "Set the HTTPS URL and a dedicated signing key of at least 32 bytes. Save the template as this filename with mode 600."),
        mono(notice.template.service + ".json"),
        el("pre", { class: "ops-profile" }, copy),
        title("3. Check the profile", "For a private certificate authority, add KIMEPOP_DEADLINE_CA with its absolute PEM path. Keep delivery confirmation keys separate. Refresh Jobs after saving."),
      ), el("footer", {}, button("Done", null, () => dialog.close()),
        primary("Copy template", "copy", () => capture(copy))));
      dialog.classList.add("ops-form", "drawer");
    }
    function expirySetup() {
      const copy = JSON.stringify(expiry.template, null, 2);
      const dialog = modal("Expiry setup", el("div",{class:"body"},
        title(design.name, plan.connection + " · " + plan.database),
        note("Use the same service and database for the status route and the worker. Require signed JWT authentication, a dedicated HTTPS endpoint and a private certificate authority. Local development access cannot expire records."),
        title("1. Prepare the service profile", "Point KIMEPOP_GUI_DEADLINE_DIR to a private folder outside this project. Set the full collection URL without a record ID, and the absolute path to the private CA certificate. On macOS and Linux use mode 700 for the folder and 600 for this file."),
        mono(expiry.template.service + ".json"),
        el("pre",{class:"ops-profile"},copy),
        title("2. Request a service credential", "Have the service’s trusted operator issue an HS256 JWT with principalType service, a lifetime of at most one hour, and this exact userId."),
        mono(timer.id),
        title("Only two permissions", timer.module + ":changeStatus and " + timer.module + ":expire"),
        title("3. Start the console", "Supply the credential through this private environment variable at host startup. Keep it out of files and designs. Reopen Jobs after replacing the credential or profile."),
        mono(expiry.tokenName),
        note("Use a dedicated service without linked sign-in, tenant restrictions or team notifications. For a standalone worker, provide KIMEPOP_EXPIRY_TOKEN directly to the worker process."),
      ),el("footer",{},button("Done",null,()=>dialog.close()),primary("Copy template","copy",()=>capture(copy))));
      dialog.classList.add("ops-form","drawer");
    }
    const expiryEffect = "Each eligible " + timer?.module + " record can move to expired. The status route checks the current version and time again. A failed run can leave earlier changes committed. Inspect history before retrying.";
    const explain = {
      status: "Read the saved queue. This runs the generated worker in status mode without activating or repeating any checks.",
      activate: "Register these versions in the service database. Existing versions stay as they are. Checks wait for a worker or a manual run.",
      "run-once": expiry ? "Run at most one due check. " + expiryEffect :
        notice ? "Run at most one due check. Overdue work can trigger the generic team notices below. Records and decisions stay unchanged." :
        "Claim at most one due check from this queue. Only totals return to Jobs. No records, decisions or notifications change.",
      cancel: "Stop this version. Completed scans remain in history. To activate it again, save a newer schedule in Workflow." +
        (notice ? " A notice already in flight cannot be recalled." : expiry ? " This cannot undo an expiry already committed." : ""),
      retry: expiry ? "Return the check to the queue. " + expiryEffect :
        "Reset this failed check and make it eligible for another run. No business action is retried.",
    };
    const identity = check => check.module + " · v" + check.version;
    function control(kind, job) {
      const verb = labels[kind];
      const targets = job ? [job] : kind === "run-once" ? active : kind === "activate" ? pending : plan.checks;
      const action = button(verb, null, () => {
        const lines = targets.map(c => item(identity(c),
          (c.first ? "First check " + when(c.first) : c.status + " · Attempt " + c.attempt + " of " + c.attempts) + routing(c)));
        const dialog = popup(verb, [
          title(design.name, plan.connection + " · " + plan.database),
          note(explain[kind]),
          ...(expiry?.configured && !["status","cancel"].includes(kind)
            ? [title("Signed service request", expiry.host + " · Credential expires " + when(expiry.until))] : []),
          ...(notice?.configured && !["status", "cancel"].includes(kind)
            ? [title("Signed notices", "Gateway " + notice.host + ". Notices contain no record or personal data.")] : []),
          title(targets.length + (targets.length === 1 ? " schedule" : " schedules")),
          list(...lines),
          note("This executes the saved project’s worker on the named connection. Continue only with a trusted service."),
        ], verb, () => send({
          action: "deadlines", control: kind, confirmed: true, review: plan.review,
          binding: plan.binding, ...(job ? { job: job.id } : {}),
        }));
        if (targets.length > 5) dialog.classList.add("drawer");
      });
      return disable(action, state.current || state.otherHost ? "Finish the current operation first." : "");
    }
    const tools = [control("status")];
    if (!plan.unknown && !obsolete && configured) {
      if (pending.length) tools.push(control("activate"));
      if (active.length) tools.push(control("run-once"));
    }
    const rows = [item(plan.connection + " · " + plan.database,
      plan.unknown ? "Outcome unknown. Refresh deadlines to check the queue without repeating the last command." :
      obsolete ? "Cancel the older active checks before starting this version." :
      plan.at ? "Queue checked " + when(plan.at) + ". Review worker history for outcomes." :
      "Refresh to inspect existing checks. Activate the saved schedules before running them.")];
    if (expiry) {
      const row = item(expiry.configured ? "Scheduled expiry · " + expiry.host : "Review the expiry profile",
        expiry.configured ? "Credential expires " + when(expiry.until) + ". Check activation and timing before running the worker." :
          "Ask the service operator to configure the HTTPS endpoint and a current credential. You can still inspect and cancel checks.",
        button("Expiry setup",null,expirySetup));
      row.dataset.returnKey = "deadline-expiry";
      rows.push(row);
    }
    if (notice) {
      const receipts = plan.receipts;
      const setup = item(notice.configured ? "Signed notices · " + notice.host : "Review the gateway profile",
        notice.configured ? "The worker can send generic reminders. Check the destination before activating or running checks." :
          "Set up this service’s private profile or refresh it after a source or connection change. You can still inspect and cancel checks.",
        button("Gateway setup", null, gatewaySetup));
      setup.dataset.returnKey = "deadline-gateway";
      rows.push(setup);
      if (receipts) rows.push(item(receipts.accepted + " accepted · " + receipts.confirmed + " confirmed",
        receipts.queued + " queued · " + receipts.dispatched + " awaiting a gateway receipt. All versions in this service. " +
        "Only a signed delivery report confirms delivery. Refresh deadlines for the latest counts."));
      else if (queue.length) rows.push(item("Delivery counts unavailable",
        "Check access to the receipt ledger and refresh deadlines. Queue status is shown separately."));
    }
    const automatic = plan.automation?.enabled;
    if (automatic || (configured && active.length && !plan.unknown && !obsolete && !pending.length)) {
      const verb = automatic ? "Pause automatic checks" : "Start automatic checks";
      const toggle = button(verb, null, () => {
        const dialog = popup(verb, [
          title(design.name, plan.connection + " · " + plan.database),
          note(automatic
            ? "Stop this host from starting more scans. A running check can finish. Schedules stay active for manual checks or other workers."
            : expiry ? "Run due checks through " + expiry.host + " while this host is open. " + expiryEffect
            : notice ? "Run due checks while this host is open. The worker can send generic notices through " + notice.host + ". No record or decision changes."
            : "Run the saved worker on this connection when a check is due. Only totals return to Jobs. No decisions or notifications change."),
          title(active.length + (active.length === 1 ? " schedule" : " schedules")),
          list(...active.map(c => item(identity(c), (c.status === "running" ? "Running" : "Next " + when(c.next)) + routing(c)))),
          !automatic && note("Use only a trusted project. Checks pause when this host closes or the operator, connection or source changes."),
        ].filter(Boolean), verb, () => send({
          action: "deadlineAutomation", enabled: !automatic, confirmed: true,
          binding: plan.binding, review: plan.review,
        }));
        if (active.length > 5) dialog.classList.add("drawer");
      });
      const row = item(automatic ? "Automatic while this host is open" : "Automatic checks",
        automatic ? "Started " + when(plan.automation.since) : plan.automation?.reason ||
          "Off. This host can run due checks while the project is open.",
        disable(toggle, state.otherHost || (!automatic && state.current) ? "Finish the current operation first." : ""));
      row.dataset.returnKey = "deadline-automation";
      rows.push(row);
    }
    if (plan.latest) {
      const report = plan.latest;
      rows.push(item(report.module + (report.expired !== undefined ? " · " + report.expired + " expired" : "") +
        " · " + report.overdue + " overdue · " + report.needsReview + " need review",
        "Last scan " + when(report.checkedAt) + "." +
          (report.needsReview ? " Review earlier workflow versions in Records." :
            report.overdue ? " Open Records to review overdue tasks." : ""),
        button("Records", "table", () => go("records", report.module))));
    }
    for (const task of [...pending, ...queue]) {
      const waiting = ["waiting", "running"].includes(task.status);
      const stateName = task.status ? task.status[0].toUpperCase() + task.status.slice(1) : plan.at ? "Inactive" : "Unchecked";
      const timing = task.next ? "Next " + when(task.next) : task.until ? "Lease ends " + when(task.until) :
        task.first ? "First check " + when(task.first) : "";
      const hint = [timing, task.attempts && "Attempt " + task.attempt + " of " + task.attempts].filter(Boolean).join(" · ");
      const kind = waiting ? "cancel" : task.status === "failed" && current.has(task.id) ? "retry" : null;
      const entry = item(identity(task), hint + routing(task), status(stateName),
        !plan.unknown && kind && (configured || kind === "cancel") ? control(kind, task) : null);
      entry.dataset.returnKey = "deadline-" + task.id;
      rows.push(entry);
    }
    const card = panel("Deadline checks", "timeOnly", actions(...tools), list(...rows));
    card.dataset.returnKey = "deadlines";
    return card;
  }
  function jobsPage() {
    const rows = state.schedules.map((s) =>
      item(
        s.backup ? "Backup · " + s.backup.destination : tasks[s.task],
        (s.backup ? s.backup.database + " · Keep " + s.backup.keep + " · " : "") +
          (s.worker ? "Worker" : "Project host") +
          " · Every " +
          s.minutes +
          " min · " +
          (!s.enabled
            ? "Paused"
            : s.worker && state.worker.status !== "Running"
              ? "Waiting for worker"
              : s.next <= Date.now()
                ? s.backup && state.server.status !== "Stopped"
                  ? "Waiting for server to stop"
                  : "Queued"
                : "Next run " + when(s.next)),
        actions(
          s.enabled && s.backup
            ? disable(
                button("Back up now", "save", () =>
                  confirm(
                    "Create one backup?",
                    "Back up " +
                      s.backup.database +
                      " to " +
                      s.backup.destination +
                      ". Keep the latest " +
                      s.backup.keep +
                      " verified snapshots in this schedule.",
                    "Create backup",
                    { action: "run", task: "backup", schedule: s.id },
                  ),
                ),
                state.server.status !== "Stopped"
                  ? "Stop the service before backing up."
                  : state.current
                    ? "Wait for the active job."
                    : "",
              )
            : s.enabled && s.worker && state.worker.status === "Running"
              ? disable(
                  button("Run now", null, () => perform({ action: "dispatch", schedule: s.id })),
                  (s.next <= Date.now() ||
                    state.runs.some((r) => r.schedule === s.id && r.status === "Running")) &&
                    "Already queued",
                )
              : null,
          button(s.enabled ? "Pause" : "Resume", null, () =>
            perform({ action: "pause", schedule: s.id, paused: s.enabled }),
          ),
          s.backup
            ? button("Backups", "db", () => go("backups"))
            : button("Edit", "pen", () => scheduleDialog(s)),
          button("Remove", "trash", () =>
            confirm(
              "Remove schedule?",
              "Remove one " +
                (s.backup
                  ? "backup for " + s.backup.destination + " · " + s.backup.database
                  : tasks[s.task].toLowerCase()) +
                " schedule running every " +
                s.minutes +
                " minutes. The run history" +
                (s.backup ? " and snapshots stay" : " stays") +
                " available.",
              "Remove schedule",
              { action: "unschedule", schedule: s.id, task: s.task },
            ),
          ),
        ),
      ),
    );
    rows.forEach((row, index) => (row.dataset.returnKey = "schedule-" + state.schedules[index].id));
    const newTask = button("Run task", "terminal", () => {
      let task = "doctor";
      popup(
        "Run task",
        [
          label(
            "Task",
            picker("Task", tasks, task, (v) => (task = v)),
          ),
          note("Runs once using your saved project."),
        ],
        "Run task",
        () => send({ action: "run", task }),
      );
    });
    const stale = state.backupLock;
    return [
      ...(stale
        ? [
            panel(
              "Interrupted database operation",
              "db",
              button("Review lock", null, () =>
                confirm(
                  "Release the abandoned database lock?",
                  "The host that held lock " +
                    stale.id +
                    " stopped. Check for active database tools and inspect any partial backup or restore. This releases that single lock without running the task again.",
                  "Release lock",
                  { action: "recoverBackupLock", lock: stale.id },
                ),
              ),
              item(
                "Check the previous operation",
                "Started " + when(stale.started) + " · Review running database tools before continuing.",
              ),
            ),
          ]
        : []),
      ...(state.deadlines ? [deadlineCard()] : []),
      panel(
        "Schedules",
        "dateOnly",
        actions(
          newTask,
          button("Schedule backup", "save", backupDialog),
          primary("Add schedule", "plus", () => scheduleDialog()),
        ),
        rows.length
          ? list(...rows)
          : blank(state.deadlines ? "No task schedules yet. Manage deadline checks separately." :
            "No schedules yet. Run a task once or repeat it at a set interval."),
      ),
      workerCard(),
      history(state.runs),
    ];
  }
  function eventDialog() {
    const options = settingsChecks(eventLabels, state.events);
    const filter = input(state.filter, { maxlength: 64, placeholder: "All domain events" });
    let match = state.match || "contains";
    const modules = Object.fromEntries(
      design.modules.map((m) => [m.name, m.name + (m.domain ? " · " + m.domain : "")]),
    );
    for (const name of state.eventModules || [])
      if (!Object.hasOwn(modules, name)) modules[name] = name + " · Unavailable";
    const selected = settingsChecks(modules, state.eventModules || []);
    const search = input("", { placeholder: "Module or domain", maxlength: 64 });
    search.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.stopPropagation();
        e.preventDefault();
      }
    });
    const caption = () =>
      ({ contains: "Event name contains", exact: "Exact event name", suffix: "Event action suffix" })[match];
    const term = label(caption(), filter);
    const summary = el("p", { class: "ops-note", role: "status" });
    const list = el(
      "div",
      { class: "ops-event-modules", role: "group", "aria-label": "Event modules" },
      ...selected.controls,
    );
    const describe = () => {
      let visible = 0;
      for (const item of selected.controls) {
        item.hidden = !item.textContent.toLowerCase().includes(search.value.trim().toLowerCase());
        if (!item.hidden) visible++;
      }
      summary.textContent =
        (!visible ? "No matching modules. " : "") +
        (selected.values.size
          ? selected.values.size + " selected · " + [...selected.values].join(", ")
          : "All modules, including new modules.");
    };
    search.addEventListener("input", describe);
    list.addEventListener("change", describe);
    describe();
    const dialog = popup(
      "Event settings",
      [
        note("Choose what to collect in this project’s local inbox."),
        ...options.controls,
        label(
          "Match event names",
          picker(
            "Event matching",
            { contains: "Contains", exact: "Exact name", suffix: "Action suffix" },
            match,
            (v) => {
              match = v;
              term.firstChild.textContent = caption();
            },
          ),
        ),
        term,
        ...(selected.controls.length ? [label("Filter modules", search), summary, list] : []),
        note(
          "Names are matched without case. Use CREATED as an action suffix for create events. Only identified modules match a selection. Live delivery is best effort. Saving starts a new recovery window for the current service or the next service you start.",
        ),
      ],
      "Save settings",
      () =>
        send({
          action: "notify",
          events: [...options.values],
          filter: filter.value.trim(),
          match,
          modules: [...selected.values],
        }),
      true,
    );
    if (selected.controls.length > 3) dialog.classList.add("ops-detail");
  }
  let discovering = false;
  async function recoverDialog() {
    if (attempt) return unknown();
    if (discovering || sending) return;
    discovering = true;
    const version = state.version;
    feedback("Checking the service and signed-in account…");
    let info;
    try {
      info = await request("/admin", { action: "describe" });
    } catch {
      if (!signal.aborted) feedback("Could not check the active account. Refresh and try again.");
      return;
    } finally {
      discovering = false;
    }
    if (signal.aborted) return;
    if (info.dev || !info.authenticated)
      return feedback(
        "Sign in to a service account with record, audit and export access.",
        button("Open users", null, () => go("users")),
      );
    const modules = info.modules.filter(
      (m) =>
        m.idField &&
        m.domain !== "iam" &&
        (!state.eventModules.length || state.eventModules.includes(m.name)) &&
        info.routes.some(
          (r) =>
            r.module === m.name &&
            r.method === "GET" &&
            r.path === m.base + "/{" + m.idField + "}/audit/export",
        ),
    );
    if (!modules.length) return feedback("Enable audit exports on a subscribed business module first.");
    message.replaceChildren();
    let module = modules[0].name;
    const record = input("", { maxlength: 200, autocomplete: "off", spellcheck: false });
    const dialog = popup(
      "Recover events",
      [
        note(
          "Check up to 100 recent audit entries for one record. This uses your export permission and may add an access entry to the service audit.",
        ),
        label(
          "Module",
          picker(
            "Module",
            Object.fromEntries(modules.map((m) => [m.name, m.name])),
            module,
            (v) => (module = v),
          ),
        ),
        label("Record ID", record),
        note(
          "Check creation, updates, status changes, archiving and restoration since " +
            when(state.recoverySince) +
            ". Only matching events appear. Delivery receipts stay here. Recovery sends no desktop alerts.",
        ),
      ],
      "Check history",
      async () => {
        check(!sending && !attempt, "Check the previous operation first.");
        check(record.value.trim(), "Enter the record ID.");
        sending = true;
        clearTimeout(timer);
        sequence++;
        let result;
        try {
          const id = await reserve("recover-events");
          result = await request("/admin", {
            action: "recover-events",
            id,
            revision: workspace.revision,
            version,
            module,
            recordId: record.value.trim(),
            archiveScope: info.archiveScope,
          });
          remember(null);
        } catch (error) {
          if (!attempt || (error.httpStatus && error.httpStatus < 500)) {
            remember(null);
            throw error;
          }
          if (!signal.aborted) unknown();
          return;
        } finally {
          sending = false;
          if (!signal.aborted && !attempt) timer = setTimeout(() => load(false, true), 8000);
        }
        if (signal.aborted || !dialog.open) return;
        dialog.close();
        const { events } = result;
        const newly = events.filter((x) => x.delivery === "Recovered now").length;
        const eventName = (name) =>
          el("span", {}, ...name.split("_").flatMap((part, i) => (i ? ["_", el("wbr"), part] : [part])));
        const drawer = modal(
          "Record notifications",
          list(
            item(
              module + " · " + record.value.trim(),
              events.length +
                (events.length === 1 ? " match" : " matches") +
                " · " +
                newly +
                " recovered now. Private to this account. Checked up to 100 audit entries since " +
                when(result.since) +
                ".",
            ),
            ...(events.length
              ? events.map((x) =>
                  item(eventName(x.name), new Date(x.at).toLocaleString(), status(x.delivery)),
                )
              : [blank("No matching lifecycle events in this window.")]),
          ),
        );
        drawer.classList.add("ops-detail");
        signal.addEventListener("abort", () => drawer.close(), { once: true });
      },
      true,
    );
  }
  function eventChannels() {
    return Object.keys(eventLabels).filter((k) => state.events.includes(k)).map((k) => eventLabels[k]);
  }
  function eventsPage() {
    const unseen = state.inbox.filter((x) => !x.read);
    const selected = unreadOnly ? unseen : state.inbox;
    const filter = el("div", { class: "ops-options", role: "group", "aria-label": "Notification filter" });
    for (const [name, value] of [
      ["All", false],
      ["Unread", true],
    ]) {
      const b = button(name, null, () => {
        unreadOnly = value;
        window.history.replaceState({ ...window.history.state, unreadOnly }, "");
        render();
        focusChoice(pane.querySelector(".ops-options"));
      });
      b.setAttribute("aria-pressed", String(value === unreadOnly));
      filter.append(b);
    }
    responsiveChoices(filter);
    const rows = selected.map((x) =>
      item(
        x.message,
        when(x.at) + " · " + eventLabels[x.kind] + (x.module ? " · " + x.module : ""),
        x.run && state.runs.some((r) => r.id === x.run)
          ? button("View run", null, () => lookupRun(x.run))
          : null,
        x.read
          ? status("Read")
          : button("Mark read", "check", () => perform({ action: "read", ids: [x.id] })),
      ),
    );
    const channels = eventChannels();
    return [
      panel(
        "Subscriptions",
        "workflow",
        actions(
          state.recoverySince
            ? button("Recover events", "refresh", recoverDialog)
            : state.events.includes("domain") && state.server.status === "Stopped"
              ? button("Open server", "terminal", () => go("server"))
              : null,
          button("Event settings", "sliders", eventDialog),
        ),
        item(
          channels.join(" · ") || "Collection paused",
          (state.events.includes("domain") && state.eventModules?.length
            ? "Modules · " + state.eventModules.join(", ") + ". "
            : "") +
            (state.filter && state.events.includes("domain")
              ? { exact: "Exact name ", suffix: "Action suffix ", contains: "Names containing " }[
                  state.match || "contains"
                ] +
                state.filter +
                ". "
              : "") +
            "The latest 200 notifications are kept on this computer." +
            (!state.events.includes("domain")
              ? ""
              : state.recoverySince
                ? " Live delivery is best effort. Recover matching record changes since " +
                  when(state.recoverySince) +
                  "."
                : state.server.status !== "Running"
                  ? " Start the managed server to check missed events."
                  : !state.server.eventJournal
                    ? " Update the generated service for event recovery."
                    : " Save subscriptions on the active database to start a recovery window."),
        ),
      ),
      desktopCard(channels),
      panel(
        "Inbox",
        "document",
        actions(
          filter,
          unseen.length
            ? button("Mark all read", "check", () =>
                perform({ action: "read", ids: unseen.map((x) => x.id) }),
              )
            : null,
          button("Refresh", null, checkNow),
        ),
        rows.length
          ? list(...rows)
          : blank(
              unreadOnly
                ? "You have no unread notifications."
                : "No notifications yet. Start the server or run a task to collect selected events.",
            ),
        unseen.length,
      ),
    ];
  }
  async function perform(data) {
    try {
      await send(data);
    } catch (e) {
      feedback(e.message, button("Refresh", null, checkNow));
    }
  }
  function storageDialog() {
    const config = state.storage;
    const limit = input(config.limit, { inputmode: "numeric", maxlength: 6 });
    const days = input(String(config.days || 0), { inputmode: "numeric", maxlength: 4 });
    const options = settingsChecks(formats, config.types);
    let provider = config.provider || "local";
    const profile = () => state.providers.find((p) => p.id === provider);
    const help = el("p", { class: "ops-note", role: "status" });
    const describe = () => {
      const min = profile()?.minDays || 0;
      help.textContent =
        provider === "local"
          ? "Keep one private local copy. Set 0 days to allow immediate deletion."
          : "Keep the local copy and send a verified copy to S3. Keep versions for at least " +
            min +
            " day" +
            (min === 1 ? "" : "s") +
            ". The operator manages S3 retention.";
    };
    describe();
    const destinations = Object.fromEntries([
      ["local", "Local only"],
      ...state.providers.map((p) => [p.id, "S3 · " + p.label]),
    ]);
    const choose = picker("Storage provider", destinations, provider, (value) => {
      provider = value;
      if (Number(days.value) < (profile()?.minDays || 0)) days.value = String(profile().minDays);
      describe();
    });
    const settings = popup(
      "Storage settings",
      [
        state.providers.length || provider !== "local"
          ? label("Storage provider", choose)
          : title("Local only", "An operator can add private S3 providers in file-storage.json."),
        help,
        label("Keep versions for (days)", days),
        label("Maximum bytes per file", limit),
        note(
          "Choose 1 to 524,288 bytes. Changes apply to new uploads and the next managed launch. Existing copies retain their policies.",
        ),
        el("div", { class: "stack", role: "group", "aria-label": "Allowed formats" }, ...options.controls),
      ],
      "Save settings",
      () => {
        check(/^\d+$/.test(limit.value), "Use a whole number of bytes.");
        const min = profile()?.minDays || 0;
        check(provider === "local" || profile(), "Choose an available provider.");
        check(
          /^\d+$/.test(days.value) && Number(days.value) >= min && Number(days.value) <= 3650,
          "Keep versions for at least " + min + " day" + (min === 1 ? "" : "s") + " and at most 3,650 days.",
        );
        return send({
          action: "storage",
          limit: Number(limit.value),
          types: [...options.values],
          days: Number(days.value),
          provider,
          binding: profile()?.binding || "",
        });
      },
      true,
    );
    days.addEventListener("input", () => {
      const alert = settings.querySelector('[role="alert"]');
      if (alert.textContent.startsWith("Keep versions for at least")) alert.textContent = "";
    });
  }
  const destination = () => {
    const { provider, binding } = state.storage;
    return !provider || provider === "local"
      ? null
      : state.providers.find((p) => p.id === provider && p.binding === binding);
  };
  function upload() {
    const { limit, types } = state.storage;
    const doc = documentPicker("File", types.join(","), limit);
    popup(
      "Upload file",
      [
        note(
          "One file up to " + limit.toLocaleString() + " bytes. Repeated names create independent versions.",
        ),
        doc.ui,
        note(
          (destination()
            ? "Store privately on this computer and send one copy to S3 · " + destination().label + "."
            : "Store privately on this computer.") +
            (state.storage.days ? " Deletion is blocked for " + state.storage.days + " days." : "") +
            " No record will be linked.",
        ),
      ],
      "Store file",
      async () => {
        const f = doc.read();
        await send({
          action: "upload",
          profileBinding: state.storage.binding || "",
          name: f.name,
          type: f.type,
          data: asBase64(new Uint8Array(await f.arrayBuffer())),
        });
      },
      true,
    );
  }
  async function download(f, mirror = false) {
    try {
      feedback("Verifying " + f.name + "…");
      const result = await call({
        action: mirror ? "downloadMirror" : "download",
        file: f.id,
        sha256: f.sha256,
      });
      if (signal.aborted) return;
      await saveVerified(f, result, () => !signal.aborted);
      if (signal.aborted) return;
      feedback("Download started · " + f.name);
    } catch (e) {
      feedback(e.message, button("Refresh", null, checkNow));
    }
  }
  async function saveVerified(f, result, active) {
    const data = result instanceof ArrayBuffer
      ? new Uint8Array(result) : Uint8Array.from(atob(result.data), (x) => x.charCodeAt(0));
    const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", data)), (x) =>
      x.toString(16).padStart(2, "0"),
    ).join("");
    check(sha256 === f.sha256 && data.length === f.size, "File integrity check failed.");
    const a = el("a", {
      download: f.name,
      href: URL.createObjectURL(new Blob([data], { type: "application/octet-stream" })),
    });
    if (!active()) {
      URL.revokeObjectURL(a.href);
      return;
    }
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  async function browseAttachments() {
    feedback("Checking file access…");
    let info;
    try {
      info = await request("/admin", { action: "describe" });
    } catch (e) {
      if (!signal.aborted) feedback(e.message);
      return;
    }
    if (signal.aborted) return;
    const modules = info.modules.filter((m) => m.attachmentReader);
    if (!modules.length)
      return feedback("Enable Record files in Document routes or add a file, image or document field first.");
    if (!info.dev && !info.authenticated)
      return feedback(
        "Sign in to browse record attachments.",
        button("Sign in", null, () => go("users")),
      );
    message.replaceChildren();
    let module = modules[0].name;
    const record = input("", { maxlength: 128 });
    const lookup = popup(
      "Browse attachments",
      [
        label(
          "Module",
          picker(
            "Module",
            Object.fromEntries(modules.map((m) => [m.name, m.name])),
            module,
            (value) => (module = value),
          ),
        ),
        label("Record ID", record),
        note("Only files attached to this record are listed. Download access is checked separately."),
      ],
      "Find attachments",
      async () => {
        const recordId = record.value.trim();
        check(recordId, "Enter the record ID.");
        const selection = { revision: workspace.revision, module, recordId, archiveScope: info.archiveScope };
        const { files } = await request("/admin", { action: "record-files", ...selection });
        lookup.addEventListener(
          "close",
          () => {
            if (!signal.aborted)
              showAttachments(selection, files, modules.find((m) => m.name === selection.module)?.upload);
          },
          { once: true },
        );
      },
    );
  }
  function showAttachments(selection, files, upload) {
    const status = el("p", { role: "status", class: "ops-note" });
    const body = el(
      "div",
      { class: "body" },
      title(selection.module, selection.recordId),
      note(files.length === 1 ? "1 attachment" : files.length + " attachments"),
      status,
    );
    const dialog = modal("Record attachments", body);
    dialog.classList.add("ops-detail", "ops-attachments");
    const active = () => dialog.open && !signal.aborted;
    const rows = list();
    body.append(rows);
    if (!files.length)
      rows.append(
        blank(
          upload
            ? "This record has no attachments."
            : "No saved references with an active grant for this account and record.",
        ),
      );
    for (const f of files) {
      const save = button("Download attachment", "download", async () => {
        const controls = rows.querySelectorAll("button");
        for (const b of controls) b.disabled = true;
        status.textContent = "Checking file access and integrity…";
        try {
          const result = await request("/admin", {
            action: "record-download",
            ...selection,
            fileId: f.fileId,
            sha256: f.sha256,
          });
          if (!active()) return;
          await saveVerified(f, result, active);
          if (!active()) return;
          for (const b of controls) b.disabled = false;
          save.focus({ preventScroll: true });
          status.textContent = "Download started · " + f.name;
        } catch {
          if (!active()) return;
          rows.replaceChildren();
          status.textContent = "Reload attachments. The file, account or permissions may have changed.";
          const reload = button("Browse attachments", null, () => {
            dialog.close();
            browseAttachments();
          });
          body.append(reload);
          reload.focus();
        }
      });
      rows.append(
        item(
          f.name,
          f.contentType + " · " + f.size.toLocaleString() + " bytes · " + when(f.createdAt),
          mono(f.fileId),
          actions(
            button("Copy file ID", "copy", () => capture(f.fileId)),
            save,
          ),
        ),
      );
    }
  }
  function fileDetails(f) {
    const dialog = modal(
      "File details",
      el(
        "div",
        { class: "body" },
        title(f.name, "v" + f.version + " · " + f.type + " · " + f.size.toLocaleString() + " bytes"),
        title("Stored", when(f.at)),
        f.retainUntil ? title("Protected from local deletion until", when(f.retainUntil)) : null,
        f.mirror
          ? title(
              "S3 · " + f.mirror.label,
              f.mirror.state +
                " · The object name equals the file ID. Remote retention follows the operator’s lifecycle policy.",
            )
          : null,
        title("File ID"),
        mono(f.id),
        button("Copy file ID", "copy", () => capture(f.id)),
        title("SHA-256"),
        mono(f.sha256),
        button("Copy checksum", "copy", () => capture(f.sha256)),
        f.retained ? note("Retained to protect potential file references in existing records.") : null,
        f.grant ? title("Access expires", when(f.expires)) : null,
      ),
    );
    dialog.classList.add("ops-detail");
  }
  const adminKey = storage + ".attachment";
  function attachmentProgress() {
    feedback(
      "Outcome unknown. Check the receipt before attaching another file.",
      button("Check status", null, checkAttachment),
    );
  }
  async function checkAttachment() {
    const id = sessionStorage.getItem(adminKey);
    if (!id) return;
    let receipt;
    try {
      receipt = await request("/admin", { action: "status", id });
    } catch {
      if (!signal.aborted) attachmentProgress();
      return;
    }
    if (signal.aborted || sessionStorage.getItem(adminKey) !== id) return;
    if (receipt.state === "pending" || receipt.state === "unknown") {
      attachmentProgress();
      return;
    }
    sessionStorage.removeItem(adminKey);
    feedback(
      receipt.state === "complete"
        ? receipt.description?.startsWith("Save file reference")
          ? "Reference saved."
          : "Attachment saved."
        : "Attachment rejected. Check record access.",
    );
  }
  async function attach(f) {
    if (sessionStorage.getItem(adminKey)) return checkAttachment();
    let info;
    feedback("Checking file permissions…");
    try {
      info = await request("/admin", { action: "describe" });
    } catch (e) {
      feedback(e.message);
      return;
    }
    if (signal.aborted) return;
    const modules = info.modules.filter((m) => m.upload);
    if (!modules.length) return feedback("No generated module accepts uploads.");
    if (!info.dev && !info.authenticated)
      return feedback(
        "Sign in before attaching files.",
        button("Sign in", null, () => go("users")),
      );
    message.replaceChildren();
    const set = Object.fromEntries(modules.map((m) => [m.name, m.name]));
    let module = modules[0].name;
    const record = input("", { maxlength: 128 });
    popup(
      "Attach to record",
      [
        title(f.name, "v" + f.version + " · " + f.size.toLocaleString() + " bytes"),
        label(
          "Module",
          picker("Module", set, module, (v) => (module = v)),
        ),
        label("Record ID", record),
        note(
          "Send one copy to this record. The service enforces its upload policy and your account permissions.",
        ),
      ],
      "Attach file",
      async () => {
        check(record.value.trim(), "Enter the record ID.");
        return saveAttachment({
          action: "upload",
          archiveScope: info.archiveScope,
          fileId: f.id,
          sha256: f.sha256,
          module,
          recordId: record.value.trim(),
        });
      },
      true,
    );
  }
  async function saveAttachment(selection) {
    check(!sessionStorage.getItem(adminKey), "Check the previous attachment first.");
    const id = crypto.randomUUID();
    sessionStorage.setItem(adminKey, id);
    let response;
    try {
      response = await request("/admin", {
        ...selection,
        id,
        revision: workspace.revision,
        confirmed: true,
      });
    } catch (e) {
      if (e.httpStatus && e.httpStatus < 500) {
        sessionStorage.removeItem(adminKey);
        throw e;
      }
      attachmentProgress();
      return;
    }
    if (response.state === "pending" || response.state === "unknown") {
      attachmentProgress();
      return;
    }
    sessionStorage.removeItem(adminKey);
    check(
      response.state === "complete",
      response.status === 401
        ? "Sign in and retry."
        : "Check the record ID, upload permission and file policy.",
    );
    if (!signal.aborted) feedback(selection.action === "upload" ? "Attachment saved." : "Reference saved.");
  }
  async function reference(f, draft) {
    if (sessionStorage.getItem(adminKey)) return checkAttachment();
    feedback("Checking record access…");
    let info;
    try {
      info = await request("/admin", { action: "describe" });
    } catch (e) {
      if (!signal.aborted) feedback(e.message);
      return;
    }
    if (signal.aborted) return;
    if (!info.dev && !info.authenticated)
      return feedback(
        "Sign in as the user with this file grant.",
        button("Sign in", null, () => go("users")),
      );
    const options = info.modules
      .filter((m) => m.attachmentReader)
      .flatMap((m) =>
        m.fields
          .filter(
            (field) =>
              !field.array &&
              (["file", "document"].includes(field.type) ||
                (field.type === "image" && f.type.startsWith("image/"))),
          )
          .map((field) => ({
            module: m.name,
            field: field.name,
            label: m.name + " · " + field.name + " (" + field.type + ")",
          })),
      );
    if (!options.length || !info.nodeGuard)
      return feedback("Upgrade the framework or add a compatible managed field.");
    const index = draft ? options.findIndex((o) => o.module === draft.module && o.field === draft.field) : 0;
    if (
      draft &&
      (draft.archiveScope !== info.archiveScope ||
        index < 0 ||
        draft.fileId !== f.id ||
        draft.sha256 !== f.sha256)
    )
      return feedback("The account or reference target changed. Start a new review.");
    let selected = String(index);
    const record = input(draft?.recordId || "", { maxlength: 128 });
    message.replaceChildren();
    const lookup = popup(
      "Save reference",
      [
        title(f.name, "v" + f.version + " · " + f.size.toLocaleString() + " bytes"),
        label(
          "Record field",
          picker(
            "Record field",
            Object.fromEntries(options.map((item, i) => [i, item.label])),
            selected,
            (value) => (selected = value),
          ),
        ),
        label("Record ID", record),
        note("Use the account and record on the active grant. Only empty fields can be filled."),
      ],
      "Review reference",
      async () => {
        const { module, field } = options[selected];
        const recordId = record.value.trim();
        check(recordId, "Enter the record ID.");
        const target = {
          fileId: f.id,
          sha256: f.sha256,
          module,
          field,
          recordId,
          archiveScope: info.archiveScope,
        };
        const { version } = await request("/admin", {
          action: "reference-review",
          revision: workspace.revision,
          ...target,
        });
        lookup.addEventListener(
          "close",
          () => {
            if (signal.aborted) return;
            const review = popup(
              "Review reference",
              [
                title("File", f.name + " · v" + f.version),
                title("Field", module + " · " + field),
                title("Record", recordId + " · v" + version),
                button("Edit target", "pen", () => {
                  review.close();
                  reference(f, target);
                }),
                note(
                  "Save this file reference to the empty field. The source file stays in private storage after access expires.",
                ),
              ],
              "Save reference",
              () => saveAttachment({ action: "reference-save", version, ...target }),
            );
          },
          { once: true },
        );
      },
      true,
    );
  }
  function grant(f) {
    const modules = design.modules.filter((m) =>
      m.fields.some((field) => ["file", "image", "document"].includes(field.type)),
    );
    if (!modules.length) return feedback("Add a file, image or document field to a module first.");
    let module = modules[0].name;
    const record = input("", { maxlength: 128 }),
      actor = input("", { maxlength: 128 });
    popup(
      "Grant access",
      [
        title(f.name, "v" + f.version + " · " + f.size.toLocaleString() + " bytes"),
        label(
          "Module",
          picker(
            "Module",
            Object.fromEntries(modules.map((m) => [m.name, m.name])),
            module,
            (m) => (module = m),
          ),
        ),
        label("Record ID", record),
        label("User ID", actor),
        note(
          "Allow this account to save and read a reference on one record for 15 minutes on this server. The API also checks record and file permissions. Granting access retains this private version indefinitely, even after revocation.",
        ),
      ],
      "Grant access",
      () =>
        send({
          action: "link",
          confirmed: true,
          file: f.id,
          sha256: f.sha256,
          module,
          recordId: record.value.trim(),
          actor: actor.value.trim(),
        }),
      true,
    );
  }
  const fileModules = (workspace.design || design).modules.filter((m) => m.domain !== "iam" && !m.iam);
  const acceptsFiles = design.runtime === "go" || fileModules.some((m) => m.behavior?.files);
  const hasReferences = fileModules.some((m) =>
    m.fields.some((field) => ["file", "document", "image"].includes(field.type)),
  );
  function fileActions(f) {
    const buttons = [];
    const needsVerification = f.mirror && f.mirror.state !== "Verified";
    if (design.runtime === "node" || design.runtime === "nodejs") {
      buttons.push(button("Copy file ID", "copy", () => capture(f.id)));
      if (f.grant) {
        if (hasReferences && state.server.origin && !needsVerification && f.expires > Date.now())
          buttons.push(button("Save reference", null, () => reference(f)));
        buttons.push(
          button("Revoke access", null, () =>
            confirm(
              "Revoke access?",
              "End access for " +
                f.name +
                " v" +
                f.version +
                ". This keeps the private file and saved references.",
              "Revoke access",
              { action: "unlink", file: f.id },
            ),
          ),
        );
      } else if (hasReferences && state.server.origin && !needsVerification)
        buttons.push(button("Grant access", null, () => grant(f)));
    }
    if (acceptsFiles && state.server.origin && !needsVerification)
      buttons.push(button("Attach to record", null, () => attach(f)));
    return buttons;
  }
  function remoteControls(f) {
    const m = f.mirror;
    if (!m) return null;
    const base = { file: f.id, sha256: f.sha256 };
    const available = state.providers.some((p) => p.binding === m.binding && p.id === m.provider);
    const buttons = [];
    let hint;
    if (!available)
      hint = "Ask the operator to restore this version’s original profile. Local downloads stay available.";
    else if (f.transferring) {
      hint = "Checking the private S3 copy…";
      buttons.push(button("Check status", null, checkNow));
    } else if (m.state === "Verified") {
      hint = "Verified " + when(m.checkedAt) + ". The operator manages remote retention.";
      buttons.push(
        button("Download S3 copy", "download", () => download(f, true)),
        button("Restore local", null, () =>
          confirm(
            "Restore one local version?",
            "Replace the local bytes of " +
              f.name +
              " v" +
              f.version +
              " with the verified " +
              f.size.toLocaleString() +
              "-byte copy from " +
              m.label +
              ". Other versions and grants stay unchanged.",
            "Restore version",
            { action: "recoverFile", ...base },
          ),
        ),
        button("Verify S3 copy", "check", () => perform({ action: "checkMirror", ...base })),
      );
    } else if (["Rejected", "Missing"].includes(m.state)) {
      hint =
        (m.state === "Rejected" ? "Upload rejected." : "The object was not found.") +
        " The local copy is safe. Check write permissions before trying again.";
      buttons.push(
        button("Retry upload", null, () =>
          confirm(
            "Retry upload?",
            "Send " +
              f.name +
              " v" +
              f.version +
              " to " +
              m.label +
              ". The request cannot overwrite an existing object.",
            "Retry upload",
            { action: "retryMirror", ...base },
          ),
        ),
      );
    } else {
      hint =
        "The S3 copy could not be verified. Check status to read the saved object without uploading again.";
      buttons.push(button("Check status", null, () => perform({ action: "checkMirror", ...base })));
    }
    return el(
      "div",
      { class: "ops-remote" },
      title("S3 · " + m.label, hint),
      status(f.transferring ? "Running" : !available ? "Unavailable" : m.state),
      buttons.length ? actions(...buttons) : null,
    );
  }
  function filesPage() {
    const used = state.files.reduce((v, f) => v + f.size, 0);
    const { types, limit } = state.storage;
    const unavailable = state.storage.provider && state.storage.provider !== "local" && !destination();
    const config = stats(
      stat("Used", used.toLocaleString() + " bytes"),
      stat("Project capacity", "32 MiB"),
      stat("File limit", limit.toLocaleString() + " bytes"),
    );
    const rows = state.files.map((f) =>
      el(
        "div",
        { class: "ops-version", "data-return-key": "file-" + f.id },
        item(
          f.name,
          "v" +
            f.version +
            " · " +
            f.type +
            " · " +
            f.size.toLocaleString() +
            " bytes · " +
            when(f.at) +
            (f.retainUntil > Date.now() ? " · Protected until " + when(f.retainUntil) : ""),
          actions(
            button("Details", null, () => fileDetails(f)),
            button("Download", "download", () => download(f)),
            ...fileActions(f),
            f.retained ||
              f.transferring ||
              f.retainUntil > Date.now() ||
              f.mirror?.state === "Outcome unknown"
              ? null
              : button("Delete", "trash", () =>
                  confirm(
                    "Delete this version?",
                    "Permanently delete " +
                      f.name +
                      " v" +
                      f.version +
                      " (" +
                      f.size.toLocaleString() +
                      " bytes). Other versions are unaffected." +
                      (f.mirror
                        ? " This removes the local copy and its recovery link. The provider’s copy stays under its retention policy."
                        : ""),
                    "Delete version",
                    { action: "deleteFile", file: f.id, sha256: f.sha256 },
                  ),
                ),
          ),
        ),
        remoteControls(f),
      ),
    );
    return [
      panel(
        "Storage policy",
        "sliders",
        disable(
          button("Storage settings", "sliders", storageDialog),
          state.server.origin && "Stop the server to change upload limits.",
        ),
        list(
          config,
          item(
            unavailable
              ? "Storage profile unavailable"
              : destination()
                ? "Local + S3 · " + destination().label
                : "Local only",
            unavailable
              ? "New uploads are paused. Restore the original operator profile or select another destination."
              : (state.storage.days
                  ? "New versions are protected from deletion for " +
                    state.storage.days +
                    (state.storage.days === 1 ? " day. " : " days. ")
                  : "") +
                  (destination()
                    ? "Each upload keeps a local copy and a verified S3 copy."
                    : "Files stay in this project’s private directory."),
          ),
          state.providerError
            ? blank("Check the operator’s private file-storage.json and permissions to use S3.")
            : null,
          !state.server.origin
            ? item(
                "Record attachments",
                "Start the managed server to connect stored files to existing records.",
                button("Server", "terminal", () => go("server")),
              )
            : item(
                "Record attachments",
                "Find and download files from the running service.",
                button("Browse attachments", "folder", browseAttachments),
              ),
          item("Accepted formats", types.map((k) => formats[k]).join(" · ")),
          item(
            "Managed service",
            state.storage.configured
              ? acceptsFiles
                ? design.runtime !== "go" && hasReferences
                  ? "Restart to apply record upload limits. File reference grants expire when the service stops."
                  : "The next server launch enforces these limits for managed uploads."
                : "File grants apply to the running service only. Existing project resolvers take priority."
              : "Uses the project’s existing upload configuration.",
          ),
        ),
      ),
      panel(
        "Private project files",
        "folder",
        actions(
          button("Verify files", "check", () => runTask("integrity")),
          disable(primary("Upload file", "plus", upload), unavailable && "Choose an available provider."),
        ),
        rows.length
          ? list(...rows)
          : blank("No files stored. Upload a file to keep a private, verified copy outside the source tree."),
        rows.length,
      ),
    ];
  }
  const extensionPolicies = {
    noIndex: "Prevent search indexing",
    noStore: "Disable response caching",
    requestId: "Generate request IDs",
  };
  const summarizeFields = (fields) =>
    fields
      .map((f) => f.name + " · " + f.type + (f.array ? "[]" : "") + (f.required ? " (required)" : ""))
      .join(", ");
  function summaryOf(pkg) {
    const details = [];
    if(pkg.previousVersion){
      details.push(title("Installed version",pkg.previousVersion),title("Current manifest SHA-256"),mono(pkg.previousHash));
    }
    if(pkg.addedFields?.length) details.push(title("New optional fields",pkg.addedFields.join(", ")),
      note("Regenerate the service to publish these fields. Existing document records keep their values and have no value for the new fields until edited."));
    if(pkg.register)details.push(title("Portal register",pkg.register));
    if(pkg.rules?.length)details.push(title("Workflow rules",pkg.rules.join(", ")));
    if(pkg.minimum&&pkg.maximum){
      details.push(title("Go generator",pkg.minimum+" inclusive to "+pkg.maximum+" exclusive"),
        title("Template checks",String(pkg.tests)),title("Bundle access","Local declarations and text templates. No executable code."));
    }
    if (pkg.publisher) details.push(title("Publisher", pkg.publisher));
    if (pkg.expires) details.push(title("Expires", pkg.expires));
    if (pkg.responseExpiry)
      details.push(title("Managed API deadline", pkg.responseExpiry + " · Includes required extensions."));
    if (pkg.fields?.length) details.push(title("Reusable fields", summarizeFields(pkg.fields)));
    if (pkg.fieldCount && !pkg.fields?.length)
      details.push(
        title(
          "Native Go import",
          pkg.fieldCount + " fields · Import this fragment through the module spec to preserve all settings.",
        ),
      );
    for (const [name, label] of [
      ["consumers","Modules importing this extension"],
      ["operations","Operations"],
      ["grants","Required permissions"],
      ["stages","Workflow statuses"],
      ["fragment", "Spec sections"],
      ["types", "Field types"],
      ["providers", "Provider types"],
      ["commands", "Templates"],
    ])
      if (pkg[name]?.length) details.push(title(label, pkg[name].join(" · ")));
    if (pkg.response?.length)
      details.push(title("Managed API", pkg.response.map((k) => extensionPolicies[k]).join(" · ")));
    if (Object.keys(pkg.requires || {}).length)
      details.push(
        title(
          "Required extensions",
          Object.entries(pkg.requires)
            .map(([name, v]) => name + " " + v)
            .join(", "),
        ),
      );
    return details;
  }
  function extensionDetails(pkg) {
    const content = el(
      "div",
      { class: "body" },
      title(
        pkg.name + " · " + pkg.version,
        pkg.untrusted
          ? "Unverified lock metadata. Check publisher keys and restore a trusted lock if dependencies have expired."
          : pkg.description,
      ),
      ...summaryOf(pkg),
      title("Manifest SHA-256"),
      mono(pkg.sha256),
      button("Copy checksum", "copy", () => capture(pkg.sha256)),
    );
    const dialog = modal("Extension details", content);
    dialog.classList.add("ops-detail");
    if (!pkg.disabled && pkg.commands?.length) {
      const output = el("div", { "aria-live": "polite", "aria-atomic": "true", class: "ops-output" });
      const tools = el("div", { class: "ops-templates" });
      for (const command of pkg.commands) {
        tools.append(
          button("Render " + command, "document", async () => {
            for (const b of tools.children) b.disabled = true;
            output.replaceChildren(note("Rendering the saved project…"));
            try {
              const result = await call({
                action: "extensionRender",
                name: pkg.name,
                sha256: pkg.sha256,
                command,
                revision: workspace.revision,
              });
              if (signal.aborted || !dialog.open) return;
              output.replaceChildren(
                title(command + " · Plain text"),
                ...(result.output
                  ? [
                      el("pre", { tabindex: 0 }, result.output),
                      button("Copy output", "copy", () => capture(result.output)),
                    ]
                  : [note("The template returned no text.")]),
              );
            } catch (e) {
              output.replaceChildren(
                el(
                  "p",
                  { role: "alert" },
                  e.httpStatus ? e.message : "Could not reach the project. Render again when connected.",
                ),
              );
            } finally {
              for (const b of tools.children) b.disabled = false;
            }
          }),
        );
      }
      content.append(
        title("Preview templates", "Uses the saved project and module names. Output stays in this drawer."),
        tools,
        output,
      );
    }
  }
  async function reviewToggle(pkg) {
    const opener=document.activeElement;
    const operation = pkg.disabled ? "enable" : "disable";
    const verb = pkg.disabled ? "Enable" : "Disable";
    try {
      opener.setAttribute("aria-busy","true");
      feedback("Checking extension consumers…");
      const review = await call({action:"reviewToggle", name:pkg.name, sha256:pkg.sha256, operation, revision:workspace.revision});
      if (signal.aborted || !opener.isConnected) return;
      message.replaceChildren();
      popup(verb+" "+pkg.name+"?",[
        title(design.name+" · "+pkg.name+" "+pkg.version, "Publisher · "+pkg.publisher),
        title("Manifest SHA-256"), mono(pkg.sha256),
        note(pkg.disabled ? "Restore the same verified version for new bindings and template commands." :
          "Keep the signed package and version in the lock. New bindings and template commands stay unavailable until you enable it again."),
        ...(pkg.providers?.length?[note("Regenerate and rebuild before restarting. This changes adapter registrations for "+pkg.providers.join(", ")+". Check authored callers before replacing the running version.")]:[]),
        note("Existing records stay unchanged. Reopen the project after changing the lock.")
      ],verb+" extension",()=>send({action:"toggleBundle",operation,name:pkg.name,review:review.id,confirmed:true}));
    } catch(e) {
      if(!signal.aborted)feedback(e.httpStatus ? e.message : "Could not check the extension. No changes applied.");
    } finally {opener.removeAttribute("aria-busy");}
  }
  function bindExtension(pkg) {
    const moduleName = input("", { maxlength:64, autocomplete:"off", spellcheck:false });
    popup("Bind " + pkg.name, [
      title(pkg.name + " · " + pkg.version, design.name),
      label("New module name",moduleName),
      note("The new module imports the verified extension. Keep its signed package installed while the module uses it.")
    ],"Review binding",async () => {
      const target = {name:pkg.name,module:moduleName.value.trim()};
      const review = await call({action:"reviewBinding", revision:workspace.revision, sha256:pkg.sha256, ...target});
      if (signal.aborted) return;
      popup("Create " + target.module + "?", [
        title(design.name + " · " + pkg.name + " " + pkg.version, "New module · " + target.module),
        ...summaryOf(pkg),
        title("Files to create or update",review.paths.length+" files"),
        ...review.paths.map(p=>item(mono(p.file), p.change==="create" ? "Create" : "Update")),
        note("This writes source files. Reopen the project to see the module. Database changes require a separate review.")
      ],"Create module",()=>send({action:"bindBundle", review:review.id, confirmed:true, ...target}));
    }, true, moduleName);
  }
  async function reviewRemoval(pkg) {
    const opener = document.activeElement;
    const params = pkg ? { name: pkg.name, sha256: pkg.sha256 } : { recovery: true };
    try {
      opener.setAttribute("aria-busy", "true");
      feedback("Checking extension references…");
      const review = await call({ action: "reviewRemoval", revision: workspace.revision, ...params });
      if (signal.aborted || !opener.isConnected) return;
      message.replaceChildren();
      const count = review.remove.length;
      popup(
        pkg ? "Remove " + pkg.name + "?" : "Recover the extension lock?",
        [
          title(
            design.name + " · " + count + " extension" + (count === 1 ? "" : "s") + " to remove",
            pkg
              ? "Remove this pin from the project lock."
              : "Restore any missing publisher keys before deciding. Only clear these entries if their trust or dependencies cannot be restored.",
          ),
          ...review.remove.map((p) =>
            title(
              p.name + " · " + p.version,
              pkg
                ? "SHA-256 · " + p.sha256
                : p.dependent
                  ? "Dependency missing or invalid"
                  : "Unverified, incompatible or expired",
            ),
          ),
          ...(pkg ? [] : [title("Keep installed", review.keep.join(", ") || "None")]),
          note(
            "Fields previously copied into modules stay in place. Managed policies update at the next server launch. Keep a trusted copy of the lock for rollback.",
          ),
        ],
        pkg ? "Remove extension" : "Remove " + count + " extension" + (count === 1 ? "" : "s"),
        () =>
          send({
            action: "removeBundle",
            review: review.id,
            confirmed: true,
            ...(pkg ? { name: pkg.name } : { recovery: true }),
          }),
      );
    } catch (e) {
      if (!signal.aborted)
        feedback(e.httpStatus ? e.message : "Could not review the extension lock. No changes applied.");
    } finally {
      opener.removeAttribute("aria-busy");
    }
  }
  function copyExtensionFields(pkg) {
    const candidates = design.modules.filter((m) => m.domain !== "iam");
    if (!candidates.length) return feedback("Create a project module before copying these fields.");
    let name = (candidates.includes(ctx.selected) ? ctx.selected : candidates[0]).name;
    popup(
      "Copy " + pkg.name + " fields",
      [
        label(
          "Module",
          picker(
            "Module",
            Object.fromEntries(candidates.map((m) => [m.name, m.name])),
            name,
            (v) => (name = v),
          ),
        ),
        title(pkg.fields.length + " fields", summarizeFields(pkg.fields)),
        note(
          "Adds independent copies to the draft. Existing fields stay unchanged. Review the generated files before applying.",
        ),
      ],
      "Copy fields",
      async () => {
        const { fields } = await call({
          action: "extensionFields",
          name: pkg.name,
          sha256: pkg.sha256,
          revision: workspace.revision,
        });
        if (signal.aborted) return;
        const target = candidates.find((m) => m.name === name);
        check(
          target && target.fields.length + fields.length <= 64,
          "Use a module with enough room for these fields.",
        );
        const occupied = new Set(target.fields.map((f) => f.name));
        const conflicts = fields.filter((f) => occupied.has(f.name));
        check(
          !conflicts.length,
          "Already present in " + name + " · " + conflicts.map((f) => f.name).join(", "),
        );
        target.fields.push(...fields);
        go("fields", name);
      },
      true,
    );
  }
  function installBundle() {
    const doc = documentPicker("Extension bundle", ".json", 524288);
    popup(
      "Add signed extension",
      [
        note(
          design.runtime === "go"
            ? "Choose one signed JSON bundle up to 512 KiB. The CLI checks its publisher, dependencies and compatibility. A newer compatible bundle can upgrade an installed version."
            : "Choose one signed Node JSON bundle up to 512 KiB. Supported extensions contain reusable fields or managed API response settings.",
        ),
        doc.ui,
      ],
      "Verify bundle",
      async () => {
        const file = doc.read();
        let bundle;
        try {
          bundle = JSON.parse(await file.text());
        } catch {
          throw Error("Choose a valid bundle file.");
        }
        const result = await call({ action: "inspectBundle", revision: workspace.revision, bundle });
        popup(
          (result.previousVersion?"Upgrade ":"Install ") + result.name + "?",
          [
            title(result.name + " · " + result.version, result.description),
            ...summaryOf(result),
            title("Manifest digest"),
            mono(result.sha256),
            note(
              "This updates the extension lock for " +
                design.name +
                ". Reopen the project after installation." +
                (result.responseExpiry
                  ? " The local API rejects requests after expiry until you remove the extension and restart."
                  : ""),
            ),
          ],
          result.previousVersion?"Upgrade extension":"Install extension",
          () => send({ action: "addBundle", review: result.id, confirmed: true }),
        );
      },
    );
  }
  async function reviewPackage(pkg) {
    const opener = document.activeElement;
    try {
      opener.setAttribute("aria-busy", "true");
      feedback("Checking the bundled package…");
      const review = await call({ action: "reviewPackage", revision: workspace.revision, name: pkg.name });
      if (signal.aborted || !opener.isConnected) return;
      message.replaceChildren();
      if (!review.paths.length) {
        modal(
          pkg.name,
          el(
            "div",
            { class: "body" },
            title("All bundled files match.", packageLabels[pkg.name]),
            note(
              "Custom files are preserved. Removing a source package requires checking its imports in the project.",
            ),
          ),
        );
        return;
      }
      const verb = pkg.installed ? "Repair" : "Install";
      popup(
        verb + " " + pkg.name + "?",
        [
          title(
            review.paths.length + " project file" + (review.paths.length === 1 ? "" : "s"),
            review.paths.some((file) => file === "go.mod" || file === "go.sum")
              ? "Install database drivers for the adapters and their tests. Your existing database selection stays the same."
              : "The Go generator adds missing source files and preserves custom changes.",
          ),
          ...review.paths.map(mono),
          note("Review the resulting source before running the application."),
        ],
        verb + " package",
        () => send({ action: "extension", confirmed: true, name: pkg.name, review: review.id }),
      );
    } catch (e) {
      if (!signal.aborted)
        feedback(e.httpStatus ? e.message : "Could not inspect the package. No changes applied.");
    } finally {
      opener.removeAttribute("aria-busy");
    }
  }
  async function downloadExtensionDocs(event) {
    const opener = event.currentTarget;
    const revision = workspace.revision;
    const active = () => !signal.aborted && opener.isConnected && workspace.revision === revision;
    opener.disabled = true;
    opener.setAttribute("aria-busy", "true");
    feedback("Verifying the signed extension catalog…");
    try {
      const result = await call({ action: "extensionDocs", revision });
      if (!active()) return;
      check(result.name === design.name + "-extensions.md", "Refresh the saved service.");
      await saveVerified(result, result, active);
      if (active()) feedback("Download started · " + result.name);
    } catch (error) {
      if (active()) feedback("No documentation was downloaded. " +
        (error.httpStatus ? error.message : "Check the connection and retry."), button("Refresh", null, checkNow));
    } finally {
      opener.disabled = false;
      opener.removeAttribute("aria-busy");
    }
  }
  function pluginsPage() {
    const locked = state.server.status !== "Stopped" && "Stop the server before changing extensions.";
    const addons = [
      ["requestId", "Request IDs", "Return a unique X-Request-ID with every response."],
      ["noStore", "Prevent caching", "Return Cache-Control with no-store on API responses."],
    ];
    const rows = addons.map(([name, text, description]) => {
      const on = state.plugins.includes(name);
      return item(
        text,
        description,
        status(on ? "Enabled" : "Off"),
        disable(
          button(
            (on ? "Disable " : "Enable ") + (name === "requestId" ? "request IDs" : "cache protection"),
            null,
            () =>
              confirm(
                (on ? "Disable " : "Enable ") + text + "?",
                description + " This affects the next managed server launch.",
                on ? "Disable extension" : "Enable extension",
                { action: "plugin", name, enabled: !on },
              ),
          ),
          locked,
        ),
      );
    });
    const cards = [
      panel(
        "Server extensions",
        "cube",
        button("Server", "terminal", () => go("server")),
        list(...rows, locked ? blank(locked) : null),
      ),
    ];
    const blocked = locked || (!ctx.persisted && "Apply pending changes before changing the lock.");
    const invalid = state.signed.some((p) => p.invalid || p.untrusted);
    const invalidNodeLock = design.runtime !== "go" && invalid;
    if (invalid)
      cards.push(
        el(
          "section",
          { role: "alert" },
          item(
            "Extension check failed",
            invalidNodeLock
              ? "The managed API cannot start with this lock. Check publisher keys and expiry before removing invalid entries."
              : "Check the publisher keys and restore the original signed Go lock before using this extension.",
            invalidNodeLock && !state.signed.some((p) => p.invalid)
              ? disable(
                  button("Review recovery", "refresh", () => reviewRemoval()),
                  blocked,
                )
              : null,
          ),
        ),
      );
    const signed = state.signed.map((pkg) => {
      if (pkg.invalid)
        return blank("Cannot read the extension lock. Restore a trusted copy before continuing.");
      const description = pkg.untrusted
        ? "Verification failed. Review publisher keys, dependencies and expiry."
        : pkg.description || mono(pkg.sha256);
      const row = item(
        pkg.name + " · " + pkg.version + (pkg.disabled ? " · Disabled" : ""),
        pkg.consumers?.length ? el("span", {}, description, el("span", {class:"block"}, " · Imported by " + pkg.consumers.join(", "))) : description,
        actions(
          !pkg.disabled && pkg.fields?.length
            ? disable(
                button("Use fields", null, () => copyExtensionFields(pkg)),
                locked,
              )
            : null,
          design.runtime==="go" && !pkg.untrusted
            ? disable(button((pkg.disabled ? "Enable " : "Disable ")+pkg.name,null,()=>reviewToggle(pkg)),
              blocked || (pkg.consumers?.length ? "Imported by " + pkg.consumers.join(", ") : ""))
            : null,
          design.runtime === "go" && !pkg.disabled && !pkg.untrusted && pkg.fragment?.length
            ? disable(button("Bind " + pkg.name, "plus", () => bindExtension(pkg)),blocked)
            : null,
          button("Details", null, () => extensionDetails(pkg)),
          !pkg.untrusted
            ? disable(
                button("Remove " + pkg.name, "trash", () => reviewRemoval(pkg)),
                blocked || (pkg.consumers?.length ? "Imported by " + pkg.consumers.join(", ") : ""),
              )
            : null,
        ),
      );
      row.dataset.returnKey = "extension-" + pkg.name;
      return row;
    });
    cards.push(
      panel(
        "Signed extensions",
        "encrypted",
        el("div", { class: "ops-actions ops-extension-actions" },
          design.runtime === "go" && !workspace.deployment && !workspace.workspaceTarget &&
            state.signed.some(pkg => !pkg.disabled && !pkg.invalid && !pkg.untrusted)
            ? disable(button("Download docs", "download", downloadExtensionDocs),
              blocked || (invalid && "Verify all extensions before exporting the catalog."))
            : null,
          disable(
            button("Verify extensions", "check", () =>
              confirm(
                "Verify signed extensions?",
                "Check installed signatures, manifest digests, compatibility and pinned dependencies.",
                "Verify",
                { action: "extensionTest" },
              ),
            ),
            locked,
          ),
          disable(
            primary("Add extension", "plus", installBundle),
            blocked || (invalid && "Restore a valid lock first."),
          ),
        ),
        signed.length
          ? list(...signed)
          : blank("No signed extensions installed. Publisher keys must be configured by the operator."),
        signed.length,
      ),
    );
    if (state.available.length) {
      const packages = state.available.map((pkg) =>
        item(
          pkg.name,
          packageLabels[pkg.name],
          disable(
            button((pkg.installed ? "Check " : "Install ") + pkg.name, pkg.installed ? "check" : "plus", () =>
              reviewPackage(pkg),
            ),
            blocked,
          ),
        ),
      );
      cards.push(panel("Go packages", "layers", null, list(...packages), packages.length));
    }
    cards.push(
      history(
        state.runs.filter((r) =>
          ["extension", "extensionTest", "addBundle", "removeBundle", "bindBundle", "toggleBundle"].includes(r.kind),
        ),
        "Extension activity",
      ),
    );
    return cards;
  }
  function testsPage() {
    // WebKit leaves focus on the previous control after a pointer click.
    // Set the dialog return target before opening any check confirmation.
    const launch = (task) => (event) => {
      event.currentTarget.focus({ preventScroll: true });
      runTask(task);
    };
    const runs = state.runs.filter(
      (r) => ["tests", "integration", "doctor"].includes(r.kind) ||
        Object.hasOwn(checks, r.kind) || (r.kind === "release" && r.counts),
    );
    const latest = runs.find((r) => !Object.hasOwn(checks, r.kind) && r.kind !== "doctor" && r.finished);
    const noReport = {
      Cancelled: "The last test run was cancelled.",
      "Outcome unknown":
        "The result of the last run is unknown. Check its status before running tests again.",
    };
    const summary = latest
      ? list(
          latest.counts
            ? counters(latest.counts)
            : blank(noReport[latest.status] || "The last test run ended without a report."),
          item(
            latest.kind === "release" ? "Tests from release build" :
              latest.kind === "integration" ? "Last integration test run" : "Last test run",
            when(latest.started) +
              " · " +
              (latest.kind === "release" ? "Build duration " : "") +
              duration(latest),
            button("View details", null, () => showRun(latest)),
          ),
        )
      : blank(
          "No test results yet. Run the saved project’s suites to see passed, failed, skipped and TODO counts.",
        );
    const additional = list(
      ...Object.entries(checks).map(([task, check]) =>
        item(
          check.title,
          check.hint,
          disable(
            button(check.button, null, launch(task)),
            state.current ? "Finish the current task first." : "",
          ),
        ),
      ),
    );
    additional.classList.add("ops-checks");
    return [
      panel(
        design.runtime === "go" ? "Go tests" : "Node.js tests",
        "check",
        actions(
          button("Diagnostics", "sliders", launch("doctor")),
          primary("Run tests", "terminal", launch("tests")),
        ),
        summary,
      ),
      panel("Additional checks", "sliders", null, additional),
      history(runs, "Test runs"),
    ];
  }
  function build() {
    const version = input("", { placeholder: "v1.2.3", required: "" });
    popup(
      "Build signed release",
      [
        label("Version", version),
        note(
          "Use a clean Git checkout. This runs local checks, builds and signs a private artifact, then verifies its digest.",
        ),
        note(
          design.runtime === "go"
            ? "The CLI checks reproducibility and the inventory before signing."
            : "Track package-lock.json and all runtime files. The archive contains package manifests and source code. Review tracked files for credentials before continuing.",
        ),
      ],
      "Build release",
      () => send({ action: "release", versionName: version.value, confirmed: true }),
      true,
    );
  }
  function requestApproval(record) {
    const environment = input(workspaceTarget || "", workspaceTarget
      ? { readonly: "" }
      : { required: "", maxlength: 63, placeholder: "testing" });
    let direction = "deploy";
    const form = popup(
      "Prepare approval request",
      [
        title(
          design.name + " · " + record.version,
          "The host verifies the signed artifact against its source and checks the configured runner.",
        ),
        label(
          "Action",
          picker("Action", { deploy: "Deploy", rollback: "Roll back" }, direction, (value) => {
            direction = value;
          }),
        ),
        label("Environment", environment),
        note(
          (workspaceTarget ? "To change the target, return to Workspace operations. " : "Choose the exact target name. ") +
          "The unsigned request expires in 30 minutes. Nothing is sent and no runner starts.",
        ),
      ],
      "Review request",
      async () => {
        if (!environment.value.trim()) throw Error("Enter the target environment.");
        const result = await call({
          action: "prepareApproval",
          ...targetScope,
          release: record.id,
          direction,
          environment: environment.value,
          revision: workspace.revision,
        });
        if (signal.aborted || !form.open) return;
        checkReviewTarget(result);
        popup(
          "Unsigned request",
          [
            title(
              result.project + " · " + record.version,
              (direction === "rollback" ? "Roll back" : "Deploy") + " → " + result.environment,
            ),
            title("Request ID"),
            mono(result.id),
            title("Commit"),
            mono(result.commit),
            title("Artifact SHA-256"),
            mono(result.artifact),
            title("Runner SHA-256"),
            mono(result.runner),
            title("Expires", when(result.expires)),
            note(
              "Give the unsigned JSON to the release approver for independent verification. Only a signed approval can authorize the next step.",
            ),
          ],
          "Download request",
          () => {
            check(Date.parse(result.expires) > Date.now(), "This request expired. Review a fresh request.");
            const blob = new Blob([JSON.stringify(result)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const anchor = el("a", { download: "unsigned-" + result.id + ".json", href: url });
            anchor.click();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
            form.close();
          },
        );
        return false;
      },
      true,
    );
  }
  function approval(record, direction) {
    const doc = documentPicker("Signed approval", ".json", 131072);
    const verb = direction === "deploy" ? "Deploy" : "Roll back";
    const form = popup(
      "Review " + direction,
      [
        note(record.version + " · " + record.commit),
        ...(workspaceTarget ? [title("Workspace target", workspaceTarget)] : []),
        note(
          "Choose the operator’s signed JSON approval, up to 128 KiB. This check does not start a runner.",
        ),
        doc.ui,
      ],
      "Verify approval",
      async () => {
        const file = doc.read();
        let packet;
        try {
          packet = JSON.parse(await file.text());
        } catch {
          throw Error("Choose a valid approval file.");
        }
        if (signal.aborted || !form.open) return false;
        const plan = await call({
          action: "planRelease",
          ...targetScope,
          direction,
          release: record.id,
          revision: workspace.revision,
          packet,
        });
        if (signal.aborted || !form.open) return false;
        checkReviewTarget(plan);
        const review = [
          title(plan.project + " → " + plan.environment, record.version + " · approval " + plan.approval),
          title("Commit"),
          mono(plan.commit),
          title("Artifact SHA-256"),
          mono(plan.sha256),
          title("Runner SHA-256"),
          mono(plan.runner),
          title("Approval key fingerprint"),
          mono(plan.approvalAuthority),
          note("Approval expires " + when(plan.expires) + "."),
        ];
        if (!state.activation) {
          modal(
            "Approval verified",
            el(
              "div",
              { class: "body" },
              ...review,
              note("The operator has disabled execution on this host."),
            ),
          );
          return;
        }
        const confirm = input("", { autocomplete: "off" });
        popup(
          verb + " " + plan.project + "?",
          [...review, label("Enter " + plan.environment + " to run the approved " + direction, confirm)],
          verb + " release",
          () => {
            check(confirm.value === plan.environment, "Enter the exact environment name.");
            return send({ action: "execute", ...targetScope, review: plan.id, environment: confirm.value, confirmed: true });
          },
          true,
        );
      },
      true,
    );
  }
  function checkOutcome(run) {
    const doc = documentPicker("Signed result", ".json", 8192);
    const { release } = run;
    const target = release.project + " → " + release.environment;
    const subject = release.action + " · " + release.version + " · approval " + release.approval;
    popup(
      "Check release outcome",
      [
        title(target, subject),
        title("Run ID"),
        mono(run.id),
        button("Copy run ID", "copy", () => capture(run.id)),
        note(
          "Choose the independent operator’s signed JSON result, up to 8 KiB. Verification leaves the deployment unchanged.",
        ),
        doc.ui,
      ],
      "Verify result",
      async () => {
        const file = doc.read();
        let packet;
        try {
          packet = JSON.parse(await file.text());
        } catch {
          throw Error("Choose a signed JSON result.");
        }
        const result = await call({
          action: "inspectResult",
          run: run.id,
          revision: workspace.revision,
          packet,
        });
        if (signal.aborted) return;
        popup(
          "Record signed result",
          [
            title(target, subject),
            title("Confirmed " + result.status, result.completedAt),
            note(
              "Update the history for this one attempt. The original receipt stays available. No command will run.",
            ),
            title("Run ID"),
            mono(run.id),
            title("Commit"),
            mono(release.commit),
            title("Result SHA-256"),
            mono(result.digest),
            title("Signer fingerprint"),
            mono(result.authority),
          ],
          "Record as " + result.status,
          () =>
            send({
              action: "resolveResult",
              run: run.id,
              packet,
              confirmed: true,
              digest: result.digest,
              authority: result.authority,
            }),
        );
      },
      true,
    );
  }
  function developerBuilds(stopped) {
    const reason = !stopped ? "Stop the development server first." :
      state.runs.some(run => run.status === "Running") || state.otherHost ? "Finish active operations first." :
      state.storageError ? "Check private storage first." : "";
    const busy = new Set();
    function create(format) {
      const zip = format === "package";
      const name = design.name + (zip ? ".zip" : state.binaryExtension);
      const previous = state.builds.some(b => b.format === format);
      return disable(button(zip ? "Package ZIP" : "Build binary", zip ? "folder" : "terminal", () =>
        popup("Build " + name + "?", [
          note("Use the saved Go project and cached dependencies to build one unsigned " +
            (zip ? "ZIP with a binary and SHA256SUMS." : "binary for this computer.")),
          title("Project", design.name), title("Saved revision", mono(workspace.revision)),
          note("The private copy stays outside your project. This action cannot approve or deploy a release."),
        ], zip ? "Build ZIP" : "Build binary",
        () => send({ action: "buildExport", format, confirmed: true }))),
        reason || (previous && "Remove the saved copy first."));
    }
    function output(b) {
      const selection = { build: b.id, sha256: b.sha256 };
      const older = b.revision !== workspace.revision;
      const size = b.size.toLocaleString() + " bytes";
      const remove = disable(button("Remove", "trash", () =>
        popup("Remove " + b.name + "?", [
          note("Delete one unsigned build from private storage for " + design.name +
            ". Source files, downloaded copies and signed releases will stay in place."),
          title("File", b.name + " · " + size), title("Saved revision", mono(b.revision)),
          title("SHA-256", mono(b.sha256)),
        ], "Remove build", () => send({ action: "removeBuild", ...selection, confirmed: true }))), reason);
      remove.setAttribute("aria-label", "Remove " + b.name);
      const download = disable(button("Download", "download", async () => {
        if (busy.has(b.id)) return;
        busy.add(b.id);
        download.disabled = remove.disabled = true;
        feedback("Checking " + b.name + "…");
        const active = () => !signal.aborted && state.builds.some(item => item.id === b.id);
        try {
          const bytes = await call({ action: "downloadBuild", ...selection, revision: workspace.revision });
          if (!active()) return;
          check(bytes instanceof ArrayBuffer, "Unexpected file type.");
          await saveVerified(b, bytes, active);
          if (active()) feedback("Download started · " + b.name);
        } catch (error) {
          if (active()) feedback("No file was downloaded. " +
            (error.httpStatus || error.constructor === Error ? error.message : "Check the connection and retry."),
            button("Refresh", null, checkNow));
        } finally {
          busy.delete(b.id);
          download.disabled = remove.disabled = false;
        }
      }), reason || (older && "Build the current saved revision first."));
      download.setAttribute("aria-label", "Download " + b.name);
      const row = item(b.name, size + " · " + when(b.created) +
        (older ? " · Older revision. Remove this copy to rebuild." : ""), actions(download, remove));
      row.dataset.returnKey = b.id;
      return row;
    }
    const body = list(
      item("Unsigned · local use", (reason || "Use the saved revision and this computer’s Go toolchain.") +
        " Keep one binary and one ZIP, up to 96 MiB each. Remove a copy to rebuild it."),
      ...state.builds.map(output),
    );
    return panel("Developer builds", "folder", actions(create("binary"), create("package")), body);
  }
  function releaseScope(check) {
    return list(
      item("Target · " + check.environment, check.target),
      item("Signed commit", mono(check.commit)),
      item("Artifact SHA-256", mono(check.artifact)),
      check.runnerReceipt ? item("Runner receipt", mono(check.runnerReceipt)) : null,
      check.resultDigest ? item("Verified result SHA-256", mono(check.resultDigest)) : null,
    );
  }
  function reviewReleaseCheck(record) {
    const choices = {
      preflight: "Database preflight", smoke: "Smoke test",
      "post-deploy": "After deployment", "post-rollback": "After rollback",
    };
    const output = el("div", { role: "status", tabindex: -1 });
    const choose = picker("Check", choices, "preflight", review);
    const run = primary("Run check", "check", launch);
    const cancel = button("Cancel", null, () => dialog.close());
    const dialog = modal("Check " + record.version, el("div", { class: "body" },
      title(design.name, "Checks do not deploy or roll back."),
      label("Check", choose), output,
    ), el("footer", {}, cancel, run));
    dialog.classList.add("ops-form");
    const close = dialog.querySelector("header button");
    dialog.oncancel = event => { if (cancel.disabled) event.preventDefault(); };
    const leave = () => dialog.close();
    signal.addEventListener("abort", leave, { once: true });
    dialog.addEventListener("close", () => signal.removeEventListener("abort", leave), { once: true });
    let requestNumber = 0, approved, selected;
    function blocked(error) {
      approved = null;
      run.disabled = true;
      output.replaceChildren(note(error.httpStatus || error.constructor === Error
        ? error.message : "Could not review this release. Check the local connection."),
        button("Review again", null, () => review(selected)));
    }
    async function review(check) {
      selected = check;
      const id = ++requestNumber;
      approved = null;
      run.disabled = true;
      output.replaceChildren(note("Checking the release and target…"));
      try {
        const details = await call({ action: "reviewReleaseCheck", release: record.id,
          revision: workspace.revision, check });
        if (id !== requestNumber || !dialog.open || signal.aborted) return;
        if (details.commit !== record.commit || details.artifact !== record.sha256 ||
            details.project !== design.name || details.kind !== check)
          throw Error("Release changed. Reopen the saved project.");
        approved = details;
        output.replaceChildren(note(check === "preflight"
          ? "Read the active database to verify migration history and stored records."
          : "Read health and readiness from this local service and compare its running revision."),
          releaseScope(details), note("Review expires " + when(details.expires) + "."));
        run.disabled = false;
      } catch (error) {
        if (id === requestNumber && dialog.open && !signal.aborted) blocked(error);
      }
    }
    async function launch() {
      if (!approved || run.disabled) return;
      run.disabled = cancel.disabled = close.disabled = choose.disabled = true;
      output.replaceChildren(note("Starting the reviewed check…"));
      try {
        await send({ action: "checkRelease", confirmed: true, review: approved.id });
        dialog.close();
        if (!signal.aborted) restoreControl("release-" + record.id, "Release checks");
      } catch (error) {
        if (!dialog.open || signal.aborted) return;
        cancel.disabled = close.disabled = choose.disabled = false;
        blocked(error);
        output.focus();
      }
    }
    choose.focus();
    review("preflight");
  }
  function releasesPage() {
    if (invalidTarget)
      return [panel("Check the release target", "layers", null,
        el("p", { role: "alert" }, "Reopen Releases from Workspace operations and choose one target environment."))];
    const unresolved = state.runs.filter(
      (run) => run.kind === "execute" && run.release && run.status === "Outcome unknown" && !run.result,
    );
    const reconciliation = unresolved.length
      ? [
          panel(
            "Unresolved releases",
            "timeOnly",
            null,
            list(
              ...unresolved.map((run) =>
                item(
                  run.release.action + " · " + run.release.version + " → " + run.release.environment,
                  "Approval " +
                    run.release.approval +
                    (state.resultKey
                      ? " · " + when(run.started)
                      : " · Configure a separate KIMEPOP_RELEASE_RESULT_KEY to verify outcomes."),
                  state.resultKey
                    ? button("Check outcome", "check", () => checkOutcome(run))
                    : button("View receipt", "book", () => showRun(run)),
                ),
              ),
            ),
            unresolved.length,
          ),
        ]
      : [];
    const stopped = state.server.status === "Stopped";
    const locked = !stopped
      ? "Stop the server first."
      : !state.signing
        ? "Configure operator signing keys on the GUI host."
        : "";
    const policy = panel(
      "Release checks",
      "layers",
      disable(primary("Build release", "plus", build), locked),
      list(
        workspaceTarget ? item("Workspace target", workspaceTarget) : null,
        stats(
          stat("Signing", status(state.signing ? "Configured" : "Required")),
          stat("Runner", status(state.runner ? "Configured" : "Required")),
          stat("Execution", status(state.activation ? "Enabled" : "Locked")),
        ),
        item(
          "Approval policy",
          "Every deployment and rollback requires a separate signed approval. Deployments must match your clean checkout. Rollback verifies the earlier commit in a private local checkout without changing your work.",
        ),
        item(
          "Approval authority",
          state.approvalPolicy === "separate"
            ? "Separate approval key required. Artifact signatures alone cannot authorize a rollout."
            : state.approvalPolicy === "shared"
              ? "The artifact key also verifies approvals. Set KIMEPOP_RELEASE_APPROVAL_KEY at launch to require a different signer."
              : "Approval verification is unavailable. Check the operator’s release and approval keys.",
        ),
        !state.signing || !state.runner
          ? item(
              "Host configuration",
              "Set KIMEPOP_RELEASE_SIGNING_SEED and KIMEPOP_RELEASE_KEY privately at launch. Set KIMEPOP_RELEASE_RUNNER to the trusted executable before reviewing approvals.",
            )
          : null,
        !stopped ? blank(locked) : null,
      ),
    );
    const artifacts = state.releases.map((r) =>
      el(
        "div",
        { class: "ops-artifact", "data-return-key": "release-" + r.id },
        item(
          r.version,
          "Verified " + when(r.verified),
          actions(
            disable(
              button("Verify", "check", () => perform({ action: "verifyRelease", release: r.id })),
              !stopped && locked,
            ),
            state.builds && !workspace.deployment && !workspaceTarget && design.runtime === "go"
              ? disable(button("Release checks", "layers", () => reviewReleaseCheck(r)), !stopped && locked)
              : null,
            disable(
              button("Prepare request", "document", () => requestApproval(r)),
              !stopped ? locked : !state.runner && "Configure the release runner.",
            ),
            ...["deploy", "rollback"].map((direction) =>
              disable(
                button(direction === "deploy" ? "Review deployment" : "Review rollback", null, () =>
                  approval(r, direction),
                ),
                !stopped
                  ? locked
                  : state.approvalPolicy === "unavailable"
                    ? "Check the operator’s release and approval keys."
                    : !state.runner && "Configure the release runner.",
              ),
            ),
          ),
        ),
        item(
          "Commit",
          mono(r.commit),
          button("Copy commit", "copy", () => capture(r.commit)),
        ),
        item(
          "Artifact",
          mono(r.sha256),
          button("Copy digest", "copy", () => capture(r.sha256)),
        ),
        item(
          "Project store",
          mono("releases/" + r.id + "/" + (design.runtime === "go" ? "api" : "service.zip")),
        ),
        r.lastRun
          ? item(
              "Last runner success",
              r.lastRun.action +
                " · " +
                r.lastRun.environment +
                " · " +
                r.lastRun.approval +
                " · " +
                when(r.lastRun.at),
            )
          : null,
      ),
    );
    return [
      ...reconciliation,
      ...(state.builds && !workspace.deployment && !workspaceTarget && design.runtime === "go"
        ? [developerBuilds(stopped)] : []),
      policy,
      panel(
        "Signed artifacts",
        "folder",
        null,
        artifacts.length
          ? list(...artifacts)
          : blank("No signed artifacts yet. A successful build saves a private copy outside the project."),
        artifacts.length,
      ),
      history(
        state.runs.filter((r) => ["release", "verifyRelease", "buildExport", "checkRelease", "execute"].includes(r.kind)),
        "Release activity",
      ),
    ];
  }
  function render() {
    if (signal.aborted) return;
    clearTimeout(timer);
    const focus = pane.contains(document.activeElement) ? document.activeElement : null;
    const focused = focus?.getAttribute("aria-label");
    const prior = focus?.closest("[data-return-key]")?.dataset.returnKey;
    const current = state.runs.find((r) => r.id === state.current);
    const screen = state.otherHost
      ? [
          panel(
            "Operations in use",
            "terminal",
            null,
            blank(
              "Another console is managing " +
                design.name +
                ". You can inspect run history here. Finish the task or stop the server there, then refresh.",
            ),
          ),
          history(state.runs),
        ]
      : {
          server: serverPage,
          jobs: jobsPage,
          events: eventsPage,
          files: filesPage,
          tests: testsPage,
          plugins: pluginsPage,
          releases: releasesPage,
        }[view]();
    const latest = state.runs[0];
    if (current) {
      const canCancel = ["tests", "doctor", "health", "schema"].includes(current.kind) ||
        Object.hasOwn(checks, current.kind);
      screen.unshift(
        el(
          "section",
          { class: "ops-progress", role: "status" },
          item(
            current.title + " · Running",
            "Started " + when(current.started) + " · You can leave this page.",
            canCancel
              ? button("Cancel task", null, () =>
                  confirm(
                    "Cancel " + current.title.toLowerCase() + "?",
                    "Stop one run for " +
                      design.name +
                      ", started " +
                      when(current.started) +
                      ". Changes already made by project code will remain.",
                    "Cancel task",
                    { action: "cancel", run: current.id },
                  ),
                )
              : null,
          ),
        ),
      );
    } else if (latest?.message && !latest.result && ["Failed", "Outcome unknown"].includes(latest.status)) {
      screen.unshift(
        el(
          "section",
          { role: "alert" },
          item(
            latest.title + " · " + latest.status,
            latest.message,
            latest.status === "Outcome unknown"
              ? button("Check status", null, () => lookupRun(latest.id))
              : button("Details", null, () => showRun(latest)),
          ),
        ),
      );
    }
    if (
      latest?.status === "Passed" &&
      ["addBundle", "removeBundle", "bindBundle", "toggleBundle", "extension"].includes(latest.kind) &&
      latest.revision === workspace.revision
    )
      screen.unshift(
        el(
          "section",
          {},
          item(
            "Source updated",
            latest.message,
            button("Reopen project", null, () => location.reload()),
          ),
        ),
      );
    if (state.storageError)
      screen.unshift(
        el(
          "section",
          { role: "alert" },
          item(
            "Private storage unavailable",
            "The latest result may be incomplete. Check disk space and storage access before continuing.",
            button("Check status", null, checkNow),
          ),
        ),
      );
    if (!ctx.persisted)
      screen.unshift(
        el(
          "section",
          {},
          item(
            "Unapplied changes",
            "These tools use the saved project. Review source changes before testing your edits.",
            button("Review changes", null, () => ctx.review()),
          ),
        ),
      );
    pane.replaceChildren(...screen);
    if (current) {
      for (const b of pane.querySelectorAll(
        "header .primary,header button[aria-label='Run task'],header button[aria-label='Diagnostics']",
      ))
        b.disabled = true;
    }
    if (focus?.matches("[data-run-filter]")) {
      const search = pane.querySelector("[data-run-filter]");
      search?.focus({ preventScroll: true });
      search?.setSelectionRange(focus.selectionStart, focus.selectionEnd);
    } else if (focused) restoreControl(prior, focused);
    if (
      !attempt &&
      (current ||
        state.otherHost ||
        ["server", "jobs", "events"].includes(view) ||
        (view === "files" && state.files.some((f) => f.transferring)))
    )
      timer = setTimeout(
        () => load(false, true),
        current || (view === "server" && state.reload?.state === "watching") ||
          ["Starting", "Stopping"].includes(state.worker.status) ||
          state.schedules.some(
            (s) => s.worker && s.enabled && s.next <= Date.now() && state.worker.status === "Running",
          )
          ? 1200
          : 8000,
      );
  }
  async function load(lookup = false, poll = false) {
    clearTimeout(timer);
    if (sending || signal.aborted) return;
    const callId = ++sequence;
    try {
      if (attempt || lookup) {
        const receipt = await call({ action: "lookup", id: attempt });
        if (callId !== sequence || signal.aborted) return;
        if (receipt.state === "cancelled") {
          remember(null);
          feedback("The unsent request was cancelled. Late delivery is blocked.");
        } else if (receipt.state === "rejected") {
          remember(null);
          feedback(
            receipt.operation === "installPackages"
              ? "Installation rejected before it started. Check the saved project and review dependencies again."
              : "Request rejected before it started. Check the saved project and review your changes.",
          );
        } else if (receipt.state === "unreceived") {
          const id = attempt;
          feedback(
            "No submission received yet. Check again or block this request.",
            actions(
              button("Check status", null, () => load(true)),
              button("Cancel unsent request", null, () => cancelUnsent(id, receipt.operation)),
            ),
          );
          return;
        } else if (receipt.state === "pending") {
          feedback(
            "The host is processing this request. Wait for the saved result.",
            button("Check status", null, () => load(true)),
          );
          return;
        } else if (receipt.received) {
          remember(null);
          feedback(
            receipt.recovery
              ? "The host saved the notification check. Reopen Recover events to review private results."
              : "The host received the previous operation. Check the saved result.",
          );
        } else {
          unknown();
          return;
        }
      }
      const next = view === "events"
        ? await eventStatus(request, false, signal, () => callId === sequence)
        : await call({ action: "status", catalog: view === "plugins", packages: view === "server",
            ...(view === "jobs" && workspace.design?.modules.some(m => m.behavior?.schedule) && { deadlines: true }) });
      if (callId !== sequence || signal.aborted) return;
      if (poll && document.querySelector("dialog[open]")) {
        timer = setTimeout(() => load(false, true), 1800);
        return;
      }
      if (!poll || JSON.stringify(state) !== JSON.stringify(next)) {
        const prior = state?.current;
        state = next;
        const finished = prior && state.runs.find((r) => r.id === prior && r.finished);
        if (!poll && !lookup && !attempt) message.replaceChildren();
        if (finished) {
          const result = finished.title + " · " + finished.status;
          // The fixed notice can cover the server's readiness action. Keep
          // results in flow without displacing an outstanding recovery step.
          if (view !== "server") notify(result);
          else if (!attempt && !message.hasChildNodes()) feedback(result);
        }
        render();
      } else
        timer = setTimeout(
          () => load(false, true),
          state.current || (view === "server" && state.reload?.state === "watching") ||
            ["Starting", "Stopping"].includes(state.worker.status) ||
            state.schedules.some(
              (s) => s.worker && s.enabled && s.next <= Date.now() && state.worker.status === "Running",
            )
            ? 1200
            : 8000,
        );
    } catch (e) {
      if (signal.aborted || callId !== sequence) return;
      if (attempt) unknown();
      else feedback(e.message || "Service unavailable.", button("Check status", null, checkNow));
    }
  }
  if (view === "events")
    desktopChanges.addEventListener(
      "change",
      () => {
        if (!state || sending) return;
        const previous = pane.querySelector("[data-desktop]")?.closest("section");
        if (!previous) return;
        const focused = previous.contains(document.activeElement);
        const card = desktopCard(eventChannels());
        previous.replaceWith(card);
        if (focused) {
          const target = card.querySelector("button:enabled") || card.querySelector("h2");
          if (target.tagName === "H2") target.tabIndex = -1;
          target.focus({ preventScroll: true });
        }
      },
      { signal },
    );
  signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  try {
    attempt = sessionStorage.getItem(storage);
  } catch {}
  feedback("Loading project operations…");
  await load(!!attempt);
  if (view === "files" && !attempt) await checkAttachment();
}
