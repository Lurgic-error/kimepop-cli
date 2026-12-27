import { button, checkbox, el, guardDialog, label, picker, workflowState, modal } from "./ui.js";
import { databases } from "./design.mjs";

// A compatibility report never creates, supersedes or approves a source plan.
export async function upgradeReport(trigger, request, owner, current) {
  const revision = owner.revision,
    name = owner.design.name;
  const body = el(
    "div",
    { class: "body" },
    workflowState(
      "loading",
      "Checking framework compatibility…",
      name + " · Reading saved files on a private copy.",
    ),
  );
  const dialog = modal("Upgrade report", body);
  dialog.classList.add("link-studio", "source-history", "source-review", "go-tools");
  const stop = new AbortController();
  dialog.addEventListener(
    "close",
    () => {
      stop.abort();
      if (trigger.closest("dialog")?.open) trigger.focus();
    },
    { once: true },
  );
  try {
    const result = await request("/source/upgrade-report", { revision }, stop.signal);
    if (!dialog.open) return;
    if (
      !current() ||
      result.revision !== revision ||
      !result.target ||
      !Array.isArray(result.authored) ||
      !Array.isArray(result.changes)
    )
      throw Error("The project changed. Reopen the saved service and check again.");
    const rows = result.authored.map((path) => ({ label: "Local change", path }));
    for (const item of result.changes) {
      const [, action, path] = /^would (create|update|remove) (.+)$/.exec(item) || [];
      if (!path) throw Error("The upgrade report is incomplete. Reopen the service and check again.");
      rows.push({ label: { create: "Add", update: "Update", remove: "Remove" }[action], path });
    }
    body.replaceChildren(
      el(
        "div",
        { class: "save-row stack" },
        el("h3", {}, name),
        el(
          "p",
          {},
          "Saved ",
          el("strong", {}, result.current || "—"),
          " · Available ",
          el("strong", {}, result.target),
        ),
      ),
    );
    if (!rows.length) {
      body.append(
        workflowState(
          "success",
          "No file changes found.",
          "The CLI found no local edits or pending updates.",
        ),
      );
      return;
    }
    fileList(
      body,
      rows,
      result.authored.length + " local · " + result.changes.length + " proposed",
      "Read only. Use Upgrade framework for a final review. Local changes include missing authored files.",
    );
  } catch (error) {
    if (dialog.open)
      body.replaceChildren(
        workflowState("error", "Report unavailable", error.message, [
          button("Back to project tools", null, () => dialog.close()),
        ]),
      );
  }
}

function fileList(body, rows, title, detail) {
  const list = el("ul", { class: "go-tool-list", "aria-label": "Files" });
  const search = el("input", { type: "text", placeholder: "Name or action", "aria-label": "Find files" });
  const status = el("p", { class: "link-note", role: "status" });
  const more = button("Show more files", "plus", () => {
    const start = list.children.length;
    append();
    const first = list.children[start];
    first?.focus({ preventScroll: true });
    first?.scrollIntoView({ block: "start", inline: "nearest" });
  });
  const actions = el("div", { class: "save-row" }, more);
  let visible;
  function append() {
    const start = list.children.length;
    for (const { label, path } of visible.slice(start, start + 60))
      list.append(el("li", { tabindex: -1 }, el("strong", {}, label), el("code", {}, path)));
    actions.hidden = list.children.length >= visible.length;
    status.textContent = visible.length
      ? "Showing " + list.children.length + " of " + visible.length + " entries."
      : "No matching files.";
  }
  function filter() {
    const q = search.value.trim().toLowerCase();
    visible = rows.filter((row) => (row.path + " " + row.label).toLowerCase().includes(q));
    list.replaceChildren();
    append();
  }
  body.append(
    el(
      "div",
      { class: "save-row stack" },
      el("p", {}, el("strong", {}, title)),
      el("label", {}, "Find files", search),
      status,
      detail ? el("p", { class: "link-note" }, detail) : null,
    ),
    list,
    actions,
  );
  search.oninput = filter;
  filter();
}

// Keep an unresolved write tied to its private desktop review even on reload.
// Only the two opaque operation handles are saved, never the folder path.
const pending = "kimepop.go.init.pending.1";
const validId = (value) =>
  typeof value === "string" && /^[0-9a-f]{8}-(?:[a-f0-9]{4}-){3}[0-9a-f]{12}$/.test(value);
const close = (dialog) => dialog.querySelector("header button");
function ready(record) {
  return validId(record?.id) && validId(record?.session) && record.session !== record.id;
}

export function recoverGoInit(request, enter) {
  const raw = sessionStorage.getItem(pending);
  if (!raw) return false;
  let entry;
  try {
    entry = JSON.parse(raw);
  } catch {}
  if (!ready(entry)) {
    modal(
      "Check the project folder",
      el(
        "div",
        { class: "body" },
        workflowState(
          "unknown",
          "Outcome unknown",
          "The local reference is incomplete. Check the selected folder before continuing.",
        ),
      ),
      el(
        "footer",
        {},
        button("I checked the folder", null, (e) => {
          sessionStorage.removeItem(pending);
          e.currentTarget.closest("dialog").close();
        }),
      ),
    );
    return true;
  }
  receipt(entry, request, enter, "status");
  return true;
}

function receipt({ id, session }, request, enter, first) {
  const body = el("div", { class: "body" });
  const dialog = modal("Go project", body);
  dialog.classList.add("go-new");
  let busy = false;
  dialog.oncancel = (e) => {
    if (busy) e.preventDefault();
  };
  const finish = () => {
    try {
      const stored = JSON.parse(sessionStorage.getItem(pending));
      if (stored?.id === id && stored?.session === session) sessionStorage.removeItem(pending);
    } catch {}
  };
  const done = button("Done", null, () => dialog.close());
  const check = button("Check status", "refresh", () => send("status"), "primary");
  async function send(action) {
    if (busy || !dialog.open) return;
    busy = true;
    close(dialog).disabled = true;
    const writing = action === "apply";
    body.replaceChildren(
      workflowState(
        "loading",
        writing
          ? "Creating project…"
          : action === "open"
            ? "Opening project…"
            : action === "cancel"
              ? "Withdrawing review…"
              : "Checking status…",
        writing ? "Only the reviewed files will be created." : "Using the original folder review.",
      ),
    );
    try {
      const result = await request(
        session,
        "/go-init",
        { action, id, ...(writing ? { confirmed: true } : {}) },
        AbortSignal.timeout(60000),
      );
      if (!dialog.open) return;
      if (action === "open") {
        if (!validId(result.session)) throw Error();
        dialog.close();
        enter(result.session);
        return;
      }
      if (result.id !== id) throw Error();
      switch (result.state) {
        case "ready":
          body.replaceChildren(
            workflowState(
              "unknown",
              "Write not received",
              "The host still has this review. Withdraw it to prevent a delayed submission.",
              [button("Withdraw review", null, () => send("cancel")), check],
            ),
          );
          break;
        case "saved":
          finish();
          body.replaceChildren(
            workflowState(
              "success",
              "Go project initialized",
              result.name + " · " + databases[result.database] + " · " + result.count + " files",
              [done, button("Open initialized project", "folder", () => send("open"), "primary")],
            ),
          );
          break;
        case "cancelled":
          finish();
          body.replaceChildren(
            workflowState("success", "Review withdrawn", "No files were created.", [done]),
          );
          break;
        case "rejected":
        case "expired":
          finish();
          body.replaceChildren(workflowState("error", "Project not created", result.message, [done]));
          break;
        case "interrupted":
          body.replaceChildren(
            workflowState("error", "Initialization interrupted", result.message, [
              button("I checked the folder", null, () => {
                finish();
                dialog.close();
              }),
            ]),
          );
          break;
        default:
          throw Error();
      }
    } catch (error) {
      if (action === "open") {
        body.replaceChildren(
          workflowState(
            "error",
            "Project created but not opened",
            "Use Open project to check the original folder.",
            [done],
          ),
        );
      } else {
        const actions = [check];
        if (error.httpStatus === 403)
          actions.push(
            button("I checked the folder", null, () => {
              finish();
              dialog.close();
            }),
          );
        body.replaceChildren(
          workflowState(
            "unknown",
            "Outcome unknown",
            error.httpStatus === 403
              ? "The original host no longer has this review. Inspect the selected folder before continuing."
              : "Check the original attempt before starting another project. No write will be repeated.",
            actions,
          ),
        );
      }
    } finally {
      close(dialog).disabled = false;
      busy = false;
      if (dialog.open) body.querySelector("button")?.focus({ preventScroll: true });
    }
  }
  send(first);
}

export function initializeGo(trigger, request, enter) {
  if (recoverGoInit(request, enter)) return;
  const parent = trigger.closest("dialog");
  const status = el("p", { role: "status" });
  let database = "postgres",
    enterprise = false,
    busy = false,
    committed = false;
  const chooser = picker("Database", databases, database, (value) => {
    database = value;
    validate();
  });
  const edition = checkbox(
    "Enterprise",
    false,
    (checked) => {
      enterprise = checked;
      validate();
    },
    true,
  );
  const choose = button("Choose empty folder…", "folder", select, "primary");
  const body = el(
    "div",
    { class: "body" },
    label("Database", chooser),
    edition,
    status,
    el(
      "p",
      {},
      "The folder name becomes your project name. Start with a letter and use letters, digits or hyphens.",
    ),
    el(
      "p",
      { class: "link-note" },
      "Review the generated files before creating them. Your current project and database stay unchanged.",
    ),
  );
  const form = modal(
    "Initialize Go project",
    body,
    el(
      "footer",
      {},
      button("Cancel", null, () => leave()),
      choose,
    ),
  );
  form.classList.add("go-new");
  const leave = guardDialog(
    form,
    () => "the new Go project",
    () => !committed && !busy && (database !== "postgres" || enterprise),
    () => busy,
  );
  form.addEventListener(
    "close",
    () => {
      if (parent?.open) trigger.focus();
    },
    { once: true },
  );
  function validate(message) {
    const invalid = enterprise && !["sqlite", "postgres"].includes(database);
    choose.disabled = busy || invalid;
    chooser.disabled = busy;
    edition.querySelector("input").disabled = busy;
    close(form).disabled = busy;
    form.querySelector("footer button").disabled = busy;
    status.textContent = invalid ? "Enterprise requires PostgreSQL or SQLite." : message || "";
    status.hidden = !status.textContent;
  }
  validate();
  async function select() {
    if (busy || choose.disabled) return;
    busy = true;
    validate("Choose a folder on this computer. Preparing a preview…");
    let message;
    try {
      const result = await request(
        "",
        "/go-init",
        { action: "preview", database, enterprise },
        AbortSignal.timeout(240000),
      );
      if (result.state === "cancelled") {
        message = "Folder selection cancelled.";
        return;
      }
      if (
        !ready(result) ||
        result.database !== database ||
        result.enterprise !== enterprise ||
        !Array.isArray(result.files) ||
        result.files.length !== result.count ||
        !result.count ||
        result.state !== "ready"
      )
        throw Error("The preview was incomplete. Choose the folder again.");
      review(result);
    } catch (error) {
      message = error.message || "Could not prepare a preview. Check the empty folder and try again.";
    } finally {
      busy = false;
      validate(message);
      if (message) choose.focus();
    }
  }
  function review(entry) {
    const { id, session, name, count, files } = entry;
    const summary = el(
      "div",
      { class: "save-row stack" },
      el("h3", {}, name),
      el("p", {}, databases[database] + (enterprise ? " · Enterprise" : " · Standard")),
    );
    const details = el("div", { class: "body" }, summary);
    const warning = el("p", { role: "alert" });
    const create = button(
      "Create files",
      "check",
      () => {
        try {
          if (sessionStorage.getItem(pending)) throw Error();
          sessionStorage.setItem(pending, JSON.stringify({ id, session }));
        } catch {
          warning.textContent =
            "The browser cannot save the receipt. Check session storage before creating any files.";
          summary.prepend(warning);
          warning.scrollIntoView({ block: "nearest" });
          return;
        }
        committed = true;
        drawer.close();
        form.close();
        parent?.close();
        receipt(entry, request, enter, "apply");
      },
      "primary",
    );
    const drawer = modal(
      "Review Go project",
      details,
      el(
        "footer",
        {},
        button("Back", null, () => drawer.close()),
        create,
      ),
    );
    drawer.classList.add("go-tools", "source-history", "link-studio", "go-new-review");
    fileList(
      details,
      files.map((path) => ({ path, label: "Add" })),
      count + " files",
      "All files will be created in the selected empty folder. Search only filters this list. No database will be opened. Review expires in five minutes.",
    );
    drawer.addEventListener(
      "close",
      async () => {
        if (committed) return;
        choose.disabled = true;
        try {
          await request(session, "/go-init", { id, action: "cancel" }, AbortSignal.timeout(12000));
          validate();
        } catch {
          validate("No files were requested. The unused review will expire.");
        }
        if (form.open) choose.focus();
      },
      { once: true },
    );
  }
}
