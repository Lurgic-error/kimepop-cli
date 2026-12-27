import { el, checkbox, panel, input, label, modal, button, action, icon, workflowState } from "./ui.js";

const attemptKey = (ctx) => "kimepop.oidcInstall." + ctx.workspace.projectScope;
export function providerPending(ctx) {
  try {
    const id = sessionStorage.getItem(attemptKey(ctx));
    return id && /^[0-9a-f]{64}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

export function providerGuide(ctx) {
  const { design, go, request, signal, workspace } = ctx;
  const trigger = document.activeElement;
  let pending = providerPending(ctx);
  const note = (text) => el("p", { class: "adm-note" }, text);
  const launcher = design.runtime === "go" ? "kimepop-go" : "kimepop";
  function step(mode, title, hint) {
    const command = launcher + " oidc-profile --" + mode;
    const copy = action("Copy " + mode + " command", "copy", async () => {
      try {
        await navigator.clipboard.writeText(command);
        feedback.textContent = "Command copied.";
      } catch {
        if (!output.isConnected) return;
        output.focus();
        const range = document.createRange();
        range.selectNodeContents(output);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        feedback.textContent = "Command selected. Copy the selection using your keyboard.";
      }
    });
    const output = el("code", { tabIndex: -1 }, command);
    const feedback = el("p", { role: "status", class: "adm-note" });
    return el(
      "li",
      {},
      el("strong", {}, title),
      el("div", { class: "oidc-command" }, output, copy),
      feedback,
      note(hint),
    );
  }
  const body = el(
    "div",
    { class: "body", role: "region", "aria-label": "Provider settings for " + design.name, tabindex: 0 },
    el("strong", {}, design.name + " · " + (design.runtime === "go" ? "Go enterprise" : "Node.js")),
    note("Run these commands in this service’s folder."),
    el(
      "ol",
      {},
      step(
        "template",
        "Get the template",
        (design.runtime === "go" ? "Install the matching Node.js CLI alongside kimepop-go. " : "") +
          "Register a confidential client with your provider. Fill in the template in a secret manager.",
      ),
      step(
        "install",
        "Install a private profile",
        "Keep the JSON in a secret manager. Pipe it to the install command on the host. To review before installation, use the private pending folder described below.",
      ),
      step(
        "check",
        "Check the local profile",
        "Launch the console with the same directory. Review the permissions in Environment, then restart the service.",
      ),
    ),
    note(
      design.runtime === "go"
        ? "Go enterprise also requires mutual TLS. Choose Use token to connect after startup."
        : "After startup, choose Use token and enter an access token issued for this API.",
    ),
  );
  const dialog = modal("OpenID Connect", body);
  dialog.className = "adm adm-drawer oidc-guide";
  const footer = el("footer");
  dialog.append(footer);
  const setup = [...body.childNodes];
  const [first, second, last] = body.querySelectorAll("li");
  const feedback = el("div", { class: "oidc-feedback" });
  const alive = () => dialog.open && !signal.aborted;
  const api = (action, data = {}) => request("/oidc-profile", { action, ...data }, signal);
  let waiting = false,
    installed = false;
  const environment = button(
    "Open environment",
    "arrow",
    () => {
      dialog.close();
      go("environment");
    },
    "primary",
  );
  const check = button("Check local profile", "search", () => inspect(true));
  const back = button("Back to setup", null, () => setupView(true));
  const download = button("Download blank template", "download", () => {
    const link = el("a", { download: design.name + "-oidc-template.json" });
    link.href = URL.createObjectURL(
      new Blob([JSON.stringify(blank, null, 2) + "\n"], { type: "application/json" }),
    );
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  });
  let blank;
  first.append(download);
  const stage = el(
    "details",
    {},
    el("summary", {}, "Prepare a profile for review", icon("down")),
    note(
      "Create a private pending folder inside KIMEPOP_GUI_OIDC_DIR, outside your service. Both directories must be accessible only to their owner.",
    ),
    note(
      "For the install command only, set KIMEPOP_GUI_OIDC_DIR to the pending folder. Start the console with the parent directory. Keep credentials out of arguments and source files.",
    ),
  );
  second.append(stage);
  last.append(check, feedback);
  const focus = (node) => {
    node.setAttribute("tabindex", "-1");
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: "nearest" });
  };
  function show(kind, title, detail, ...controls) {
    const panel = workflowState(kind, title, detail);
    body.replaceChildren(panel);
    footer.replaceChildren(...controls);
    focus(panel.querySelector("h3"));
  }
  function unknown() {
    show(
      "unknown",
      "Outcome unknown",
      "Check the original installation for " + design.name + ". This cancels a request that has not started.",
      button("Check status", "search", () => settle("check"), "primary"),
    );
  }
  function clearPending() {
    sessionStorage.removeItem(attemptKey(ctx));
    pending = null;
  }
  async function settle(action) {
    if (waiting || !alive() || !pending) return;
    waiting = true;
    show("loading", action === "check" ? "Checking status…" : "Installing profile…", design.name);
    try {
      const result = await api(action, { review: pending });
      if (!alive() || result.review !== pending) {
        if (alive()) unknown();
        return;
      }
      clearPending();
      if (result.state === "installed") {
        installed = true;
        show(
          "success",
          "Profile installed",
          "Review permissions for " +
            design.name +
            " in Environment before starting the service. The operator can now remove its staged copy.",
          environment,
        );
      } else if (result.state === "withdrawn") {
        show(
          "empty",
          "Installation withdrawn",
          "The request never started. Review the profile to try again.",
          back,
        );
      } else {
        show(
          "error",
          result.state === "expired" ? "Review expired" : "Profile changed",
          "Check the current profile for " + design.name + " before continuing.",
          back,
        );
      }
    } catch (error) {
      if (!alive()) return;
      if (
        action === "apply" &&
        error.httpStatus === 422 &&
        error.message.startsWith("Review the local profile again")
      ) {
        clearPending();
        show(
          "error",
          "Profile changed",
          "Review the current profile and service settings before continuing.",
          back,
        );
      } else unknown();
    } finally {
      waiting = false;
    }
  }
  async function review() {
    if (waiting || !alive() || pending) return;
    waiting = true;
    show("loading", "Checking the staged profile…", design.name);
    try {
      const result = await api("review", { revision: workspace.revision });
      if (!alive()) return;
      const heading = el("h3", {}, "Install a profile for " + design.name + "?");
      const error = el("p", { role: "alert", class: "adm-error" });
      const submit = button(
        "Install profile",
        "check",
        () => {
          if (waiting || pending || !alive()) return;
          try {
            sessionStorage.setItem(attemptKey(ctx), result.review);
          } catch {
            error.textContent = "Allow tab storage to recover interrupted requests before installing.";
            focus(error);
            return;
          }
          pending = result.review;
          settle("apply");
        },
        "primary",
      );
      body.replaceChildren(
        heading,
        note(
          "Install one local profile. This leaves permissions off until you approve them in Environment. It does not contact the provider.",
        ),
        el("strong", {}, oidcSummary(result.permissions)),
        el(
          "ul",
          { class: "oidc-review-list" },
          ...result.permissions.map((p) =>
            el("li", {}, p === humanOnly ? "Require human sign-in (optional)" : choiceLabel(p)),
          ),
        ),
        note("This review expires at " + new Date(result.expires).toLocaleTimeString() + "."),
        error,
      );
      footer.replaceChildren(back, submit);
      focus(heading);
    } catch {
      if (alive())
        show(
          "error",
          "Review unavailable",
          "Check the local profile and reopen the service if its source changed.",
          back,
        );
    } finally {
      waiting = false;
    }
  }
  async function inspect(announce) {
    if (waiting || pending || !alive()) return;
    waiting = true;
    check.disabled = true;
    feedback.replaceChildren(note("Checking local settings…"));
    try {
      const result = await api("inspect");
      if (!alive()) return;
      blank = result.template;
      download.hidden = false;
      const label =
        {
          empty: "No profile installed",
          pending: "Profile ready for review",
          unconfigured: "Operator directory required",
          local: "Profile verified",
          available: "Profile verified",
        }[result.state] || statuses[result.state];
      const detail =
        {
          pending: "This computer has a staged profile for " + design.name + ".",
          unconfigured:
            "Set KIMEPOP_GUI_OIDC_DIR to a private directory outside the project, then restart the console.",
          empty: "Prepare a staged profile or install one from your secret manager.",
          local: "The saved permissions match. The provider has not been contacted.",
          available: "Review permissions in Environment. The provider has not been contacted.",
        }[result.state] || help[result.state];
      const ready = result.state === "pending" && result.revision === workspace.revision;
      const resultView = workflowState(
        ready ? "info" : ["available", "local"].includes(result.state) ? "success" : "empty",
        result.state === "pending" && !ready ? "Service changed" : label,
        result.state === "pending" && !ready ? "Reopen the service before reviewing this profile." : detail,
        ready ? [button("Review staged profile", "secret", review)] : [],
      );
      feedback.replaceChildren(resultView);
    } catch {
      if (alive())
        feedback.replaceChildren(
          workflowState(
            "error",
            "Profile unavailable",
            "Check the service connection, then check the local profile again.",
          ),
        );
    } finally {
      check.disabled = false;
      waiting = false;
      if (announce && alive()) focus(feedback.querySelector("h3"));
    }
  }
  function setupView(refocus = false) {
    body.replaceChildren(...setup);
    footer.replaceChildren(environment);
    download.hidden = !blank;
    inspect(refocus);
  }
  dialog.addEventListener("close", () => {
    if (signal.aborted) return;
    if (pending || installed) ctx.refresh();
    else if (trigger?.isConnected) trigger.focus();
  });
  signal.addEventListener("abort", () => dialog.close(), { once: true });
  if (pending) unknown();
  else setupView();
}

const statuses = {
  available: "Review required",
  local: "Saved",
  changed: "Profile changed",
  invalid: "Check profile",
  missing: "Profile missing",
  conflict: "Settings conflict",
  upgrade: "Upgrade required",
};
const help = {
  invalid:
    "Ask the operator to check the service identity, provider settings and owner-only file permissions.",
  missing:
    "Restore the private profile for this service. The console has blocked startup to prevent switching sign-in methods.",
  conflict:
    "Use a dedicated Node.js consumer or a Go enterprise service on PostgreSQL or SQLite. Remove conflicting identity and tenant settings first.",
  upgrade:
    "Review the generated sign-in code and upgrade this service. Check any custom changes before replacing files.",
  available: "Choose which permissions to accept from provider tokens.",
  changed:
    "The operator changed the profile. Review the new permissions before starting this service. Earlier selections no longer apply.",
  local:
    "Only selected permissions can be accepted. The provider must also grant them to the account or service.",
};

const assignment = "@assigned:";
const humanOnly = "@human-only";
const serviceCount = count => count + (count === 1 ? " service identity" : " service identities");
const isAssignment = (item) => item.startsWith(assignment);
const choiceLabel = (item) => isAssignment(item) ? "Assigned records for " + item.slice(assignment.length) : item;

export function oidcEditor({ source, permissions, selected, machines }, update) {
  const body = el("div", { class: "body" }, el("p", { class: "data-note" }, help[source]));
  const view = panel(
    "OpenID Connect",
    "secret",
    el("span", { class: "oidc-status" }, statuses[source]),
    body,
  );
  view.classList.add("oidc-editor");
  if (!permissions) return { view, patch: () => undefined, validate: () => true };
  // The host provides a count, never the operator's private identifiers.
  // A fresh review starts restricted. Preserve earlier explicit approvals.
  let people;
  const restrict = !selected.length || selected.includes(humanOnly);
  if (machines) {
    const hint = el("p", { class: "data-note", id: "oidc-machine-policy" });
    if (permissions.includes(humanOnly)) {
      const row = checkbox("Require human sign-in", restrict, () => {
        render();
        update();
      }, true);
      people = row.querySelector("input");
      people.setAttribute("aria-describedby", hint.id);
      body.append(row);
    } else {
      hint.textContent = "The operator permits " + serviceCount(machines) +
        ". Upgrade this service to require human sign-in.";
    }
    body.append(hint);
  }
  if (permissions.some(isAssignment)) {
    body.append(el("p", { class: "data-note" },
      "Select an operation for each assigned module. The provider must confirm multifactor sign-in, human access and each record assignment."));
  }

  const count = el("span", { "aria-live": "polite", class: "data-note" });
  const error = el("p", { role: "alert", id: "oidc-error" });
  const empty = el(
    "p",
    { class: "data-note", hidden: "" },
    "No permissions match. Clear the filter to see all permissions.",
  );
  const list = el("div", {
    role: "group",
    "aria-label": "Accepted permissions",
    class: "oidc-list",
    "aria-describedby": "oidc-error",
  });
  const choices = permissions.filter(name => name !== humanOnly).map((name) => {
    const text = choiceLabel(name);
    const cell = checkbox(text, selected.includes(name), () => {
      render();
      update();
    });
    if (isAssignment(name)) cell.classList.add("oidc-assignment");
    cell.append(el("span", {}, text));
    list.append(cell);
    return { cell, name, text, input: cell.querySelector("input") };
  });
  const filter = input("", { maxlength: 129, oninput: render, placeholder: "Search" });
  const checked = () => choices.filter((item) => item.input.checked).map((item) => item.name);
  function problem(values) {
    if (!values) return;
    if (!values.some(item => item !== humanOnly)) return { message: "Choose at least one permission before saving." };
    const missing = values.find((item) => isAssignment(item) &&
      !values.some((op) => op.startsWith(item.slice(assignment.length) + ":")));
    if (!missing) return;
    const name = missing.slice(assignment.length);
    return { name, message: "Select an operation for " + name + " to check assigned records." };
  }
  function explain(issue) {
    error.textContent = issue?.message || "";
    if (issue) list.setAttribute("aria-invalid", "true");
    else list.removeAttribute("aria-invalid");
  }
  function render() {
    if (people) {
      body.querySelector("#oidc-machine-policy").textContent = people.checked
        ? "Block " + serviceCount(machines) + ". People must still sign in with multiple factors."
        : "Allow " + serviceCount(machines) + " approved by the operator, within the selected permissions.";
    }
    const query = filter.value.trim().toLowerCase();
    let matches = 0;
    for (const item of choices) {
      const match = item.text.toLowerCase().includes(query);
      item.cell.hidden = !match;
      if (match) matches++;
    }
    empty.hidden = !!matches;
    list.hidden = !matches;
    const total = checked().length;
    count.textContent =
      total + " of " + choices.length + " selected" + (query ? " · " + matches + " shown" : "");
    if (list.hasAttribute("aria-invalid")) explain(problem(patch()));
  }
  if (choices.length > 6) body.append(label("Filter permissions", filter));
  body.append(count, empty, error);
  view.append(list);
  render();
  function patch() {
    const next = checked();
    if (!next.length && !selected.length && (!people || people.checked === restrict)) return;
    if (people?.checked) next.push(humanOnly);
    return next.length === selected.length && next.every((k) => selected.includes(k)) ? undefined : next;
  }
  function validate() {
    const issue = problem(patch());
    if (!issue) return true;
    filter.value = "";
    render();
    explain(issue);
    (choices.find((item) => issue.name && item.name.startsWith(issue.name + ":")) || choices[0]).input.focus();
    return false;
  }
  return { view, patch, validate };
}

export function oidcReview(service, before, after, line, machines) {
  const removed = before.filter((k) => k !== humanOnly && !after.includes(k));
  const allowed = after.filter((k) => k !== humanOnly && !before.includes(k));
  const rows = [];
  if (machines) rows.push(line("Service identities", (after.includes(humanOnly) ? "Block " : "Allow ") +
    serviceCount(machines) + " on " + service));
  if (removed.length) rows.push(line("Remove " + removed.length + " from " + service, removed.map(choiceLabel).join(", ")));
  if (allowed.length) rows.push(line("Allow " + allowed.length + " for " + service, allowed.map(choiceLabel).join(", ")));
  return rows;
}

export function oidcSummary(choices) {
  const checks = choices.filter(isAssignment).length;
  const count = choices.filter(item => item !== humanOnly).length - checks;
  return count + (count === 1 ? " permission" : " permissions") +
    (checks ? " and " + checks + (checks === 1 ? " assignment check" : " assignment checks") : "");
}
