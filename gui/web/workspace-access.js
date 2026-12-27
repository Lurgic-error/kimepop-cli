import { el, icon, button, checkbox, panel, modal } from "./ui.js";

const labels = {
  available: "Ready to set up",
  needsIssuer: "Waiting",
  ready: "Settings saved",
  blocked: "Unavailable",
  manual: "Managed separately",
};

function confirmSettings({ name, owner, issuer, audience }, trigger, onSave) {
  const first = name === owner;
  const value = (key, text) => el("div", {}, el("dt", {}, key), el("dd", {}, text));
  const save = button(
    "Save sign-in settings",
    null,
    () => {
      if (save.disabled || !dialog.open) return;
      save.disabled = true;
      dialog.close();
      onSave();
    },
    "primary",
  );
  save.disabled = true;
  const trust = checkbox(
    "I trust " + name + " to sign tokens for this workspace.",
    false,
    (checked) => (save.disabled = !checked),
    true,
  );
  const dialog = modal(
    "Set up " + name + "?",
    el(
      "div",
      { class: "body" },
      el(
        "p",
        {},
        first
          ? "Create a private signing key for " +
              name +
              " on this computer. You choose which other services can use it."
          : "Give " +
              name +
              " the local signing key from " +
              owner +
              ". It can then issue tokens that other services in this group accept.",
      ),
      el(
        "dl",
        { class: "workspace-values" },
        value("1 service to update", name),
        value("Token issuer", issuer),
        value("Audience", audience),
      ),
      el(
        "p",
        { class: "workspace-note" },
        "Use only for local development. For independent services, use an external identity provider.",
      ),
      trust,
    ),
    el(
      "footer",
      {},
      button("Cancel", null, () => dialog.close()),
      save,
    ),
  );
  dialog.classList.add("domain-form", "workspace-prompt", "access-review");
  dialog.addEventListener("close", () => {
    if (!save.disabled && trigger.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true });
  });
  dialog.querySelector("footer button").focus();
}

// This screen never receives a signing key. Only a non-secret request identity
// is stored, before sending, so a page reload can look up the same attempt.
export function workspaceAccess({ main, editor, session, view, request, current, openService }) {
  const owner = view.services.find((s) => s.identity).name;
  const names = view.services.map((s) => s.name);
  const key = "kimepop.workspace-access." + session;
  const api = (action, data = {}) =>
    request("/workspace-access", { action, revision: view.revision, ...data });
  let pending,
    busy = false;
  const feedback = el("p", { role: "status", class: "workspace-notice", tabindex: -1 });
  const error = el("p", { role: "alert", class: "workspace-error", tabindex: -1 });
  const check = button("Check status", "search", () => lookup(true));
  const refresh = button("Refresh status", "refresh", () => loadList());
  const list = el("div", { class: "service-list access-list" });
  const recovery = el(
    "div",
    { class: "workspace-receipt" },
    feedback,
    el("div", { class: "workspace-actions" }, check),
  );
  const lead = el(
    "p",
    { class: "workspace-note" },
    "Start with ",
    el("strong", {}, owner),
    ". Approve each trusted service before starting it. Use this shared key only on your development computer.",
  );
  const settings = panel("Signing settings", "encrypted", refresh, list);
  main.append(lead, recovery, error, settings);

  function state(isBusy, message = "", problem = "") {
    busy = isBusy;
    list.setAttribute("aria-busy", String(busy));
    // There is no trustworthy current list until this exact change is settled.
    if (pending) list.replaceChildren();
    lead.hidden = settings.hidden = !!pending;
    for (const control of [refresh, ...list.querySelectorAll("button")]) control.disabled = busy;
    feedback.textContent = message;
    error.textContent = problem;
    check.parentElement.hidden = !pending || busy;
    recovery.hidden = !message;
  }
  function row({ name, status, reason }) {
    const first = name === owner;
    const details =
      reason ||
      (status === "ready"
        ? first
          ? "Choose your account policy and create the first administrator."
          : "Start " + owner + " first, then connect IAM in Users & authentication."
        : first
          ? "Issues sign-in tokens for this workspace."
          : "Uses the signing key from " + owner + ".");
    const control =
      status === "needsIssuer"
        ? null
        : status === "available"
          ? button("Set up " + name, null, () => review(name, control), first ? "primary" : "")
          : button(status === "ready" ? "Continue setup" : "Open setup", "arrow", () =>
              openService(name, "setup"),
            );
    if (control) {
      control.dataset.target = name;
      if (status !== "available") control.setAttribute("aria-label", control.textContent + " for " + name);
    }
    return el(
      "div",
      { class: "service-row" },
      el(
        "div",
        { class: "service-summary" },
        el("span", { class: "service-symbol" }, icon(first ? "encrypted" : "server")),
        el(
          "div",
          {},
          el(
            "div",
            { class: "member-title" },
            el("strong", {}, name),
            el("span", { class: "member-state", "data-status": status }, labels[status]),
          ),
          el("p", {}, details),
        ),
      ),
      control && el("div", { class: "member-actions" }, control),
    );
  }
  function focusTarget(name) {
    const target = [...list.querySelectorAll("button")].find((b) => b.dataset.target === name);
    (target || refresh).focus({ preventScroll: true });
    target?.scrollIntoView({ block: "nearest" });
  }
  async function loadList(message = "", target, problem = "") {
    if (busy || pending) return;
    state(true, "Checking signing settings…", problem);
    try {
      const result = await api("list");
      if (!current()) return;
      if (
        result.owner !== owner ||
        result.services.length !== names.length ||
        !names.every((name) =>
          result.services.some((s) => s.name === name && Object.hasOwn(labels, s.status)),
        )
      )
        throw Error();
      const sorted = result.services.sort((a, b) => Number(b.name === owner) - Number(a.name === owner));
      list.replaceChildren(...sorted.map(row));
      state(false, message, problem);
      if (target) focusTarget(target);
    } catch (err) {
      if (!current()) return;
      list.replaceChildren();
      state(
        false,
        message,
        "Could not read signing settings. " +
          (err.httpStatus === 422 ? err.message : "Check the builder connection and refresh status."),
      );
    }
  }
  async function review(name, trigger) {
    if (busy || pending) return;
    state(true, "Preparing review for " + name + "…");
    try {
      const result = await api("review", { name });
      if (!current()) return;
      if (!result.id || result.name !== name || result.owner !== owner || !result.issuer || !result.audience)
        throw Error();
      state(false);
      trigger.focus({ preventScroll: true });
      confirmSettings(result, trigger, () => apply(name, result.id));
    } catch (err) {
      if (!current()) return;
      state(
        false,
        "",
        err.httpStatus === 422 ? err.message : "Could not review settings. Refresh status to try again.",
      );
      error.focus();
    }
  }
  function unresolved(running, focus) {
    state(
      false,
      running
        ? "Saving settings for " + pending.name + ". Check status for the result."
        : "Outcome unknown for " + pending.name + ". Check status before changing any more settings.",
    );
    if (focus) check.focus();
  }
  function finished(result, focus, issue = "") {
    if (!["saved", "newer", "failed"].includes(result?.status)) {
      unresolved(result?.status === "running", focus);
      return;
    }
    const { name } = pending;
    pending = null;
    try {
      sessionStorage.removeItem(key);
    } catch {}
    state(false);
    if (result.status === "failed") {
      loadList(
        "",
        null,
        issue || "Settings for " + name + " were not changed. Refresh status and review again.",
      );
      if (focus) error.focus();
    } else {
      loadList(
        result.status === "saved"
          ? "Sign-in settings saved for " + name + "."
          : "Settings for " + name + " have changed since this request. Review the current settings.",
        focus && name,
      );
    }
  }
  async function lookup(focus) {
    if (busy || !pending) return;
    state(true, "Checking the saved request for " + pending.name + "…");
    try {
      const result = await api("status", pending);
      if (current()) finished(result, focus);
    } catch {
      if (current()) unresolved(false, focus);
    }
  }
  async function apply(name, review) {
    if (busy || pending || !current()) return;
    try {
      pending = { name, revision: view.revision, changeId: crypto.randomUUID() };
      sessionStorage.setItem(key, JSON.stringify(pending));
    } catch {
      pending = null;
      state(false, "", "Allow tab storage to track the result before saving. Settings were not changed.");
      error.focus();
      return;
    }
    state(true, "Saving sign-in settings for " + name + "…");
    try {
      const result = await api("apply", { ...pending, review, confirmed: true });
      if (current()) finished(result, true);
    } catch (err) {
      if (!current()) return;
      if ([403, 409, 422].includes(err.httpStatus)) finished({ status: "failed" }, true, err.message);
      else unresolved(false, true);
    }
  }
  try {
    const saved = JSON.parse(sessionStorage.getItem(key));
    if (
      saved &&
      typeof saved.name === "string" &&
      typeof saved.revision === "string" &&
      typeof saved.changeId === "string"
    )
      pending = { name: saved.name, revision: saved.revision, changeId: saved.changeId };
  } catch {}
  if (pending) lookup(false);
  else {
    if (history.state?.signInTarget) editor.scrollTop = history.state.signInTop || 0;
    loadList("", history.state?.signInTarget);
  }
}
