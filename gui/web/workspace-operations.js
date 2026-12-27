import { el, button, checkbox, icon, input, label, modal, panel, picker, sourceDestination, workflowState } from "./ui.js";

const environments = {
  development: "Development",
  testing: "Testing",
  staging: "Staging",
  production: "Production",
};
const commands = {
  validate: ["Validate", "Run project diagnostics without changing source."],
  generate: [
    "Generate source",
    "Generate from saved specs in isolated copies, then inspect every changed file before applying.",
  ],
  build: [
    "Build",
    "Build Go locally and compile Node.js sources. This leaves no build artifacts in the workspace.",
  ],
  tests: ["Run tests", "Run local Go or Jest suites and generated service link tests for each selected service."],
  integration: [
    "Run integration tests",
    "Check local contracts, routes, events and references. Generated service link tests use local files.",
  ],
  start: ["Start", "Start dependencies first. Each service listens on an available loopback port."],
  stop: ["Stop", "Stop local consumers before their dependencies. Active requests may be interrupted."],
  restart: ["Restart", "Stop in reverse dependency order, then restart on available local ports."],
  health: ["Check health", "Verify readiness on running local services."],
  export: [
    "Export project",
    "Include the service source and project manifest. Local environment files, databases and installed packages are excluded.",
  ],
};
const reviews = {
  validate: "validation",
  build: "build",
  tests: "test run",
  integration: "integration tests",
  start: "startup",
  stop: "shutdown",
  restart: "restart",
  health: "health check",
  export: "export",
};
const reviewTitle = (task) => (task === "generate" ? "Preview source changes" : "Review " + reviews[task]);
const disclosure = (name, ...contents) =>
  el("details", {}, el("summary", {}, name, icon("forward")), ...contents);
const tools = [
  ["server", "Server, logs & dependencies"],
  ["jobs", "Job queue"],
  ["events", "Events"],
  ["tests", "Test results"],
  ["migrations", "Migrations"],
  ["environment", "Environment"],
  ["connections", "Connections"],
  ["plugins", "Extensions"],
  ["releases", "Releases"],
];
const word = (count, noun = "service") => count + " " + noun + (count === 1 ? "" : "s");
const title = (task) => commands[task]?.[0] || "Workspace operation";
const status = (value) => el("span", { class: "ws-badge", "data-state": value }, value);
const line = (...items) => el("div", { class: "ws-line" }, ...items);
const note = (text) => el("p", { class: "ws-note" }, text);
const group = (...items) => el("div", { class: "ws-buttons" }, ...items);
function observedTime(at) {
  const date = new Date(at);
  return el("time", { datetime: date.toISOString() }, date.toLocaleString());
}
function observation(check) {
  const result = check.state === "legacy" ? "Legacy health only" : "Readiness " + check.state;
  return el("p", { class: "ws-note" }, el("span", {}, result), " · ", observedTime(check.at));
}
function latestCheck(service) {
  if (service.status !== "Running") return null;
  if (service.changed) return note("Source changed. Restart to check this revision.");
  return service.readiness ? observation(service.readiness) : note("Readiness not checked.");
}
function commandOptions(environment) {
  return Object.fromEntries(
    Object.entries(commands)
      .filter(
        ([id]) =>
          environment === "development" ||
          ["validate", "build", "tests", "integration", "export"].includes(id),
      )
      .map(([id, [label]]) => [id, label]),
  );
}

export function workspaceOperations({
  main,
  editor,
  view,
  request,
  session,
  current,
  openService,
  openSetup,
  sourceApply,
  sourceCopy,
  architecture,
  managed,
}) {
  const host = el("div", { class: "ws-ops" });
  const alert = el("div", { class: "ws-alert", role: "alert", tabindex: -1 });
  const message = el("p", { class: "ws-message", role: "status" });
  const currentRun = el("div", { class: "ws-current" });
  const hiddenStatus = el("div", { class: "ws-hidden-status" });
  function reveal() {
    currentRun.hidden = false;
    hiddenStatus.replaceChildren();
  }
  const controls = el("div", { class: "ws-controls" });
  const roster = el("div", { class: "ws-roster" });
  const historyList = el("div", { class: "ws-history" });
  const commandRow = el("div", { class: "ws-tools" });
  const actionBar = el("div", { class: "ws-buttons" });
  const profileNotice = el("p", { class: "ws-note", role: "status", hidden: true });
  const feedbackKey = "kimepop.workspace-operation." + session;
  const serviceNames = view.services.map((s) => s.name);
  const setupByName = new Map(
    (view.architecture?.services || []).filter((s) => s.setup && !s.archived).map((s) => [s.name, s.setup]),
  );
  const original = history.state?.operationView;
  const restore = original?.revision === view.revision ? original : {};
  let environment = Object.hasOwn(environments, restore.environment) ? restore.environment : "development";
  let task = Object.hasOwn(commandOptions(environment), restore.task) ? restore.task : "validate";
  let settings,
    attempt,
    running,
    memberDialog,
    busy = false,
    serial = 0,
    timer,
    stale = false;
  let sort = restore.sort === "runtime" || restore.sort === "server" ? restore.sort : "name";
  let direction = restore.direction === -1 ? -1 : 1;
  const search = input(restore.query || "", {
    type: "search",
    "aria-label": "Find a service",
    placeholder: "Search services or modules",
  });
  let selection = new Set((restore.selection || []).filter((item) => serviceNames.includes(item)));
  const trusted = () => ["development", "testing"].includes(environment);
  const visible = () => current() && host.isConnected;
  const run = (verb, fields = {}) => request("/service", { action: "operations", verb, ...fields });
  const focus = (node) => {
    node?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: "nearest" });
  };
  const saved = () => settings?.profiles?.[environment];
  const saveView = (operationFocus) => {
    if (!visible()) return;
    const operationView = {
      revision: view.revision,
      selectionScope: settings?.selectionScope,
      environment,
      task,
      sort,
      direction,
      selection: [...selection],
      query: search.value,
      top: editor.scrollTop,
      operationFocus,
    };
    history.replaceState({ ...history.state, operationView }, "");
  };
  const problem = (text) => {
    if (!visible()) return;
    alert.textContent = text;
    focus(alert);
  };
  const clear = () => {
    alert.replaceChildren();
    message.textContent = "";
  };
  const selected = () => serviceNames.filter((name) => selection.has(name));
  const stateOf = (name) => stale ? { status: "Reload required" } :
    settings?.managed.find((s) => s.name === name) || { status: "Stopped" };
  const sameWorkspace = (result) => !stale && result.revision === view.revision &&
    (!result.selectionScope || result.selectionScope === settings?.selectionScope);
  const currentMember = (result) => sameWorkspace(result) && trusted();
  const searchResults = () =>
    view.services.filter((service) =>
      [service.name, ...service.owns].join(" ").toLowerCase().includes(search.value.trim().toLowerCase()),
    );
  const show = (label) => el("span", { class: "ws-title" }, label);
  function modalBox(name, body, wide = false) {
    const dialog = modal(name, el("div", { class: "body ws-dialog-body" }, body));
    dialog.classList.add("ws-dialog", "domain-form");
    if (wide) dialog.classList.add("domain-drawer");
    return dialog;
  }
  function confirm(title, body, verb, send, wide = false) {
    const prompt = modalBox(title, body, wide);
    const back = button("Cancel", null, () => prompt.close());
    const act = button(
      verb,
      "check",
      () => {
        if (!visible()) return prompt.close();
        act.disabled = true;
        prompt.close();
        send();
      },
      "primary",
    );
    prompt.append(el("footer", {}, back, act));
    back.focus();
    return { prompt, act };
  }
  function remember(next) {
    const body = JSON.stringify(next);
    try {
      sessionStorage.setItem(feedbackKey, body);
      if (sessionStorage.getItem(feedbackKey) !== body) throw Error();
    } catch {
      problem("Allow this tab to save a receipt before sending. No command was started.");
      return false;
    }
    attempt = next;
    return true;
  }
  function forget() {
    try {
      sessionStorage.removeItem(feedbackKey);
    } catch {}
    attempt = null;
  }
  function uncertain() {
    if (!visible()) return;
    reveal();
    busy = false;
    currentRun.replaceChildren(
      workflowState(
        "unknown",
        "Outcome unknown",
        "The host did not confirm this request. Check the original receipt before continuing.",
        [button("Check status", "search", () => reconcile(), "primary")],
      ),
    );
    updateControls();
    focus(currentRun.querySelector("button"));
  }
  async function sync() {
    const latest = await run("read");
    if (!visible()) return;
    if (latest.revision !== view.revision || (settings && latest.selectionScope !== settings.selectionScope)) {
      stale = true;
      memberDialog?.close();
      for (const item of currentRun.querySelectorAll("[data-member-action]")) item.remove();
      problem("The workspace changed. Reload before choosing services or sending another operation.");
    }
    settings = latest;
    if (!stale) managed(latest.managed);
  }
  async function reconcile() {
    if (!attempt || busy) return;
    busy = true;
    clear();
    currentRun.replaceChildren(
      workflowState("loading", "Checking status", "Looking up the original receipt without resending."),
    );
    try {
      if (attempt.kind === "profile") {
        await sync();
        if (!visible()) return;
        if (settings.profiles[attempt.environment]?.id !== attempt.id) return uncertain();
        message.textContent = "Saved for " + environments[attempt.environment];
        currentRun.replaceChildren();
        forget();
        busy = false;
        refreshPage();
        return;
      }
      const result = await run("status", { id: attempt.id });
      if (visible()) await report(result);
    } catch {
      uncertain();
    }
  }
  async function change(fields, next) {
    if (!remember(next)) return;
    busy = true;
    clear();
    currentRun.replaceChildren(workflowState("loading", "Sending", "Waiting for the workspace receipt."));
    updateControls();
    try {
      const result = await run(next.kind, fields);
      if (!visible()) return;
      if (next.kind === "profile") {
        settings.profiles[next.environment] = result;
        message.textContent = "Saved for " + environments[next.environment];
        currentRun.replaceChildren();
        forget();
        busy = false;
        refreshPage();
      } else await report(result);
    } catch (error) {
      if (!visible()) return;
      if ([400, 403, 409, 422].includes(error.httpStatus)) {
        busy = false;
        forget();
        currentRun.replaceChildren();
        problem(error.message);
        updateControls();
      } else uncertain();
    }
  }
  function saveProfile() {
    const names = selected();
    if (!names.length) return;
    confirm(
      "Save selection",
      el(
        "div",
        {},
        note(
          "Use " +
            word(names.length) +
            " by default in " +
            environments[environment] +
            ". Credentials and source stay unchanged.",
        ),
        line(names.join(", ")),
        saved().review?.length ? note("This replaces the previous selection, including services awaiting review · " +
          saved().review.join(", ")) : null,
      ),
      "Save " + word(names.length),
      () => {
        const id = crypto.randomUUID();
        change(
          {
            id,
            environment,
            selection: names,
            revision: view.revision,
            version: saved().version,
            confirmed: true,
          },
          { kind: "profile", environment, id },
        );
      },
    );
  }
  function viewChanges(plan, names) {
    const owners = new Set(names);
    const matchesOwners = (items) =>
      Array.isArray(items) && items.length === names.length && items.every((name, i) => name === names[i]);
    const expectedFile = (file) => {
      const [prefix, owner, ...parts] = typeof file?.path === "string" ? file.path.split("/") : [];
      return (
        prefix === "services" &&
        owners.has(owner) &&
        parts.length &&
        parts.every((part) => part && part !== "." && part !== "..")
      );
    };
    if (
      !sameWorkspace(plan) ||
      !plan.selectionScope ||
      !plan.id ||
      !matchesOwners(plan.regenerate) ||
      !matchesOwners(selected()) ||
      !Array.isArray(plan.files) ||
      !plan.files.every(expectedFile)
    )
      return problem("Review does not match the selected services. Reload and preview again.");
    const count = plan.files.length;
    if (!count) {
      currentRun.replaceChildren(
        workflowState(
          "success",
          "Source is current",
          word(plan.regenerate.length) + " checked. No files changed.",
        ),
      );
      return;
    }
    const query = input("", {
      type: "search",
      "aria-label": "Find a changed file",
      maxlength: 512,
      placeholder: "Search files",
    });
    const items = el("div", {});
    const notice = el("p", { role: "status", class: "ws-note" });
    const summary = el(
      "div",
      { class: "ws-source-review" },
      line(
        el("strong", {}, word(count, "file") + " in " + word(plan.regenerate.length)),
        note(plan.regenerate.join(", ")),
      ),
      label("Find a changed file", query),
      notice,
      items,
    );
    const prompt = modalBox("Review generated source", summary, true);
    prompt.classList.add("ws-source-dialog");
    const cancel = button("Cancel", null, () => prompt.close());
    const apply = button("Apply " + word(count, "file"), "check", () => submit(false), "primary");
    prompt.append(el("footer", {}, cancel, apply));
    // A host or workspace shell without a copy destination must never fall
    // back to an in-place write when the user chooses a separate folder.
    let choice;
    const copyScope = names.length === serviceNames.length
      ? "Regenerate all " + word(names.length) + " in the copy."
      : "Copy all " + word(serviceNames.length) + ". Only " +
        (names.length === 1 ? names[0] : "the " + names.length + " selected services") + " will be regenerated.";
    if (plan.copyAvailable === true && typeof sourceCopy === "function") {
      const destination = sourceDestination(plan, apply, () => submit(true), true);
      choice = destination.querySelector("input");
      destination.addEventListener("change", check);
      notice.before(el("div", { class: "source-review" }, destination));
      if (names.length < serviceNames.length) {
        const others = serviceNames.filter((name) => !owners.has(name));
        const list = el("ul", { class: "ws-steps" });
        for (const name of others) list.append(el("li", {}, name));
        const unchanged = disclosure(word(others.length, "unchanged service"), list);
        unchanged.hidden = true;
        choice.addEventListener("change", () => { unchanged.hidden = !choice.checked; });
        notice.after(unchanged);
      }
    }
    const files = plan.files.map((file, index) => ({ file, index }));
    const failures = new Map();
    let matches = files,
      loading = 0,
      blocked = false;
    function submit(copy) {
      if (!prompt.open || !visible() || copy !== !!choice?.checked || !check()) return;
      prompt.close();
      if (copy) sourceCopy(plan.id);
      else sourceApply(plan.id);
    }
    function check() {
      if (!sameWorkspace(plan) || !matchesOwners(selected())) blocked = true;
      const disabled = blocked || !!loading || !!failures.size || matches.length !== count;
      // The shared destination control swaps the only primary button. Recheck
      // it on both a destination change and each comparison or filter update.
      prompt.querySelector("footer button.primary").disabled = disabled;
      notice.textContent = blocked
        ? "Source changed or could not be verified. Close and review again."
        : loading
          ? "Reading the checked comparison…"
          : failures.size
            ? "Open " + files[failures.keys().next().value].file.path + " to retry the comparison."
            : matches.length !== count
              ? matches.length + " of " + word(count, "file") + ". Clear the filter to continue."
              : choice?.checked
                ? copyScope + " Root files outside the manifests, including README.md, stay here."
                : "Applying saves a local backup and updates all " + word(count, "file") + ".";
      return !disabled;
    }
    function pager(page, pages, what, change) {
      const back = button("Previous", null, () => change(page - 1));
      const next = button("Next", null, () => change(page + 1));
      back.setAttribute("aria-label", "Previous " + what + " page");
      next.setAttribute("aria-label", "Next " + what + " page");
      back.disabled = !page;
      next.disabled = page + 1 >= pages;
      return {
        controls: el(
          "div",
          { class: "ws-pages" },
          note("Page " + (page + 1) + " of " + pages),
          group(back, next),
        ),
        back,
        next,
      };
    }
    function range(label, info) {
      let text = "—";
      if (info) {
        text = info.bytes.toLocaleString() + " bytes";
        if (info.lines !== undefined) text += " · " + word(info.lines, "line");
        if (info.from)
          text +=
            " · " + (info.from === info.to ? "Line " + info.from : "Lines " + info.from + "–" + info.to);
      }
      return line(el("strong", {}, label), note(text));
    }
    function comparison({ file, index }) {
      const info = file.preview;
      const content = el("div", { class: "ws-source-detail" });
      const heading = el(
        "span",
        { class: "ws-file-heading" },
        el(
          "span",
          { class: "ws-file-name" },
          el("strong", { "aria-hidden": true }, file.path.split("/").at(-1)),
          status(file.action),
        ),
        el("small", {}, file.path),
      );
      const row =
        info?.kind === "restricted"
          ? el("div", { class: "ws-file-restricted" }, heading, content)
          : disclosure(heading, content);
      if (!info) {
        content.append(note("Comparison unavailable. Review this file in its service."));
        return row;
      }
      content.append(range("Saved", info.saved), range("Proposed", info.proposed));
      if (info.metadataOnly) content.append(note("File metadata changed. Content is identical."));
      else if (info.saved?.from || info.proposed?.from)
        content.append(note("Ranges span the first to last change and may include unchanged lines."));
      if (file.outline)
        content.append(
          note("Guide outline · Verified against the installed edition."),
          el("pre", { tabindex: 0, "aria-label": "Guide outline · " + file.path }, file.outline),
        );
      if (info.kind !== "fields") {
        if (info.kind === "restricted")
          content.append(
            note("Source text withheld. This file is protected or its contents could not be verified."),
          );
        else if (info.kind === "summary" && !info.metadataOnly)
          content.append(
            note("No verified field comparison is available. Review the complete file locally."),
          );
        return row;
      }
      const text = el("pre", { tabindex: 0, "aria-label": "Field changes · " + file.path });
      const progress = el("div", { "aria-live": "polite" });
      const nav = el("div", {});
      content.append(
        note(word(info.count, "public field line") + ". Only verified declarations are shown."),
        text,
        progress,
        nav,
      );
      let page = -1,
        waiting = false;
      function draw(index, diff, move) {
        const prior = page;
        page = index;
        text.hidden = false;
        text.textContent = diff;
        progress.replaceChildren();
        nav.replaceChildren();
        if (info.pages > 1) {
          const { controls, back, next } = pager(page, info.pages, "comparison", load);
          nav.append(controls);
          if (move) focus((prior < page && !next.disabled) || back.disabled ? next : back);
        } else if (move) focus(text);
      }
      function showRetry(number, move) {
        const retry = button("Retry comparison", "refresh", () => load(number));
        progress.replaceChildren(
          note("Could not read page " + (number + 1) + ". Check the local host and try again."),
          retry,
        );
        for (const control of nav.querySelectorAll("button")) control.disabled = true;
        if (move && row.open) focus(retry);
      }
      async function load(number) {
        if (waiting || blocked || !prompt.open || !visible()) return;
        waiting = true;
        loading++;
        check();
        for (const button of nav.querySelectorAll("button")) button.disabled = true;
        progress.replaceChildren(note("Reading comparison…"));
        const scope = {
          id: plan.id,
          revision: plan.revision,
          selectionScope: plan.selectionScope,
          index,
          page: number,
        };
        const currentRow = () => visible() && prompt.open && row.isConnected;
        try {
          const result = await run("sourcePreview", scope);
          if (!currentRow()) return;
          if (
            !sameWorkspace(result) ||
            Object.keys(scope).some((key) => scope[key] !== result[key]) ||
            result.pages !== info.pages ||
            result.count !== info.count ||
            typeof result.diff !== "string" ||
            !result.diff
          ) {
            blocked = true;
            progress.replaceChildren(note("The returned comparison does not match this file. Review again."));
            return;
          }
          failures.delete(index);
          draw(number, result.diff, row.open);
        } catch (error) {
          if (!currentRow()) return;
          if (error.httpStatus && error.httpStatus !== 409) {
            blocked = true;
            progress.replaceChildren(
              note("This source review is no longer available. Close and review again."),
            );
            return;
          }
          failures.set(index, number);
          showRetry(number, true);
        } finally {
          waiting = false;
          loading--;
          if (visible() && prompt.open) check();
        }
      }
      if (file.diff) draw(0, file.diff, false);
      else {
        text.hidden = true;
        nav.append(button("Load comparison", "search", () => load(0)));
      }
      if (failures.has(index)) showRetry(failures.get(index), false);
      return row;
    }
    function display(page) {
      const size = 24;
      const pages = Math.ceil(matches.length / size);
      items.replaceChildren();
      check();
      if (!matches.length) {
        items.append(workflowState("empty", "No matching files", "Try another service or file name."));
        return;
      }
      const list = el(
        "div",
        { class: "ws-steps" },
        ...matches.slice(page * size, (page + 1) * size).map(comparison),
      );
      if (pages > 1)
        items.append(
          pager(page, pages, "file", (number) => {
            display(number);
            focus(items.querySelector("summary") || query);
          }).controls,
        );
      items.append(list);
    }
    query.addEventListener("input", () => {
      const term = query.value.trim().toLowerCase();
      matches = files.filter(({ file }) => (file.action + " " + file.path).toLowerCase().includes(term));
      display(0);
    });
    display(0);
    focus(query);
  }
  function planContents(review) {
    const steps = el("ol", { class: "ws-steps" });
    for (const row of review.steps) {
      const reason =
        row.skip ||
        (row.portMode
          ? (row.portBusy ? "Port " + row.configuredPort + " is in use. " : "") +
            "Use an available local port."
          : row.requires.length
            ? "Depends on " + row.requires.join(", ")
            : "");
      steps.append(
        el("li", {}, el("strong", {}, title(row.operation) + " · " + row.name),
          reason ? note(reason) : null,
          row.checkLinks ? note("Service link tests check the local client and contract.") : null),
      );
    }
    const detail =
      review.task === "export"
          ? "The private ZIP can contain authored code. We clear example environment values and screen for credentials. Inspect your files before sharing."
        : "Only continue if you trust this project. The host can execute local project code.";
    return el(
      "div",
      {},
      note(environments[review.environment] + " · " + word(review.selection.length)),
      steps,
      note(detail),
    );
  }
  // This is only a selection aid. No environment values, command arguments,
  // saved profiles or test results are read from the imported design.
  function preparedServices() {
    if (!trusted() || view.drift || view.architectureDrift || !setupByName.size) return [];
    const entries = [];
    for (const service of view.services) {
      const setup = setupByName.get(service.name);
      if (!setup || setup.database !== service.database ||
          setup.generator !== (service.runtime === "go" ? "kimepop-go" : "kimepop")) continue;
      const profile = setup.environments.find((p) => p.name === environment);
      if (profile) entries.push({ service, profile });
    }
    return entries;
  }
  function useSetup() {
    if (busy || attempt || running || stale) return;
    const entries = preparedServices();
    if (!entries.length) return;
    const scope = settings.selectionScope;
    const original = environment;
    let next = "validate";
    const options = { validate: title("validate") };
    for (const id of ["tests", "integration"])
      if (entries.some(({ profile }) => profile.checks.includes(id))) options[id] = title(id);
    const contents = el("div", { class: "ws-local-setup" });
    const dialog = modalBox("Portable setup", contents, true);
    memberDialog = dialog;
    const chooser = picker("Task", options, next, (value) => {
      next = value;
      render();
    });
    const summary = el("p", { role: "status", class: "ws-note" });
    const rows = el("ul", { class: "ws-steps" });
    const omitted = el("div");
    const active = new Set(entries.map(({ service }) => service.name));
    const archived = new Set(view.architecture.services.filter(s => s.archived).map(s => s.name));
    const result = el("p", { role: "alert" });
    const selectedEntries = () => entries.filter(({ profile }) => next === "validate" || profile.checks.includes(next));
    function render() {
      const selected = selectedEntries();
      const names = new Set(selected.map(({ service }) => service.name));
      const hidden = names.size - searchResults().filter((s) => names.has(s.name)).length;
      const excluded = serviceNames.filter(name => !names.has(name));
      summary.textContent = word(names.size) + " · " + hidden + " outside the current filter";
      omitted.hidden = !excluded.length;
      if (excluded.length) {
        const list = el("ul", { class: "ws-steps" });
        for (const name of excluded) {
          const reason = archived.has(name) ? "Archived" : active.has(name)
            ? title(next) + " is not listed"
            : "No " + environments[environment] + " setup";
          list.append(el("li", {}, note(name + " · " + reason)));
        }
        omitted.replaceChildren(disclosure(word(excluded.length, "excluded service"), list));
      }
      rows.replaceChildren(...selected.map(({ service, profile }) =>
        el("li", {},
          line(el("strong", {}, service.name), status(service.runtime === "go" ? "Go" : "Node.js")),
          note(profile.settings.length ? "Configure locally · " + profile.settings.join(", ") : "No settings listed"),
        )));
    }
    contents.append(
      el("strong", {}, environments[environment]),
      note("Include active services that list this environment and task. Validate includes all active services in the setup."),
      label("Task", chooser),
      note("This replaces the on-screen selection. Saved selections and settings stay unchanged. Review the command separately."),
      summary,
      rows,
      omitted,
      result,
    );
    const cancel = button("Cancel", null, () => dialog.close());
    const apply = button("Use selection", null, async () => {
      if (!visible() || busy || stale || attempt || running || apply.disabled) return;
      chooser.disabled = apply.disabled = true;
      result.textContent = "Checking service identities…";
      try {
        await sync();
        if (!visible()) return;
        if (stale || settings.selectionScope !== scope) {
          dialog.close();
          refreshPage();
          focus(actionBar.querySelector("button"));
          return;
        }
        if (!dialog.open || environment !== original || !trusted() || busy || running || attempt) return;
        selection = new Set(selectedEntries().map(({ service }) => service.name));
        task = next;
        dialog.close();
        clear();
        saveView();
        refreshPage();
        message.textContent = "Selected " + word(selection.size) + " from portable setup. No command was sent.";
        focus(actionBar.querySelector(".primary"));
      } catch {
        if (!visible() || !dialog.open) return;
        chooser.disabled = apply.disabled = false;
        result.textContent = "Could not confirm the services. Check the workspace and try again.";
        focus(apply);
      }
    }, "primary");
    dialog.append(el("footer", {}, cancel, apply));
    render();
    chooser.focus();
  }
  function inspectSelection(event) {
    const release = !trusted();
    if (busy || attempt || running || stale || environment === "testing" || !selection.size) return;
    // WebKit leaves pointer-activated buttons unfocused. Give showModal
    // the same return target for a pointer click and keyboard activation.
    event.currentTarget.focus({ preventScroll: true });
    clear();
    saveView();
    const scope = {
      revision: view.revision,
      selectionScope: settings.selectionScope,
      selection: selected(),
      environment,
    };
    const contents = el("div", { class: "ws-local-setup" });
    const dialog = modalBox(release ? "Release selection" : "Local setup", contents, true);
    memberDialog = dialog;
    let loading = false;
    const close = button("Close", null, () => dialog.close());
    const refresh = button("Refresh review", "refresh", () => load());
    dialog.append(el("footer", {}, close, refresh));
    close.focus();
    const open = () => visible() && dialog.open;
    const matches = (names) =>
      Array.isArray(names) &&
      names.length === scope.selection.length &&
      names.every((name, index) => scope.selection[index] === name);
    const failed = (text) => {
      const error = workflowState("error", "Review unavailable", text);
      error.tabIndex = -1;
      contents.replaceChildren(error);
      focus(error);
    };
    async function load(target) {
      if (loading || !open()) return;
      loading = true;
      refresh.disabled = true;
      close.focus({ preventScroll: true });
      contents.replaceChildren(
        workflowState(
          "loading",
          target ? "Checking the service" : release ? "Reading release selection" : "Reading local setup",
          release ? "Checking local records for these services." : "Checking the selected service folders and saved settings.",
        ),
      );
      try {
        if (release && !target) scope.version = saved().version;
        const result = target
          ? await run(release ? "openRelease" : "openSetup", { ...scope, ...target })
          : await run(release ? "releaseSelection" : "setup", scope);
        if (!open()) return;
        if (
          busy ||
          attempt ||
          running ||
          stale ||
          environment !== scope.environment ||
          settings.selectionScope !== scope.selectionScope ||
          (release && scope.version !== saved().version) ||
          !matches(selected())
        )
          return failed("The selection changed. Close this review and select the services again.");
        if (target) {
          if (
            result.id !== target.id ||
            result.name !== target.name ||
            result.page !== target.page ||
            result.workspaceTarget !== (release ? scope.environment : undefined) ||
            typeof result.session !== "string" ||
            !result.session
          )
            return failed("The service changed. Refresh this review before opening it.");
          saveView(target.name);
          dialog.close();
          return openSetup(result);
        }
        if (
          !sameWorkspace(result) ||
          !result.id ||
          result.environment !== environment ||
          result.selectionScope !== scope.selectionScope ||
          (release && result.version !== scope.version) ||
          !matches(result.selection) ||
          !matches(result.rows?.map((row) => row.name))
        )
          return failed("The workspace changed. Review the selected services again.");
        if (release) return showRelease(result);
        showReview(result);
      } catch (error) {
        if (!open()) return;
        if (error.httpStatus === 422) {
          try {
            await sync();
            if (visible() && stale) {
              table();
              updateControls();
              focus(actionBar.querySelector("button"));
            }
          } catch {
            /* Retain the original failure. */
          }
        }
        if (open()) failed(error.httpStatus ? error.message : "Check the local host and refresh this review.");
      } finally {
        loading = false;
        refresh.disabled = false;
      }
    }
    function showRelease(result) {
      const heading = el("strong", { tabindex: -1 }, environments[result.environment] + " · " + word(result.rows.length));
      const hidden = result.rows.length - searchResults().filter((s) => selection.has(s.name)).length;
      const list = el("ul", { class: "ws-steps" });
      contents.replaceChildren(
        line(heading, status(result.profile === "saved" ? "Saved selection" : "Unsaved selection")),
        note("Local checks only. The target has not been contacted. Verify each artifact and its approval in Releases."),
        note("Latest checks for this source in Recent runs, across Development and Testing."),
      );
      if (hidden) contents.append(line(status(hidden + " outside the current filter")));
      if (result.outside.length)
        contents.append(note("Outside this selection · " + result.outside.join(", ") +
          ". Confirm these dependencies are available on the target."));
      for (const row of result.rows) {
        const open = button("Releases", "arrow", () => load({ id: result.id, name: row.name, page: "releases" }));
        open.setAttribute("aria-label", "Releases for " + row.name);
        const item = el("li", { class: "ws-release-owner" },
          line(el("strong", {}, row.name + " · " + (row.runtime === "go" ? "Go" : "Node.js")), open),
        );
        if (row.checks.length) {
          for (const check of row.checks) {
            const badge = status(check.state);
            badge.textContent = environments[check.environment] + " · " + check.state;
            item.append(line(el("span", {}, title(check.task)), badge));
            if (check.at) item.append(el("p", { class: "ws-note" }, observedTime(check.at)));
          }
          const absent = ["validate", "build", "tests", "integration"].filter((id) =>
            !row.checks.some((check) => check.task === id));
          if (absent.length) item.append(note("No recent result · " + absent.map(title).join(", ")));
        } else item.append(note("No recent local checks"));
        list.append(item);
      }
      contents.append(list);
      focus(heading);
    }
    function showReview(result) {
      const locations = {
        new: "New file in the service folder",
        file: "File in the service folder",
        loopback: "Local address",
        missing: "Choose a database in Connections",
        invalid: "Review the database in Connections",
        outside: "Choose a local database in Connections",
        driver: "Check the database type in Connections",
      };
      const packages = {
        ready: "Generated Node.js packages found",
        manual: "Review the project’s packages on Server",
        missing: "Generated packages missing. Review installation on Server.",
      };
      const hidden = result.rows.length - searchResults().filter((s) => selection.has(s.name)).length;
      const list = el("ul", { class: "ws-steps" });
      for (const row of result.rows) {
        const edit = (text, page) => {
          const control = button(text, null, () => load({ id: result.id, name: row.name, page }));
          control.setAttribute("aria-label", text + " for " + row.name);
          return control;
        };
        const database = { sqlite: "SQLite", postgres: "PostgreSQL", mysql: "MySQL", mongodb: "MongoDB" }[
          row.database
        ];
        const inherited = row.configuration === "overrides" ? "Local overrides" : "Inherited settings";
        const profile = row.profile === "saved" ? "Saved profile" : "Project connection";
        const imports =
          row.runtime === "node"
            ? packages[row.packages]
            : row.build
              ? "Go build · " + row.build.state + " · " + new Date(row.build.at).toLocaleString()
              : "No recent Go build for this source. Choose Build to check imports.";
        list.append(
          el(
            "li",
            {},
            line(el("strong", {}, row.name), status(row.server)),
            note((row.runtime === "node" ? "Node.js" : "Go") + " · " + inherited),
            row.launch === "blocked"
              ? note("Restore development settings in the service environment before starting.")
              : null,
            note(database + " · " + profile + " · " + locations[row.location]),
            note(imports),
            el(
              "div",
              { class: "ws-local-actions" },
              edit("Environment", "environment"),
              edit("Connections", "connections"),
              edit("Server", "server"),
              edit("Extensions", "plugins"),
            ),
          ),
        );
      }
      const heading = el("strong", { tabindex: -1 }, "Development · " + word(result.rows.length));
      contents.replaceChildren(
        line(heading, hidden ? status(hidden + " outside the current filter") : null),
        note(
          "This review reads local settings and recent builds. Open a service to edit its settings or test a connection.",
        ),
      );
      if (result.additions.length)
        contents.append(
          note(
            "Also needed for startup · " +
              result.additions.join(", ") +
              ". Choose Start and review dependencies to include them.",
          ),
        );
      for (const blocker of result.blockers) contents.append(note(blocker));
      contents.append(list);
      focus(heading);
    }
    load();
  }
  function reviewDependencies() {
    if (busy || attempt || running || stale || environment !== "development" || !selection.size) return;
    clear();
    saveView();
    const requestScope = {
      task,
      environment,
      selection: selected(),
      revision: view.revision,
      selectionScope: settings.selectionScope,
    };
    const contents = el("div", {});
    const dialog = modalBox("Review dependencies", contents, view.services.length > 6);
    dialog.classList.add("ws-dependency-review");
    memberDialog = dialog;
    const cancel = button("Cancel", null, () => dialog.close());
    const footer = el("footer", {}, cancel);
    dialog.append(footer);
    cancel.focus();
    const open = () => visible() && dialog.open;
    const sameNames = (names) =>
      names.length === requestScope.selection.length &&
      names.every((name, index) => name === requestScope.selection[index]);
    const failed = (text) => {
      const error = el("p", { role: "alert", tabindex: -1 }, text);
      contents.replaceChildren(error);
      footer.replaceChildren(cancel);
      focus(error);
    };
    async function load(previous) {
      if (!open()) return;
      footer.replaceChildren(cancel);
      contents.replaceChildren(
        workflowState(
          "loading",
          previous ? "Rechecking dependencies" : "Checking dependencies",
          "Reading local service status.",
        ),
      );
      let result;
      try {
        result = await run("dependencies", requestScope);
      } catch (error) {
        if (!open()) return;
        // The service folder can change without changing the source revision.
        // Use the existing workspace guard to retire stale controls.
        try {
          await sync();
          if (visible() && stale) {
            table();
            updateControls();
            focus(actionBar.querySelector("button"));
          }
        } catch {
          /* Keep the original read failure visible. */
        }
        if (open())
          failed(
            error.httpStatus
              ? error.message
              : "Could not check dependencies. Check the local host and reopen this review.",
          );
        return;
      }
      if (!open()) return;
      if (
        busy ||
        attempt ||
        running ||
        !sameWorkspace(result) ||
        !result.snapshot ||
        requestScope.selectionScope !== result.selectionScope ||
        task !== result.task ||
        environment !== result.environment ||
        task !== requestScope.task ||
        environment !== requestScope.environment ||
        !sameNames(selected()) ||
        !sameNames(result.selection) ||
        (previous && result.snapshot !== previous.snapshot)
      )
        return failed(
          "The selection or service status changed. Refresh status and review dependencies again.",
        );
      const { additions, blockers } = result;
      const offered = new Set([...requestScope.selection, ...additions.map((s) => s.name)]);
      const valid =
        offered.size === requestScope.selection.length + additions.length &&
        serviceNames.filter((name) => offered.has(name)).length === offered.size;
      if (!valid)
        return failed("These services changed. Reload the workspace and review dependencies again.");
      if (previous) {
        if (blockers.length || !additions.length) return failed("Review the current dependencies again.");
        selection = offered;
        dialog.close();
        saveView();
        table();
        updateControls();
        message.textContent = "Added " + word(additions.length) + " to the selection. No command was sent.";
        focus(actionBar.querySelector("button.primary"));
        return;
      }
      const excluded = offered.size - searchResults().filter((s) => offered.has(s.name)).length;
      contents.replaceChildren(
        line(
          el("strong", {}, environments[environment] + " · " + title(task)),
          status(selection.size + " selected"),
        ),
        note(requestScope.selection.join(", ")),
      );
      if (blockers.length) {
        contents.append(
          el("strong", {}, "Resolve before continuing"),
          el("ul", { class: "ws-steps" }, ...blockers.map((text) => el("li", {}, text))),
        );
      }
      if (!additions.length) {
        if (!blockers.length)
          contents.append(
            el("strong", {}, "No services to add"),
            note(
              "Your selection covers the dependencies for this task. Continue with " +
                reviewTitle(task) +
                ".",
            ),
          );
        return;
      }
      const list = el("ul", { class: "ws-steps" });
      for (const row of additions) {
        const names = row.reasons.map((r) => r.name + (task !== "start" && r.identity ? " (IAM)" : ""));
        list.append(
          el(
            "li",
            {},
            line(el("strong", {}, row.name), status(row.status)),
            task === "start" && row.reasons.some((r) => r.identity)
              ? note("Identity and access (IAM)")
              : null,
            note((task === "start" ? "Required by " : "Depends on ") + names.join(", ")),
          ),
        );
      }
      contents.append(el("strong", {}, task === "start" ? "Required services" : "Running dependents"), list);
      if (blockers.length) return;
      contents.append(
        line(
          el("strong", {}, word(offered.size) + " total"),
          excluded ? note(excluded + " outside the current filter") : null,
        ),
        note("No command will run until you confirm in " + reviewTitle(task) + "."),
      );
      const accept = button(
        "Include " + word(additions.length),
        "check",
        () => {
          accept.disabled = true;
          cancel.focus();
          load(result);
        },
        "primary",
      );
      footer.append(accept);
    }
    load();
  }
  async function preview() {
    if (busy || attempt || stale) return;
    const names = selected(),
      requested = task;
    if (!names.length) return;
    clear();
    saveView();
    busy = true;
    updateControls();
    currentRun.replaceChildren(
      workflowState(
        "loading",
        requested === "generate" ? "Generating a preview" : "Checking services",
        word(names.length) + " selected. The project files are unchanged.",
      ),
    );
    let review;
    try {
      if (requested === "generate") {
        await sync();
        if (stale || !visible()) return;
      }
      review =
        requested === "generate"
          ? await request("/review", {
              task: "workspace",
              revision: view.revision,
              design: { operation: "regenerate", selection: names, selectionScope: settings.selectionScope },
            })
          : await run("plan", { task: requested, selection: names, environment, revision: view.revision,
              selectionScope: settings.selectionScope });
    } catch (error) {
      problem(
        error.httpStatus
          ? error.message
          : "Could not prepare the review. Check the local host and try again.",
      );
    } finally {
      if (visible()) {
        currentRun.replaceChildren();
        busy = false;
        updateControls();
        actionBar.querySelector("button.primary")?.focus({ preventScroll: true });
      }
    }
    if (!visible() || !review) return;
    if (requested === "generate") return viewChanges(review, names);
    const verb = requested === "export" ? "Export" : title(requested);
    const commitLabel =
      verb + (["tests", "integration", "health"].includes(requested) ? " for " : " ") + word(names.length);
    confirm(
      reviewTitle(requested),
      planContents(review),
      commitLabel,
      () => {
        change(
          { id: review.id, revision: review.revision, confirmed: true, selection: names },
          { kind: "commit", id: review.id },
        );
      },
      review.steps.length > 6,
    );
  }

  async function download(result, trigger) {
    trigger.disabled = true;
    const id = result.id;
    try {
      const reply = await fetch("/service", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Kimepop-Session": session },
        body: JSON.stringify({ action: "operations", verb: "download", id }),
      });
      if (!reply.ok || reply.headers.get("content-type") !== "application/zip") throw Error();
      const blob = await reply.blob();
      const digest = Array.from(
        new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer())),
        (n) => n.toString(16).padStart(2, "0"),
      ).join("");
      if (digest !== result.artifact.sha256 || blob.size !== result.artifact.bytes) throw Error();
      const href = URL.createObjectURL(blob);
      const link = el("a", { href, download: view.services[0].name + ".zip" });
      link.click();
      setTimeout(() => URL.revokeObjectURL(href), 60000);
      if (visible()) message.textContent = "Verified ZIP sent to your browser.";
    } catch {
      problem("Could not verify or download this ZIP. Check its receipt before trying again.");
    } finally {
      trigger.disabled = false;
    }
  }
  function runMenu(result) {
    const actions = group();
    const dismiss = (verb, text, description) =>
      confirm(text, el("div", {}, note(description), line(result.selection.join(", "))), text, async () => {
        try {
          await report(await run(verb, { id: result.id, confirmed: true }));
        } catch {
          await showRun(result.id);
        }
      });
    if (result.state === "Running") {
      actions.append(
        button("Hide progress", null, () => {
          currentRun.hidden = true;
          const show = button("Show progress", "checklist", () => {
            reveal();
            focus(currentRun.querySelector("button"));
          });
          hiddenStatus.replaceChildren(
            line(note(title(result.task) + " continues in the background."), show),
          );
          focus(show);
        }),
      );
      const text = result.task === "export" ? "Cancel export" : "Cancel remaining steps";
      if (!result.cancelled)
        actions.append(
          button(text, null, () =>
            dismiss(
              "cancel",
              text,
              result.task === "export"
                ? "Cancellation removes the incomplete ZIP. Running services and sources stay unchanged."
                : "The active command finishes. No further service steps will run. Completed steps remain in place.",
            ),
          ),
        );
    } else if (result.artifact && !result.dismissed) {
      actions.append(
        button("Dismiss export", null, () =>
          dismiss(
            "dismiss",
            "Remove private ZIP",
            "Remove this export for " +
              word(result.selection.length) +
              " from the local host. The receipt and downloaded copies will remain.",
          ),
        ),
      );
      if (!result.requiresNewExport) {
        const get = button("Download ZIP", "download", () => download(result, get), "primary");
        actions.append(get);
      }
    } else if (result.state === "Outcome unknown") {
      actions.append(button("Check status", "search", () => showRun(result.id)));
    }
    if (!running)
      actions.append(
        button("Hide result", null, () => {
          currentRun.replaceChildren();
          focus(search);
        }),
      );
    return actions.childElementCount ? actions : null;
  }
  function inspectLog(result, index) {
    const step = result.steps[index];
    const service = view.services.find((item) => item.name === step.name);
    const body = el("div", { "aria-live": "polite" });
    const drawer = modalBox("Run log · " + step.name, body, true);
    memberDialog = drawer;
    const active = () => visible() && drawer.open && currentMember(result);
    const entry = (label, value) => el("li", {}, line(el("strong", {}, label), value));
    async function load() {
      if (!active()) return;
      body.replaceChildren(note("Reading the original service receipt…"));
      try {
        const info = await run("evidence", { id: result.id, revision: result.revision, step: index });
        if (!active()) return;
        if (
          info.id !== result.id || info.step !== index || info.revision !== result.revision ||
          info.service !== step.name || info.runtime !== service.runtime ||
          info.operation !== step.operation || info.state !== step.state
        )
          throw new Error();
        const events = el("ol", { class: "ws-steps" }, entry("Started", observedTime(info.started)));
        if (info.readiness) events.append(el("li", {}, observation(info.readiness)));
        events.append(entry("Finished", observedTime(info.finished)));
        if (info.counts) {
          const counts = info.counts;
          events.append(
            entry("Tests", counts.passed + " passed · " + counts.failed + " failed · " +
              counts.skipped + " skipped · " + counts.todo + " pending"),
          );
          if (info.suiteTotal !== undefined)
            events.append(entry("Suites", info.suiteTotal + " total · " + info.suiteFailures + " failed"));
          if (info.bindingTests) events.append(entry("Service link tests", status(info.bindingTests)));
        }
        body.replaceChildren(
          line(el("strong", {}, title(step.operation) + " · " + (info.runtime === "go" ? "Go" : "Node.js")), status(info.state)),
          note("Recorded for this run. Private output is excluded."),
          events,
          line(note("Service revision"), el("code", {}, info.source.slice(0, 12))),
        );
      } catch {
        if (!active()) return;
        body.replaceChildren(
          el("p", { role: "alert" }, "This run could not be verified. Retry the lookup or review the original receipt."),
          button("Retry lookup", "refresh", load),
        );
      }
    }
    load();
  }
  function inspectSteps(result) {
    const items = el("ol", { class: "ws-steps" });
    function memberAction(label, glyph, visit) {
      const item = button(label, glyph, () => {
        if (visible() && currentMember(result)) visit();
      });
      item.dataset.memberAction = "";
      return item;
    }
    for (const [index, s] of result.steps.entries()) {
      const tags = [
        s.reason,
        s.bindingTests ? "Service link tests · " + s.bindingTests : null,
        s.port ? "Port " + s.port : null,
        s.files ? word(s.files, "file") : null,
        s.counts
          ? s.counts.passed +
            " passed · " +
            s.counts.failed +
            " failed · " +
            s.counts.skipped +
            " skipped · " +
            s.counts.todo +
            " pending"
          : null,
      ];
      const more = s.receipt
        ? button("Copy " + s.name + " receipt", "copy", async () => {
            try {
              await navigator.clipboard.writeText(s.receipt);
              message.textContent = "Receipt ID copied.";
            } catch {
              problem("Could not copy. Use the receipt ID shown in the details.");
            }
          })
        : null;
      const actions = group(more);
      if (currentMember(result) && s.receipt &&
        result.task !== "export" && ["Passed", "Failed", "Cancelled"].includes(s.state)) {
        const label = "View " + s.operation + " log";
        const inspect = memberAction(label, "document", () => inspectLog(result, index));
        inspect.setAttribute("aria-label", label + " for " + s.name);
        actions.append(inspect);
      }
      const inspectService = currentMember(result) && ["Failed", "Outcome unknown"].includes(s.state)
        ? memberAction("Inspect " + s.name, "arrow", () =>
            openService(
              s.name,
              ["integration", "tests", "build", "validate"].includes(s.operation) ? "tests" : "server",
            ),
          )
        : null;
      if (s.receipt && inspectService) actions.append(inspectService);
      items.append(
        el(
          "li",
          {},
          line(el("strong", {}, title(s.operation) + " · " + s.name), status(s.state)),
          tags.some(Boolean) ? note(tags.filter(Boolean).join(" · ")) : null,
          s.receipt ? line(el("code", {}, s.receipt), actions) : inspectService,
        ),
      );
    }
    return items;
  }
  async function report(result) {
    if (!visible()) return;
    const key = ++serial;
    clearTimeout(timer);
    busy = false;
    if (result.state === "Unreceived") {
      const count = result.selection.length;
      currentRun.replaceChildren(
        workflowState(
          "unknown",
          "Request not received",
          "The original reservation is still unused. Cancel it to block a late request before starting again.",
          [
            button("Check status", "search", () => reconcile()),
            button("Cancel unused request", null, () =>
              confirm(
                "Cancel unused request",
                el(
                  "div",
                  {},
                  note(title(result.task) + " · " + word(count)),
                  line(result.selection.join(", ")),
                ),
                "Cancel " + word(count),
                async () => {
                  try {
                    await report(await run("cancel", { id: result.id, confirmed: true }));
                  } catch {
                    uncertain();
                  }
                },
              ),
            ),
          ],
        ),
      );
      updateControls();
      focus(currentRun.querySelector("button"));
      return;
    }
    running = result.state === "Running";
    if (!running) reveal();
    if (!running && attempt?.id === result.id) forget();
    if (!running) {
      try {
        await sync();
      } catch {
        problem(
          "The receipt arrived, but service status could not refresh. Reload the workspace to check it.",
        );
      }
      if (!visible() || key !== serial) return;
    }
    const finished = result.steps.filter((s) => s.state !== "Running" && s.state !== "Waiting").length;
    const label = title(result.task) + " · " + word(result.selection.length);
    const progress = el(
      "div",
      { class: "ws-result-meta" },
      status(result.state),
      note(
        environments[result.environment] +
          " · " +
          finished +
          " of " +
          result.steps.length +
          " steps finished",
      ),
    );
    const details = disclosure("Service results", inspectSteps(result));
    details.open =
      currentRun.querySelector("details")?.open ||
      result.state === "Failed" ||
      result.state === "Outcome unknown";
    const body = el("div", { class: "ws-result-body" }, progress);
    if (result.task !== "export" && !sameWorkspace(result))
      body.append(note("This result belongs to an earlier workspace revision. Completed steps and receipt IDs are preserved."));
    else if (result.state === "Failed" || result.state === "Outcome unknown")
      body.append(
        note(
          result.task === "export"
            ? "No verified export. Check source size, private credentials and local storage."
            : "Inspect failed or unconfirmed services before running another command. Completed steps are preserved.",
        ),
      );
    if (result.artifact)
      body.append(
        note(
          result.dismissed
            ? "Private ZIP removed."
            : result.requiresNewExport
              ? "This ZIP predates the current privacy checks. Prepare a new export to download this project."
            : word(result.artifact.files, "file") +
                " · " +
                result.artifact.bytes.toLocaleString() +
                " bytes · " +
                result.artifact.excluded +
                " additional private files excluded",
        ),
      );
    body.append(details);
    const priorFocus = currentRun.contains(document.activeElement)
      ? document.activeElement.getAttribute("aria-label")
      : null;
    currentRun.replaceChildren(panel(label, "checklist", runMenu(result), body));
    if (priorFocus)
      Array.from(currentRun.querySelectorAll("button"))
        .find((b) => b.getAttribute("aria-label") === priorFocus)
        ?.focus({ preventScroll: true });
    if (running) {
      updateControls();
      timer = setTimeout(() => {
        if (visible() && key === serial) showRun(result.id, true);
      }, 1200);
    } else {
      message.textContent = label + " · " + result.state;
      refreshPage();
    }
  }
  async function showRun(id, background = false) {
    const key = ++serial;
    if (!background)
      currentRun.replaceChildren(workflowState("loading", "Checking status", "Reading the saved result."));
    try {
      const result = await run("status", { id });
      if (visible() && key === serial) await report(result);
    } catch {
      if (!visible() || key !== serial) return;
      if (attempt?.id === id) uncertain();
      else
        currentRun.replaceChildren(
          workflowState("error", "Cannot read this result", "Check the host or refresh the workspace.", [
            button("Check status", "search", () => showRun(id)),
          ]),
        );
    }
  }
  function recent() {
    if (!settings.recent.length) {
      historyList.replaceChildren(note(trusted() ? "Run a task to see its progress and results here."
        : "Local results appear here after you run a task in Development or Testing."));
      return;
    }
    historyList.replaceChildren(
      ...settings.recent.map((record) => {
        const time = new Date(record.started).toLocaleString();
        const view = button("View result", "arrow", () => {
          showRun(record.id);
          currentRun.scrollIntoView({ block: "nearest" });
        });
        view.setAttribute("aria-label", "View " + title(record.task) + " from " + time);
        view.disabled = !!attempt || busy || running;
        return el(
          "div",
          { class: "ws-row" },
          el(
            "div",
            {},
            el("strong", {}, title(record.task) + " · " + word(record.selection.length)),
            note(environments[record.environment] + " · " + time),
          ),
          status(record.state),
          view,
        );
      }),
    );
  }
  function manage(service) {
    if (stale) return;
    const state = stateOf(service.name);
    const body = el(
      "div",
      {},
      trusted() ? line(status(state.status), state.port ? note("Port " + state.port) : null) : null,
      trusted() ? latestCheck(state) : null,
      note(
        trusted()
          ? "Open this service to inspect its activity or change its configuration."
          : "Review the signed release and confirm " +
              environments[environment] +
              " as the target in the service's release approval.",
      ),
    );
    const drawer = modalBox("Manage " + service.name, body, true);
    memberDialog = drawer;
    if (trusted()) {
      const log = el("div", { class: "ws-activity", role: "status" }, note("Reading local activity…"));
      body.append(log);
      run("activity", { revision: view.revision, name: service.name, selectionScope: settings.selectionScope })
        .then((result) => {
          if (!visible() || !drawer.open) return;
          const summary = note(
            word(result.queued, "schedule") + " due · " + word(result.unread, "unread notification"),
          );
          const history = result.migrations;
          const historyText = !history || history.unavailable
            ? "Receipts unavailable. Open Migrations to check."
            : history.reviewed
              ? [
                  word(history.reviewed, "migration receipt"),
                  history.pending + " running",
                  history.unconfirmed + " unconfirmed",
                  history.rejected + " rejected",
                ].join(" · ")
              : "No migration receipts for this source.";
          const packages = {
            ready: "Generated dependencies found",
            missing: "Missing · Review installation on Server",
            manual: "Manual check needed",
          };
          const build = result.runs.find((item) => item.task === "build");
          const dependencies = service.runtime === "node"
            ? line(el("strong", {}, "Node.js packages"), note(packages[result.packages] || "Check on Server"))
            : line(el("strong", {}, "Go imports"),
                note(build ? "Last build · " + build.state : "Run Build to check this source"));
          const list = el(
            "div",
            { class: "ws-steps" },
            dependencies,
            el("div", {},
              line(el("strong", {}, "Migration history"), note(historyText)),
              history && !history.unavailable
                ? note("This source across connections, from the last 100 local receipts.")
                : null,
            ),
            ...result.runs.map((item) =>
              line(
                el("strong", {}, title(item.task) + " · " + item.state),
                note(new Date(item.started).toLocaleString()),
              ),
            ),
          );
          log.replaceChildren(summary, list);
          if (result.unverifiedRuns)
            log.append(note("Earlier commands could not be verified for this service folder. Open the service to review its history."));
          else if (!result.runs.length) log.append(note("No local commands recorded yet."));
        })
        .catch(async (error) => {
          if (!visible() || !drawer.open) return;
          if (error.httpStatus === 422) {
            try {
              await sync();
              if (visible() && stale) refreshPage();
            } catch {
              if (visible() && drawer.open) {
                drawer.close();
                problem("Could not check this service. Refresh status before opening it again.");
              }
              return;
            }
          }
          if (visible() && drawer.open) log.replaceChildren(note("Open the service to check its activity."));
        });
    }
    const items = el("div", { class: "ws-links" });
    for (const [id, text] of tools) {
      if (!trusted() && id !== "releases") continue;
      const open = button(text, "arrow", () => {
        saveView(service.name);
        drawer.close();
        if (id === "releases" && !trusted())
          openService(service.name, id, undefined, undefined, environment);
        else openService(service.name, id);
      });
      items.append(open);
    }
    if (trusted()) {
      const projectId = view.architecture?.project?.id;
      const node = view.architecture?.services.find((item) => item.name === service.name)?.id;
      const enter = (params) => {
        saveView(service.name);
        drawer.close();
        architecture(params);
      };
      items.append(button("Service dependencies", "arrow", () => enter(node ? { projectId, node } : {})));
      for (const edge of view.architecture?.integrations || [])
        if (edge.source === service.name)
          items.append(
            button("Delivery activity · " + edge.id, "arrow", () =>
              enter({ projectId, node, edge: edge.id }),
            ),
          );
    }
    body.append(items);
  }
  function table() {
    const shown = searchResults();
    if (!trusted() && sort === "server") sort = "name";
    roster.replaceChildren();
    if (!shown.length) {
      roster.append(
        workflowState("empty", "No matching services", "Try a different service or module name.", [
          button("Clear search", "x", () => {
            search.value = "";
            search.dispatchEvent(new Event("input"));
            focus(search);
          }),
        ]),
      );
      return;
    }
    const value = (s, k) => (k === "server" ? stateOf(s.name).status : s[k]);
    shown.sort(
      (a, b) =>
        direction *
        (value(a, sort).localeCompare(value(b, sort), undefined, { numeric: true }) ||
          a.name.localeCompare(b.name)),
    );
    const header = (key, text) => {
      const active = sort === key;
      const control = button(
        text,
        active ? "forward" : null,
        () => {
          direction = active ? -direction : 1;
          sort = key;
          saveView();
          table();
          roster.querySelector("th[aria-sort] button").focus({ preventScroll: true });
        },
        "plain",
      );
      control.dataset.direction = direction === 1 ? "asc" : "desc";
      return el(
        "th",
        { scope: "col", "aria-sort": active ? (direction === 1 ? "ascending" : "descending") : undefined },
        control,
      );
    };
    const rows = el("tbody", {});
    const list = el(
      "table",
      { "aria-label": "Workspace services" },
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          header("name", "Service"),
          header("runtime", "Runtime"),
          trusted() ? header("server", "Local server") : null,
          el("th", { scope: "col" }, "Actions"),
        ),
      ),
      rows,
    );
    for (const service of shown) {
      const state = stateOf(service.name);
      const check = checkbox("Select " + service.name, selection.has(service.name), (value) => {
        if (value) selection.add(service.name);
        else selection.delete(service.name);
        saveView();
        updateControls();
      });
      const manageService = button("Manage " + service.name, "forward", () => manage(service));
      manageService.disabled = stale;
      manageService.querySelector("span").textContent = "Manage";
      manageService.dataset.service = service.name;
      const identity = el(
        "div",
        { class: "ws-identity" },
        check,
        el(
          "div",
          {},
          show(service.name),
          note(word(service.owns.length + (service.identity ? 3 : 0), "module")),
        ),
      );
      rows.append(
        el(
          "tr",
          {},
          el("td", {}, identity),
          el("td", { "data-cell": "Runtime" }, service.runtime === "node" ? "Node.js" : "Go"),
          trusted() ? el(
            "td",
            { "data-cell": "Server" },
            status(state.status),
            state.port ? note("Port " + state.port) : null,
            latestCheck(state),
          ) : null,
          el("td", { class: "ws-manage" }, manageService),
        ),
      );
    }
    roster.append(list);
  }

  function updateControls() {
    const locked = !!(attempt || busy || running || stale);
    for (const item of historyList.querySelectorAll("button")) item.disabled = !!attempt || busy || running;
    const names = selected();
    const hidden = names.length - searchResults().filter((s) => selection.has(s.name)).length;
    const pickAll = button("Select visible", null, () => {
      for (const s of searchResults()) selection.add(s.name);
      saveView();
      table();
      updateControls();
      focus(controls.querySelector("button"));
    });
    pickAll.disabled =
      locked || searchResults().length === 0 || searchResults().every((s) => selection.has(s.name));
    const reset = button("Clear selection", null, () => {
      selection.clear();
      saveView();
      table();
      updateControls();
      focus(controls.querySelector("button"));
    });
    reset.disabled = locked || !names.length;
    const save = button("Save selection", "save", saveProfile);
    save.disabled = locked || !names.length;
    const setup = preparedServices().length ? button("Portable setup", null, useSetup) : null;
    if (setup) setup.disabled = locked;
    controls.replaceChildren(
      el(
        "div",
        { class: "ws-count" },
        el("strong", {}, names.length + " selected"),
        hidden > 0 ? note(hidden + " outside the current filter") : null,
      ),
      task === "export" ? note("The export includes every service.") : group(setup, pickAll, reset, save),
    );
    for (const box of roster.querySelectorAll("input[type=checkbox]"))
      box.disabled = locked || task === "export";
    for (const item of commandRow.querySelectorAll("button.picker")) item.disabled = locked;
    if (stale)
      actionBar.replaceChildren(button("Reload workspace", "refresh", () => location.reload(), "primary"));
    else if (!trusted()) {
      const check = button("Review release selection", "arrow", inspectSelection, "primary");
      check.disabled = locked || !names.length;
      actionBar.replaceChildren(check);
    }
    else {
      const text = reviewTitle(task);
      const review = button(text, "arrow", preview, "primary");
      review.disabled = locked || !names.length;
      actionBar.replaceChildren(review);
      if (environment === "development" && ["start", "stop", "restart"].includes(task)) {
        const dependencies = button("Review dependencies", null, reviewDependencies);
        dependencies.disabled = review.disabled;
        actionBar.prepend(dependencies);
      }
      if (environment === "development") {
        const checkSetup = button("Local setup", null, inspectSelection);
        checkSetup.disabled = review.disabled;
        actionBar.prepend(checkSetup);
      }
    }
  }
  function setChoices() {
    const chooseEnvironment = picker("Environment", environments, environment, (value) => {
      clear();
      environment = value;
      task = "validate";
      currentRun.replaceChildren();
      selection = new Set(saved().selection);
      search.value = "";
      saveView();
      refreshPage();
      commandRow.querySelector("button").focus({ preventScroll: true });
    });
    const chooseTask = trusted()
      ? picker("Task", commandOptions(environment), task, (value) => {
          task = value;
          clear();
          if (task === "export") selection = new Set(serviceNames);
          saveView();
          refreshPage();
          commandRow.querySelectorAll("button")[1]?.focus({ preventScroll: true });
        })
      : null;
    const detail = trusted()
      ? commands[task][1]
      : "Review the selected services for " +
        environments[environment] +
        ". Local checks do not confirm target health. Open Releases for each approval.";
    commandRow.replaceChildren(
      label("Environment", chooseEnvironment),
      ...(chooseTask ? [label("Task", chooseTask)] : []),
      label("Find a service", search),
    );
    summary.replaceChildren(...(trusted() ? [detail] : [status("Release approval required"), " " + detail]));
    const review = saved()?.review;
    profileNotice.hidden = !review?.length;
    profileNotice.textContent = review?.length
      ? word(review.length, "saved service") + (review.length === 1 ? " needs review" : " need review") +
        " · " + review.join(", ") + ". Check the current services and save your selection again."
      : "";
  }
  function refreshPage() {
    setChoices();
    table();
    updateControls();
    recent();
  }
  const summary = note("");
  search.addEventListener("input", () => {
    saveView();
    table();
    updateControls();
  });
  async function initialize() {
    host.replaceChildren(
      workflowState("loading", "Loading operations", "Reading service status and saved selections."),
    );
    try {
      await sync();
    } catch (error) {
      if (!visible()) return;
      host.replaceChildren(
        workflowState(
          "error",
          "Could not load operations",
          error.httpStatus ? error.message : "Reconnect to the local host.",
          [button("Retry", "refresh", initialize)],
        ),
      );
      return;
    }
    if (!visible()) return;
    if (!restore.selection || restore.selectionScope !== settings.selectionScope)
      selection = new Set(saved().selection);
    try {
      const stored = JSON.parse(sessionStorage.getItem(feedbackKey));
      if (stored?.id && ["profile", "commit"].includes(stored.kind)) attempt = stored;
    } catch {
      /* A fresh reservation still requires an available receipt store. */
    }
    const reload = button("Refresh status", "refresh", async () => {
      if (attempt || busy || running) return;
      clear();
      try {
        await sync();
        if (visible()) refreshPage();
      } catch {
        problem("Could not refresh the workspace. Retry after checking the local server.");
      }
    });
    const taskContent = el(
      "div",
      {},
      el("div", { class: "ws-options" }, commandRow, summary, profileNotice),
      controls,
      roster,
    );
    host.replaceChildren(
      alert,
      message,
      hiddenStatus,
      currentRun,
      panel("Services", "server", actionBar, taskContent, view.services.length),
      panel("Recent runs", "terminal", reload, historyList),
    );
    refreshPage();
    if (attempt) uncertain();
    else if (settings.recent.some((r) => r.state === "Running")) {
      const active = settings.recent.find((r) => r.state === "Running");
      await showRun(active.id);
    } else if (restore.operationFocus) {
      const button = Array.from(roster.querySelectorAll("button[data-service]")).find(
        (b) => b.dataset.service === restore.operationFocus,
      );
      editor.scrollTop = restore.top || 0;
      focus(button || search);
    }
  }
  main.append(host);
  initialize();
}
