import {
  el,
  button,
  icon,
  input,
  label,
  picker,
  checkbox,
  modal,
  panel,
  guardDialog,
  isHelpShortcut,
  keyboardHelp,
  workflowState,
} from "./ui.js";

document.head.append(el("link", { rel: "stylesheet", href: "/go-workspace.css" }));

const note = (text) => el("p", { class: "go-note" }, text);
const count = (n, word) => n + " " + word + (n === 1 ? "" : "s");
const trigger = (name, fn) => button(name, "forward", fn);
const labelFor = (service) =>
  service.runtime === "external"
    ? "External service"
    : "Go · " + (service.database === "sqlite" ? "SQLite" : "PostgreSQL");
const asideButton = (name, glyph, fn, active) => {
  const buttonEl = button(name, glyph, fn);
  if (active) buttonEl.setAttribute("aria-current", "page");
  return buttonEl;
};
const names = {
  create: ["Create workspace", "Workspace created"],
  sync: ["Apply sync", "Workspace synchronized"],
  build: ["Build workspace", "Build complete"],
  verify: ["Run verification", "Verification complete"],
  up: ["Launch services", "Services launched"],
};
const reading = () =>
  workflowState("loading", "Checking workspace", "Reading the selected files and approved settings.");
const active = (s) => ["running", "stopping", "launched", "unknown", "reviewed"].includes(s);
const describeError = (error) =>
  error.httpStatus === 422
    ? error.message
    : error.httpStatus === 403
      ? "Open the trusted folder again to continue."
      : "Reconnect to the local console and check again.";
const $ = (selector) => document.querySelector(selector);
const hasDialog = () => document.querySelector("dialog[open],.options,:popover-open");

function setup(view) {
  const example = el(
    "details",
    {},
    el("summary", {}, "Setup example", icon("down")),
    note(
      "Keep the profile in an owner-only directory, outside both source folders. Use absolute paths and restrict the file to its owner.",
    ),
    el(
      "pre",
      {},
      JSON.stringify(
        {
          manifest: "/work/source/workspace.json",
          output: "/work/orders",
          envDir: "/private/orders/settings",
        },
        null,
        2,
      ),
    ),
    note(
      "The settings folder is optional. Add it only for launch. Keep credentials in its per-service files.",
    ),
    el(
      "pre",
      {},
      "KIMEPOP_GUI_GO_WORKSPACE=/private/orders/profile.json kimepop gui --project /work/source --port 0",
    ),
  );
  return panel(
    "Operator setup",
    "sliders",
    null,
    el(
      "div",
      { class: "body" },
      view.error ? el("p", { role: "alert" }, view.error) : null,
      el(
        "p",
        {},
        "Set ",
        el("code", {}, "KIMEPOP_GUI_GO_WORKSPACE"),
        " to a private profile on this computer.",
      ),
      note(
        "Open the manifest folder or the generated Go workspace with --project. Folder picker sessions are read-only.",
      ),
      example,
      note(
        "Run commands only on trusted source. Builds and tests can execute local project code. Database changes and deployment are separate.",
      ),
    ),
  );
}

function frame(title, trigger, drawer = false) {
  trigger?.focus({ preventScroll: true });
  const body = el("div", { class: "body" });
  const footer = el("footer");
  const dialog = modal(title, body, footer);
  dialog.classList.add("go-popup");
  if (drawer) dialog.classList.add("go-drawer");
  dialog.addEventListener("close", () => {
    if (trigger?.isConnected && !hasDialog()) trigger.focus({ preventScroll: true });
  });
  const cancel = button("Cancel", null, () => dialog.close());
  footer.append(cancel);
  return { dialog, body, footer, cancel };
}

function changes(plan) {
  const records = plan.files;
  const search = input("", {
    "aria-label": "Find changed files",
    placeholder: "Find changed files",
    maxlength: 180,
  });
  const status = el("p", { role: "status", class: "go-note" });
  const list = el("ul", { class: "go-file-list" });
  const more = button("Show more files", "plus", () => {
    const start = list.children.length;
    append();
    const first = list.children[start];
    first?.focus({ preventScroll: true });
    first?.scrollIntoView({ block: "start", inline: "nearest" });
  });
  let items = records;
  function append() {
    const start = list.children.length;
    for (const f of items.slice(start, start + 60))
      list.append(
        el(
          "li",
          { tabindex: -1 },
          el("span", { class: "go-change", "data-kind": f.change }, f.change),
          el("code", {}, f.name),
        ),
      );
    status.textContent = items.length
      ? "Showing " + list.children.length + " of " + count(items.length, "file") + "."
      : "No matching files.";
    list.hidden = !items.length;
    more.hidden = items.length <= list.children.length;
  }
  search.oninput = () => {
    const text = search.value.trim().toLowerCase();
    items = text ? records.filter((f) => f.name.toLowerCase().includes(text)) : records;
    list.replaceChildren();
    append();
  };
  append();
  return el("div", { class: "go-file-review" }, label("Generated files", search), status, list, more);
}

function reviewContents(view, plan) {
  const lines = [];
  if (plan.files) {
    const total = (kind) => plan.files.filter((f) => f.change === kind).length;
    const details = [
      count(total("add"), "addition"),
      count(total("update"), "update"),
      count(total("remove"), "removal"),
    ];
    lines.push(el("p", {}, el("strong", {}, view.name), " · " + details.join(" · ")));
    const [before, after] = plan.rename?.split("=") || [];
    const removed = plan.removed.filter((name) => name !== before);
    const added = plan.added.filter((name) => name !== after);
    if (plan.rename) lines.push(el("p", {}, "Rename " + plan.rename.replace("=", " to ")));
    if (plan.move) lines.push(el("p", {}, "Move " + plan.move.replace("=", " to ")));
    if (removed.length)
      lines.push(
        el(
          "p",
          { class: "go-warning" },
          "Remove " + count(removed.length, "service") + " · " + removed.join(", "),
        ),
      );
    if (added.length)
      lines.push(el("p", {}, "Add " + count(added.length, "service") + " · " + added.join(", ")));
    if (plan.task === "sync")
      lines.push(
        note(
          "Stop writers first. Sync swaps the selected source tree and keeps its previous version for rollback. It leaves databases unchanged.",
        ),
      );
    if (plan.risky)
      lines.push(
        el(
          "p",
          { class: "go-warning" },
          "Check removals, contracts and schema changes. Applying approves this exact source change.",
        ),
      );
    lines.push(plan.files.length ? changes(plan) : note("The generated files already match this manifest."));
  } else {
    lines.push(
      el(
        "p",
        {},
        "Run on " + count(plan.targets.length, "Go service") + " in ",
        el("strong", {}, view.name),
        ".",
      ),
    );
    lines.push(
      el(
        "ul",
        { class: "go-rows" },
        ...plan.targets.map((name, i) =>
          el("li", {}, name, plan.ports ? el("code", {}, "Port " + plan.ports[i].port) : null),
        ),
      ),
    );
    if (plan.steps) lines.push(...plan.steps.map((step) => el("code", {}, step)));
    lines.push(
      note(
        plan.task === "up"
          ? "The launcher binds to 127.0.0.1 using each service’s private settings. Check readiness separately. Stop the group here when finished."
          : "This runs trusted local code on a separate source copy. External services are excluded.",
      ),
    );
  }
  return lines;
}

export function goWorkspace(initial, { request, session }) {
  const editor = $("#editor"),
    main = $("#module"),
    key = "kimepop.go-workspace." + session;
  const call = (body) => request("/go-workspace", body);
  const reload = button("Refresh workspace", "refresh", () => refresh());
  reload.title = "Refresh workspace";
  const query = input(history.state?.serviceQuery || "", {
    placeholder: "Find services",
    "aria-label": "Find services",
    maxlength: 150,
  });
  let view = initial,
    receipt = view.receipt,
    waiting = false,
    timer,
    epoch = 0;
  const titleMap = { commands: "Go workspace", services: "Services", setup: "Workspace setup" };
  function route() {
    const params = new URLSearchParams(location.search);
    if (!params.size || location.search === "?edit" || location.search === "?view=workspace")
      return "commands";
    if (
      params.size === 2 &&
      params.get("view") === "go-workspace" &&
      Object.hasOwn(titleMap, params.get("tab"))
    )
      return params.get("tab");
    return "invalid";
  }
  let tab = route();
  document.body.classList.add("service-workspace", "go-manifest");
  $(".terminal").hidden = true;
  $("#top .tools").replaceChildren(reload);
  function visit(next, replace = false) {
    if (next === tab) {
      editor.scrollTop = 0;
      $("#heading h1").focus();
      return;
    }
    history.replaceState({ ...history.state, top: editor.scrollTop, serviceQuery: query.value }, "");
    history[replace ? "replaceState" : "pushState"](
      { serviceQuery: query.value },
      "",
      "/?view=go-workspace&tab=" + next + location.hash,
    );
    tab = next;
    render();
    editor.scrollTop = 0;
    $("#heading h1").focus({ preventScroll: true });
  }
  function find() {
    visit("services");
    if (query.isConnected) query.focus();
  }
  function explain() {
    visit("setup");
  }
  function navigation(root, close = () => {}) {
    const nav = (title, glyph, target) =>
      asideButton(
        title,
        glyph,
        () => {
          close();
          visit(target);
        },
        tab === target,
      );
    root.replaceChildren(
      el("h3", {}, "Workspace"),
      nav("Commands", "terminal", "commands"),
      nav("Services", "layers", "services"),
      nav("Setup guide", "book", "setup"),
      el(
        "div",
        { class: "workspace-return" },
        button("Project builder", "cube", () => location.assign("/")),
      ),
    );
  }
  function alert(title, detail) {
    const state = workflowState("error", title, detail);
    state.tabIndex = -1;
    main.querySelector(".go-error")?.remove();
    state.classList.add("go-error");
    main.prepend(state);
    state.focus();
  }
  function save(id) {
    try {
      sessionStorage.setItem(key, id);
      return true;
    } catch {
      alert("Command not sent", "Enable tab storage to keep the command receipt available after a reload.");
      return false;
    }
  }
  function forget() {
    try {
      sessionStorage.removeItem(key);
    } catch {}
  }
  function schedule() {
    clearTimeout(timer);
    if (["running", "stopping", "launched"].includes(receipt?.state)) {
      const id = receipt.id;
      timer = setTimeout(() => check(id, true), receipt.state === "launched" ? 5000 : 700);
    }
  }
  async function refresh() {
    if (waiting) return;
    if (active(receipt?.state)) return check(receipt.id);
    reload.disabled = waiting = true;
    reload.setAttribute("aria-busy", "true");
    const controls = main.querySelectorAll("button:enabled");
    for (const control of controls) control.disabled = true;
    main.inert = true;
    const turn = ++epoch;
    try {
      const next = await request("/project");
      if (turn !== epoch) return;
      view = next;
      receipt = view.receipt;
      render();
      schedule();
    } catch (problem) {
      alert("Refresh failed", describeError(problem));
    } finally {
      for (const control of controls) control.disabled = false;
      main.inert = false;
      reload.removeAttribute("aria-busy");
      reload.disabled = waiting = false;
    }
  }
  function received(result) {
    receipt = result;
    if (!active(result.state)) forget();
    render();
    schedule();
  }
  async function check(id, silent = false) {
    clearTimeout(timer);
    const turn = ++epoch;
    try {
      const result = await call({ action: "status", id });
      if (turn !== epoch) return;
      if (result.id !== id) throw Error();
      if (silent && result.state === receipt?.state && result.id === receipt.id) {
        schedule();
        return;
      }
      if (!active(result.state)) {
        const next = await request("/project");
        if (turn !== epoch) return;
        view = next;
      }
      received(result);
    } catch {
      if (turn === epoch) received({ id, state: "unknown" });
    }
  }
  async function send(action, id) {
    if (waiting || !save(id)) return;
    const turn = ++epoch;
    clearTimeout(timer);
    reload.disabled = waiting = true;
    receipt = { state: "sending", id };
    render();
    try {
      const next = await call({ action, id, ...(action === "cancel" ? {} : { confirmed: true }) });
      if (turn !== epoch) return;
      if (next.id !== id) throw Error();
      received(next);
    } catch (problem) {
      if (turn !== epoch) return;
      if (action === "apply" && problem.httpStatus === 422) {
        received({ id, state: "rejected", message: problem.message });
      } else received({ id, state: "unknown" });
    } finally {
      reload.disabled = waiting = false;
    }
  }
  function stop(item, element) {
    const { body, footer, dialog } = frame("Stop local services?", element);
    body.append(
      el("p", {}, "Stop " + count(item.targets.length, "service") + " · " + item.targets.join(", ")),
      note("Active requests may be interrupted. This stops only the group launched by this command."),
    );
    footer.append(
      button(
        "Stop services",
        null,
        () => {
          dialog.close();
          send("stop", item.id);
        },
        "danger",
      ),
    );
  }
  function statusPanel() {
    const item = receipt;
    if (!item || item.state === "cancelled") return null;
    const checkButton = button("Check status", "refresh", () => check(item.id));
    const affected = item.targets?.join(", ") || "";
    switch (item.state) {
      case "sending":
        return workflowState(
          "loading",
          "Sending command",
          "Keep this workspace open while the host receives your request.",
        );
      case "running":
      case "stopping":
        return workflowState(
          "loading",
          item.state === "stopping" ? "Stopping services" : "Running command",
          affected,
          [checkButton],
        );
      case "launched":
        return workflowState(
          "success",
          "Services launched",
          affected + ". Check each service for readiness.",
          [button("Stop services", null, (e) => stop(item, e.currentTarget))],
        );
      case "reviewed":
        return workflowState(
          "unknown",
          "Command not received",
          "The reviewed action is still waiting on this host.",
          [button("Withdraw review", null, () => send("cancel", item.id))],
        );
      case "unknown":
        return workflowState(
          "unknown",
          "Outcome unknown",
          "Check the original receipt before continuing. If the host stopped, inspect the source and processes on this computer.",
          [checkButton],
        );
      case "rejected":
        return workflowState(
          "error",
          "Command declined",
          item.message || "The review is no longer current. Refresh the workspace before continuing.",
        );
      case "failed":
        return workflowState("error", "Command failed", item.message);
      case "stopped":
        return workflowState("success", "Services stopped", affected);
      case "complete":
        return workflowState(
          "success",
          names[item.task][1],
          (affected || view.name) + (item.previous ? ". Previous source · " + item.previous : ""),
        );
      default:
        return workflowState(
          "unknown",
          "Check the host",
          "Reopen this workspace from a trusted local session.",
        );
    }
  }
  async function preview(task, anchor, extra = {}, edit) {
    const frameView = edit || frame(names[task][0], anchor, task === "sync" || task === "create");
    const { dialog, body, footer, cancel } = frameView;
    const args = { action: "review", task, revision: view.revision, ...extra };
    const inputs = Array.from(body.childNodes);
    const title = dialog.getAttribute("aria-label");
    let plan,
      submitted = false;
    const withdraw = () => {
      if (!submitted) call({ action: "cancel", id: plan.id }).catch(() => {});
    };
    if (edit) {
      edit.error.textContent = "";
      edit.submit.disabled = true;
      edit.submit.setAttribute("aria-busy", "true");
      body.inert = true;
    } else body.append(reading());
    try {
      plan = await call(args);
      if (!dialog.open) {
        withdraw();
        return;
      }
      dialog.addEventListener("close", withdraw, { once: true });
      edit?.reviewed(true);
      body.inert = false;
      dialog.setAttribute("aria-label", names[task][0]);
      dialog.querySelector("h2").textContent = names[task][0];
      body.replaceChildren(...reviewContents(view, plan));
      body.scrollTop = 0;
      footer.replaceChildren(cancel);
      if (edit) {
        footer.append(
          button("Edit", null, () => {
            dialog.removeEventListener("close", withdraw);
            withdraw();
            edit.reviewed(false);
            dialog.setAttribute("aria-label", title);
            dialog.querySelector("h2").textContent = title;
            body.replaceChildren(...inputs);
            body.scrollTop = 0;
            footer.replaceChildren(cancel, edit.submit);
            edit.submit.disabled = false;
            edit.submit.removeAttribute("aria-busy");
            body.querySelector(".picker,input")?.focus();
          }),
        );
      }
      if (!plan.files || plan.files.length) {
        footer.append(
          button(
            names[task][0],
            null,
            () => {
              submitted = true;
              dialog.close();
              send("apply", plan.id);
            },
            plan.risky ? "danger" : "primary",
          ),
        );
      }
      cancel.focus({ preventScroll: true });
    } catch (problem) {
      if (!dialog.open) return;
      if (edit) {
        body.inert = false;
        edit.error.textContent = describeError(problem);
        edit.error.focus();
        edit.submit.disabled = false;
        edit.submit.removeAttribute("aria-busy");
      } else body.replaceChildren(workflowState("error", "Review unavailable", describeError(problem)));
    }
  }
  function configure(task, anchor) {
    const up = task === "up";
    const state = frame(up ? "Choose services" : "Move or rename", anchor, !up || view.services.length > 6);
    const { dialog, body, footer } = state;
    const error = el("p", { role: "alert", tabindex: -1 });
    const selected = new Set();
    let mode = "rename",
      reviewed = false;
    const drafts = { rename: { source: "", dest: "" }, move: { source: "", dest: "", moduleName: "" } };
    const submit = button(
      up ? "Review launch" : "Review sync",
      "arrow",
      () => {
        const { source, dest, moduleName } = drafts[mode];
        const extra = up
          ? { services: [...selected] }
          : { [mode]: source + (mode === "move" ? "/" + moduleName : "") + "=" + dest };
        preview(task, anchor, extra, {
          ...state,
          submit,
          error,
          reviewed: (value) => {
            reviewed = value;
          },
        });
      },
      "primary",
    );
    const current = view.services.filter((item) => item.runtime === "go");
    function validate() {
      const { source, dest, moduleName } = drafts[mode];
      error.textContent =
        dest && source === dest
          ? "Choose a different destination."
          : dest && !/^[a-zA-Z][a-zA-Z0-9-]*$/.test(dest)
            ? "Start the service name with a letter. Use letters, digits or hyphens."
            : moduleName && !/^[a-zA-Z][a-zA-Z0-9]*$/.test(moduleName)
              ? "Start the module name with a letter. Use letters or digits."
              : "";
      submit.disabled = up
        ? !selected.size
        : !source || !dest || !!error.textContent || (mode === "move" && !moduleName);
    }
    const choose = (caption, items, value, update) =>
      label(
        caption,
        picker(caption, Object.fromEntries(items.map((k) => [k, k])), value, (v) => {
          update(v);
          validate();
        }),
      );
    function fields() {
      const move = mode === "move";
      const draft = drafts[mode];
      const targets = move ? current : view.services;
      const destination = input(draft.dest, { maxlength: 160 });
      destination.oninput = () => {
        draft.dest = destination.value;
        validate();
      };
      const module = input(draft.moduleName || "", { maxlength: 160 });
      module.oninput = () => {
        draft.moduleName = module.value;
        validate();
      };
      body.replaceChildren(
        note("Edit the manifest first. Records stay in place."),
        label(
          "Change",
          picker("Change", { rename: "Rename service", move: "Move module" }, mode, (value) => {
            if (value !== mode) {
              mode = value;
              fields();
              body.querySelector(".picker").focus();
            }
          }),
        ),
        choose(
          "From service",
          targets.map((s) => s.name),
          draft.source,
          (name) => {
            draft.source = name;
          },
        ),
        ...(move
          ? [
              label("Top-level module", module),
              choose(
                "To service",
                current.map((s) => s.name),
                draft.dest,
                (name) => {
                  draft.dest = name;
                },
              ),
            ]
          : [label("New service name", destination)]),
        error,
      );
      validate();
    }
    if (up) {
      body.append(
        note("Select local Go services. External owners run separately."),
        el(
          "div",
          { class: "domain-checks" },
          ...current.map((s) =>
            checkbox(
              s.name,
              false,
              (on) => {
                if (on) selected.add(s.name);
                else selected.delete(s.name);
                validate();
              },
              true,
            ),
          ),
        ),
        error,
      );
    } else fields();
    validate();
    footer.append(submit);
    guardDialog(
      dialog,
      () => view.name,
      () =>
        !reviewed &&
        (!!selected.size || Object.values(drafts).some((draft) => Object.values(draft).some(Boolean))),
    );
  }
  function directory() {
    const list = el("ul", { class: "go-rows" });
    const feedback = el("p", { role: "status", class: "go-note" });
    async function inspect(member, row) {
      const { body, dialog, footer } = frame(member.name, row, true);
      footer.replaceChildren(button("Done", null, () => dialog.close()));
      body.append(reading());
      try {
        const current = await call({ action: "member", revision: view.revision, name: member.name });
        if (!dialog.open || current.name !== member.name) return;
        const items = (title, values) =>
          el(
            "div",
            {},
            el("h3", {}, title),
            values.length
              ? el("ul", { class: "go-rows" }, ...values.map((item) => el("li", {}, item)))
              : note("None"),
          );
        body.replaceChildren(
          note(labelFor(member)),
          items("Modules", current.modules),
          items("Owns", current.owns),
          items("Requires", current.requires),
        );
      } catch (problem) {
        if (dialog.open)
          body.replaceChildren(workflowState("error", "Service unavailable", describeError(problem)));
      }
    }
    function filter() {
      const term = query.value.trim().toLowerCase();
      const members = view.services.filter((s) => s.name.toLowerCase().includes(term));
      list.replaceChildren(
        ...members.map((s) => {
          const open = trigger("View " + s.name, (e) => inspect(s, e.currentTarget));
          open.querySelector("span").textContent = "View";
          return el(
            "li",
            {},
            el("div", {}, el("strong", {}, s.name), note(labelFor(s))),
            el("span", { class: "go-count" }, count(s.modules, "module")),
            open,
          );
        }),
      );
      feedback.hidden = !!members.length;
      feedback.textContent = view.services.length
        ? "No matching services."
        : "Create a workspace to inspect its services.";
    }
    filter();
    query.oninput = filter;
    query.onkeydown = (event) => {
      if (!event.isComposing && event.key === "Enter") {
        event.preventDefault();
        list.querySelector("button")?.click();
      }
    };
    return panel(
      "Service directory",
      "layers",
      view.services.length ? query : null,
      el("div", {}, list, feedback),
      view.services.length,
    );
  }
  function commands() {
    const list = el("ul", { class: "go-rows go-command-list" });
    const item = (caption, hint, text, fn, more = null) => {
      const run = button(text, "forward", (e) => fn(e.currentTarget));
      list.append(
        el(
          "li",
          {},
          el("div", {}, el("strong", {}, caption), note(hint)),
          el("div", { class: "go-actions" }, more, run),
        ),
      );
    };
    if (!view.installed)
      item(
        "Create from manifest",
        "Generate a new folder named " + view.name + ". Existing folders stay untouched.",
        "Review creation",
        (target) => preview("create", target),
      );
    else {
      item(
        "Synchronize",
        "Compare the saved manifest with the current source.",
        "Review sync",
        (target) => preview("sync", target),
        button("Move or rename", null, (e) => configure("sync", e.currentTarget)),
      );
      if (view.services.some((s) => s.runtime === "go")) {
        item("Build", "Compile every Go service on a local copy.", "Review build", (target) =>
          preview("build", target),
        );
        item(
          "Verify",
          "Check the gateway, build, run vet and test for data races.",
          "Review verification",
          (target) => preview("verify", target),
        );
        if (view.canLaunch)
          item(
            "Launch locally",
            "Start selected services with their own private settings.",
            "Choose services",
            (target) => configure("up", target),
          );
        else
          item(
            "Local launch",
            "Add a settings directory to your private profile to enable launch.",
            "Setup guide",
            explain,
          );
      }
    }
    const goTo = view.installed
      ? button(count(view.services.length, "service"), "layers", () => visit("services"))
      : null;
    return panel("Commands", "terminal", goTo, list);
  }
  function render() {
    const heading = titleMap[tab] || "Workspace link unavailable";
    document.title = heading + " · " + view.name + " · Kimepop";
    $("#heading").replaceChildren(
      el(
        "div",
        {},
        el("h1", { tabindex: -1 }, heading),
        el("p", { class: "workspace-caption" }, icon("folder"), view.name),
      ),
    );
    $(".draft-state").textContent = view.configured ? "Workspace open" : "Read only";
    navigation($("#rail"));
    main.replaceChildren();
    if (tab === "invalid") {
      main.append(
        workflowState("error", "Check this workspace link", "The link does not identify an available page.", [
          button("Go to commands", "arrow", () => visit("commands", true)),
        ]),
      );
      return;
    }
    if (tab === "setup") {
      main.append(
        setup(view),
        panel("Keyboard shortcuts", "book", null, el("div", { class: "body" }, keyboardHelp(true))),
      );
      return;
    }
    if (tab === "services") {
      main.append(directory());
      return;
    }
    const status = statusPanel();
    if (status) main.append(status);
    if (receipt?.state === "sending" || active(receipt?.state)) return;
    main.append(view.configured ? commands() : setup(view));
  }
  window.addEventListener("popstate", () => {
    tab = route();
    query.value = history.state?.serviceQuery || "";
    render();
    editor.scrollTop = history.state?.top || 0;
  });
  document.addEventListener("keydown", (event) => {
    if (event.isComposing || event.defaultPrevented || hasDialog()) return;
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      find();
    } else if (isHelpShortcut(event)) {
      event.preventDefault();
      explain();
    } else if (event.key === "Escape" && tab !== "commands") {
      if (document.activeElement === query && query.value) {
        query.value = "";
        query.dispatchEvent(new Event("input"));
      } else visit("commands");
    }
  });
  let last;
  try {
    last = sessionStorage.getItem(key);
  } catch {}
  if (last) {
    receipt = { state: "unknown", id: last };
    check(last);
  } else schedule();
  render();
  return { navigation, find, explain, canLeave: (next) => next() };
}
