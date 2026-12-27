import { action, button, el, icon, modal, workflowState } from "./ui.js";

const tasks = {
  generate: "Regenerate modules",
  "regenerate-module": "Regenerate module",
  fmt: "Format specifications",
  "spec-migrate": "Add specification versions",
  docs: "Refresh Go documentation",
  upgrade: "Upgrade framework",
  "add-iam": "Add IAM",
  "import-node": "Import Node.js modules",
  "upgrade-iam": "Upgrade IAM",
  "restore-source": "Restore source",
  regenerate: "Regenerate services",
  "move-module": "Move module",
  "rollback-module": "Restore module",
  architecture: "Save architecture",
  service: "Create service",
  standalone: "Create IAM service",
  embedded: "Add IAM module",
  sync: "Update ownership",
};
const states = { saved: "Saved", unconfirmed: "Outcome unknown", rejected: "Rejected" };
const stamp = (time) => new Date(time).toLocaleString();
const badge = (item) =>
  el("span", { class: "link-chip" + (item.state === "saved" ? " enabled" : "") }, states[item.state]);
const title = (text, control) => el("div", { class: "save-heading" }, el("h3", {}, text), control);
const note = (text) => el("p", {}, text);
const metric = (key, value) => el("div", {}, el("dt", {}, key), el("dd", {}, String(value)));
const count = (r) => r.add + r.update + r.remove;
const row = (...children) => el("div", { class: "save-row" }, ...children);
function identity(id) {
  const feedback = el("p", { role: "status" });
  const copy = action("Copy save ID", "copy", async () => {
    try {
      await navigator.clipboard.writeText(id);
      feedback.textContent = "Save ID copied.";
    } catch {
      feedback.textContent = "Select and copy the save ID shown here.";
    }
  });
  return [
    el("div", { class: "save-identity" }, el("span", {}, "Save ID"), el("code", {}, id), copy),
    feedback,
  ];
}

// Always read the original folder through its current trusted session.
// The only recovery destination is a new copy outside the selected project.
export function sourceHistory(trigger, request, name, workspace = false) {
  if (!trigger.isConnected) return;
  const body = el("div", { class: "body" });
  const dialog = modal("Source history", body);
  dialog.classList.add("link-studio", "source-history");
  let pending,
    entries = [],
    before,
    focused,
    position = 0;
  const leave = () => dialog.close();
  window.addEventListener("popstate", leave);
  dialog.addEventListener(
    "close",
    () => {
      pending?.abort();
      window.removeEventListener("popstate", leave);
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    },
    { once: true },
  );

  async function read(input, target) {
    pending?.abort();
    const current = (pending = new AbortController());
    function active() {
      return dialog.open && trigger.isConnected && current === pending;
    }
    const item = input.id && entries.find((r) => r.id === input.id);
    const back = () => showList(focused);
    const heading = item ? name + " · " + tasks[item.kind] + " · Save ID " + item.id : name;
    const recovery = item || input.before ? button("Back to saves", "undo", back) : null;
    const waiting = workflowState("loading", item ? "Comparing files…" : "Reading save history…", heading);
    body.replaceChildren(waiting);
    if (recovery) body.append(row(recovery));
    const scroller = dialog.scrollHeight > dialog.clientHeight ? dialog : body;
    scroller.scrollTop = 0;
    try {
      const result = await request("/source/history", input, current.signal);
      if (!active()) return;
      if (input.id) {
        if (!item || !result.item || !Object.hasOwn(states, result.item.state) ||
            ["id", "kind", "time", "add", "update", "remove"].some(key => item[key] !== result.item[key]) ||
            (item.state !== "unconfirmed" && result.item.state !== item.state)) throw Error();
        // A pending save can finish while its details are open. Keep its
        // checked outcome on return without changing list position or focus.
        item.state = result.item.state;
        if (input.page === undefined) showDetail(result, target);
        else showComparison(result, input.page);
      } else {
        const next = input.before ? entries.length : 0;
        entries = input.before ? [...entries, ...result.items] : result.items;
        before = result.before;
        showList(input.before ? entries[next]?.id : null);
      }
    } catch (error) {
      if (!active()) return;
      const retry = button(item ? "Check status" : "Try again", "refresh", () => read(input));
      const selected = item && !error.httpStatus ? heading + ". " : "";
      body.replaceChildren(
        workflowState(
          "error",
          "History unavailable",
          selected +
            "Check the selected folder and private console storage. This check leaves your files and edits unchanged.",
          recovery ? [recovery, retry] : [retry],
        ),
      );
      retry.focus({ preventScroll: true });
    }
  }

  function showList(restore) {
    pending?.abort();
    pending = undefined;
    const refresh = button("Refresh history", "refresh", () => read({}));
    body.replaceChildren(
      row(
        title(name, refresh),
        note(
          workspace
            ? "Reviewed workspace saves on this computer. Open a service to see its own saves."
            : "Reviewed saves for this folder on this computer. CLI runs and archive downloads are separate.",
        ),
      ),
    );
    if (!entries.length) {
      body.append(
        workflowState("empty", "No source saves yet", "Your first reviewed save will appear here."),
      );
      refresh.focus({ preventScroll: true });
      return;
    }
    let focus;
    for (const item of entries) {
      const n = count(item);
      const trigger = el(
        "button",
        {
          type: "button",
          class: "plain save-entry",
          "aria-label":
            "Inspect source save · " +
            tasks[item.kind] +
            " · " +
            states[item.state] +
            " · " +
            stamp(item.time) +
            " · " +
            item.id,
          onclick: () => {
            focused = item.id;
            position = body.scrollTop || dialog.scrollTop;
            read({ id: item.id });
          },
        },
        el(
          "span",
          { class: "save-summary" },
          el("span", { class: "save-heading" }, el("strong", {}, tasks[item.kind]), badge(item)),
          el("span", { class: "link-note" }, stamp(item.time) + " · " + n + (n === 1 ? " file" : " files")),
        ),
        icon("forward"),
      );
      body.append(trigger);
      if (restore === item.id) focus = trigger;
    }
    if (before) body.append(row(button("Show older saves", "down", () => read({ before }))));
    if (restore === focused && focus) {
      (dialog.scrollHeight > dialog.clientHeight ? dialog : body).scrollTop = position;
      focus.focus({ preventScroll: true });
    } else (focus || refresh).focus();
  }

  function showComparison(result, page) {
    const { item, checkedAt, comparison } = result;
    const { rows, total } = comparison;
    if (total !== count(item) || rows.length !== Math.min(12, total - page * 12) || !rows.length) throw Error();
    const back = button("Back to save", "undo", () =>
      item.state === "unconfirmed" ? read({ id: item.id }, "compare") : showDetail(result, "compare"));
    const select = (page) => read({ id: item.id, page });
    const status = { previous: "Matches original", reviewed: "Matches review", changed: "Other changes", unknown: "Unavailable" };
    const action = { add: "Add", update: "Update", remove: "Remove" };
    const backup = { none: "No original", verified: "Verified", unverified: "Unverified" };
    const shape = ({ fields, indexed }) =>
      fields + (fields === 1 ? " field" : " fields") + " · " + indexed + " indexed";
    body.replaceChildren(
      row(el("div", { class: "save-options" }, back, button("Check status", "refresh", () => select(page)))),
      row(
        title("Compare files", badge(item)),
        note(name + " · " + tasks[item.kind] + " · " + stamp(item.time)),
        ...identity(item.id),
        note("Files " + rows[0].number + "–" + rows.at(-1).number + " of " + total + " · Checked " + stamp(checkedAt)),
        note("Files follow the saved review order. Names and source stay private. Only public definitions show field counts and explicit field indexes."),
      ),
    );
    rows.forEach(({ number, action: change, current, backup: copy, definition }, i) => {
      if (number !== page * 12 + i + 1 || !action[change] || !status[current] || !backup[copy]) throw Error();
      const facts = el("dl", { class: "version-values" });
      if (definition) {
        facts.append(metric("Original", shape(definition.previous)), metric("Reviewed", shape(definition.reviewed)),
          metric("Current", shape(definition.current)));
      } else {
        facts.append(metric("Original", change === "add" ? "Absent" : "Present"),
          metric("Reviewed", change === "remove" ? "Absent" : "Present"));
      }
      facts.append(metric("Original backup", backup[copy]));
      body.append(row(
        title("File " + number + " · " + action[change], el("span", { class: "link-chip" }, status[current])),
        facts,
      ));
    });
    if (total > 12)
      body.append(row(el("div", { class: "save-options" },
        page ? button("Previous files", "undo", () => select(page - 1)) : null,
        rows.at(-1).number < total ? button("Next files", "forward", () => select(page + 1)) : null,
      )));
    back.focus({ preventScroll: true });
  }

  function showDetail({ item, source, backup, checkedAt, recovery }, target) {
    const back = button("Back to saves", "undo", () => showList(item.id));
    const check = button("Check status", "refresh", () => read({ id: item.id }));
    const compare = button("Compare files", "layers", () => read({ id: item.id, page: 0 }), "small");
    const expected = item.update + item.remove;
    const good = backup?.manifest && backup.verified === expected;
    const state =
      item.state === "unconfirmed"
        ? "The host did not confirm this save. Compare the files before making another change."
        : item.state === "rejected"
          ? "The host verified that the original source was preserved."
          : null;
    const guidance =
      recovery?.state === "copied"
        ? "Check the separate copy before making any further changes."
        : item.state === "unconfirmed" && source?.saved > 0 && source.previous > 0
        ? "Partial change detected. Keep a copy of the current files before any recovery. If this is the latest save, recover a separate copy before reviewing more changes."
        : source?.changed || (item.state === "saved" && source?.previous)
          ? "Preserve later edits before restoring any files."
          : null;
    body.replaceChildren(
      row(el("div", { class: "save-options" }, back, check)),
      row(
        title(tasks[item.kind], badge(item)),
        note(name + " · " + stamp(item.time)),
        state ? note(state) : null,
        el(
          "dl",
          {},
          metric("Planned additions", item.add),
          metric("Updates", item.update),
          metric("Removals", item.remove),
        ),
        ...identity(item.id),
      ),
      row(
        title("File comparison", count(item) ? compare : null),
        note("Checked " + stamp(checkedAt) + " · Reviewed paths only"),
        source
          ? el(
              "dl",
              {},
              metric("Match reviewed files", source.saved),
              metric("Match previous files", source.previous),
              metric("Other changes", source.changed),
            )
          : note("Source unavailable. Check the folder and its permissions."),
        guidance ? note(guidance) : null,
      ),
      row(
        el("h3", {}, good ? "Backup verified" : "Check the backup"),
        backup
          ? note(
              backup.verified +
                " of " +
                expected +
                " originals match. " +
                (backup.manifest
                  ? "The added file list matches."
                  : "The added file list is missing or changed."),
            )
          : note("The original files could not be checked."),
        note(
          good
            ? "Use the save ID to find the backup in .kimepop/.gui-backups. Compare the originals and added.json with a separate copy before restoring."
            : "Use a trusted copy or version control to reconcile these files before restoring.",
        ),
        note("This check never writes source or restores database records."),
      ),
    );
    const verified = good && item.state === "unconfirmed" && source && !source.changed;
    if (recovery && (verified || ["copied", "choosing", "unknown", "unavailable"].includes(recovery.state))) {
      const panel = row();
      body.append(panel);
      recoveryCopy(panel, name, item, recovery, request, pending.signal, () => read({ id: item.id }, "copy"), target === "copy");
      if (target === "copy") return;
    } else if (verified) {
      body.append(row(
        el("h3", {}, "Recover a separate copy"),
        note("From this folder, run the Node CLI command below. Choose a new folder outside the project."),
        el("code", { class: "save-command" }, "kimepop recover-source " + item.id + " ../recovered"),
        note("The copy uses the previous version of each reviewed file. Check other edits and restore private settings separately. The original stays unchanged."),
      ));
    }
    if (target === "compare" && compare.isConnected) compare.focus();
    else back.focus({ preventScroll: true });
  }
  read({});
}

function recoveryCopy(panel, name, item, status, request, signal, refresh, restore) {
  const { id } = item;
  const active = () => !signal.aborted && panel.closest("dialog")?.open;
  const check = button("Check copy status", "refresh", refresh);
  const review = button("Review recovery", "undo", () => send("review"), "small");
  const heading = "Recover a separate copy";
  const location = attempt => el("code", { class: "save-command" }, "Kimepop-" + attempt + "/source");
  const describe = text => el("p", { role: "status" }, text);
  const info = {
    review: "Checking the latest save and its backup…",
    publish: "Choose a parent folder on this computer. Keep this window open while the copy is created.",
    verify: "Select the same parent folder to compare the recovered files.",
    cancel: "Closing the review…",
  };
  function result(data, focus) {
    const { state, attempt } = data;
    if (state === "copied") {
      panel.replaceChildren(title("Recovery copy created"),
        describe(fileCount(data.files) + " in the folder you chose. The original save is still unconfirmed."),
        location(attempt), note("Open this copy as a project. Restore private settings separately."));
    } else if (state === "unknown") {
      const verify = button("Verify copy", "search", () => send("verify", attempt), "small");
      const help = data.verification === "mismatch"
        ? "The selected folder did not match the recovery copy. Check its location and files before verifying again."
        : data.verification === "cancelled"
          ? "Verification cancelled. Select the original parent folder when you are ready."
          : "Select the same parent folder. Kimepop will compare every file without creating another copy.";
      panel.replaceChildren(title("Outcome unknown", verify), location(attempt),
        describe(help));
    } else if (state === "checking" || state === "choosing" || state === "unavailable") {
      const waiting = state === "choosing";
      panel.replaceChildren(title(waiting ? "Choosing a folder" : "Outcome unknown", check),
        describe(waiting ? "Finish choosing the folder, then check the copy status."
          : "Check the copy status before taking another action. This check leaves your files unchanged."));
    } else {
      const message = state === "cancelled" ? "Folder selection cancelled. No copy was created."
        : state === "rejected" ? "Copy stopped. Check the latest save, the backup and your folder permissions before reviewing again."
        : "Review the previous versions of the affected files. The current project stays unchanged.";
      panel.replaceChildren(title(heading, review), describe(message));
    }
    if (focus) {
      const target = panel.querySelector("button") || panel;
      if (target === panel) target.tabIndex = -1;
      target.focus();
    }
  }
  function fileCount(n) {
    return n + (n === 1 ? " file" : " files");
  }
  function confirm(data) {
    panel.replaceChildren(title(heading), describe("Review the file count and choose where to create the copy."));
    const cancel = button("Cancel", null, () => box.close());
    const choose = button("Choose folder and copy", "folder", () => box.close("copy"), "primary");
    const box = modal(heading, el("div", { class: "body" },
      el("strong", {}, name + " · " + tasks[item.kind]),
      el("p", {}, "Save ID ", el("code", {}, id)),
      note("Create " + fileCount(data.files) + " in a new folder. The copy reverses changes to " +
        fileCount(data.reviewed) + " from this save and keeps other source edits."),
      note("Choose a private folder outside the project. Your original files, drafts and database stay unchanged. Restore local settings separately.")),
      el("footer", {}, cancel, choose));
    box.classList.add("recovery-review");
    const exit = () => box.close();
    signal.addEventListener("abort", exit, { once: true });
    box.addEventListener("close", () => {
      signal.removeEventListener("abort", exit);
      if (active()) send(box.returnValue === "copy" ? "publish" : "cancel", data.attempt);
    }, { once: true });
    cancel.focus({ preventScroll: true });
  }
  async function send(action, attempt) {
    if (!active() || panel.getAttribute("aria-busy") === "true") return;
    panel.setAttribute("aria-busy", "true");
    panel.replaceChildren(title(heading), describe(info[action]));
    try {
      const data = await request("/source/recovery", { action, id, ...(attempt && { attempt }) }, signal);
      if (!active()) return;
      if (attempt && data.attempt !== attempt) throw Error();
      if (action === "review" && data.state === "ready" && data.reviewed === count(item)) confirm(data);
      else result(data, true);
    } catch {
      if (!active()) return;
      if (action === "publish" || action === "verify") result({ state: "checking" }, true);
      else {
        panel.replaceChildren(title("Check the latest save", check),
          describe("Review the current files and verified backup in the original project. No copy was requested."));
        check.focus();
      }
    } finally {
      panel.removeAttribute("aria-busy");
    }
  }
  result(status, restore);
}
