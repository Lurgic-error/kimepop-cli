import {
  el,
  button,
  action,
  checkbox,
  input,
  label,
  modal,
  guardDialog,
  notify,
  panel,
  workflowState,
  icon,
} from "./ui.js";

const message = (error) => (error.httpStatus ? error.message : "The local builder did not respond.");
const count = (n, noun) => n + " " + noun + (n === 1 ? "" : "s");
const format = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 16).replace("T", " ") + " UTC";
const note = (text) => el("p", { class: "mk-note" }, text);
const inline = (...nodes) => el("div", { class: "mk-actions" }, ...nodes);
const tag = (text) => el("span", { class: "mk-tag" }, text);
const copy = (description, text) =>
  action("Copy " + description, "copy", async () => {
    try {
      await navigator.clipboard.writeText(text);
      notify("Copied " + description + ".");
    } catch {
      notify("Select the text to copy it.");
    }
  });
function focus(node) {
  if (node?.isConnected) node.focus({ preventScroll: true });
}
function overlay(title, trigger, body, ...actions) {
  focus(trigger);
  const dialog = modal(title, body, el("footer", {}, ...actions));
  dialog.classList.add("mk-dialog");
  dialog.addEventListener("close", () => focus(trigger), { once: true });
  dialog.scrollTop = 0;
  body.scrollTop = 0;
  return dialog;
}

function files(state, trigger, requestImport) {
  const directory = state.folder + (state.edition ? "/revisions/" + state.edition : "/import");
  const body = el(
    "div",
    { class: "body" },
    el("strong", {}, state.edition ? "Revision " + state.edition : "Start with an existing registry"),
    el("div", { class: "mk-file" }, el("code", {}, directory), copy("folder path", directory)),
  );
  if (state.edition) {
    body.append(
      note(
        "Give registry.json to the service operator. They load it through KIMEPOP_API_KEYS and restart each replica.",
      ),
      note(
        "An issued client.json belongs only to its named caller. Deliver it privately, then move it out of this folder.",
      ),
      note("Use the latest registry. Protect older revisions so a retired key cannot be reactivated."),
    );
  } else {
    body.append(
      note(
        "To keep existing keys, place your Go registry.json in this private folder. Only the owner may read or write it.",
      ),
      note(
        "Review the key IDs and permissions before importing. Client files and key values stay on this computer.",
      ),
    );
  }
  const dismiss = button("Close guide", null, () => dialog.close());
  const dialog = overlay(
    "Registry files",
    trigger,
    body,
    dismiss,
    !state.edition
      ? button(
          "Review import",
          "folder",
          () => {
            dialog.close();
            requestImport();
          },
          "primary",
        )
      : null,
  );
}

function permissionList(keys) {
  return el(
    "ul",
    { class: "mk-review" },
    ...keys.map((row) =>
      el(
        "li",
        {},
        el("div", { class: "mk-row" }, el("strong", {}, row.id), tag(row.signed ? "Signed" : "Standard")),
        row.expires ? note("Expires " + format(row.expires)) : null,
        el("div", { class: "mk-tags" }, ...row.permissions.map((grant) => el("code", {}, grant))),
      ),
    ),
  );
}
function selectGrants(grants, selected, update) {
  const filter = input("", {
    type: "search",
    "aria-label": "Filter permissions",
    placeholder: "Filter permissions",
  });
  const picked = el("span", { class: "mk-tag", role: "status" });
  const options = el("div", { class: "mk-options" });
  const empty = el("p", { class: "empty" }, "No permissions match this filter.");
  const choices = grants.map((grant) =>
    checkbox(
      grant,
      selected.has(grant),
      (checked) => {
        if (checked) selected.add(grant);
        else selected.delete(grant);
        show();
        update();
      },
      true,
    ),
  );
  options.append(...choices, empty);
  function show() {
    const query = filter.value.trim().toLowerCase();
    let matches = 0,
      hidden = 0;
    choices.forEach((choice, index) => {
      choice.hidden = !grants[index].toLowerCase().includes(query);
      if (!choice.hidden) matches++;
      else if (selected.has(grants[index])) hidden++;
    });
    empty.hidden = !!matches;
    picked.textContent = selected.size + " selected" + (hidden ? " · " + hidden + " hidden" : "");
  }
  filter.addEventListener("input", show);
  show();
  return el(
    "div",
    { role: "group", "aria-label": "Permissions", class: "mk-grants" },
    el("div", { class: "mk-row" }, el("strong", {}, "Permissions"), picked),
    filter,
    options,
  );
}

// The two views share a dialog and keep the original form nodes intact.
function editor(view, change, trigger, review, commit, signal) {
  const issue = change.operation === "issue",
    importing = change.operation === "import";
  const dialogTitle = issue ? "Issue API key" : importing ? "Import API keys" : "Revoke API key";
  const selected = new Set((change.permissions || []).filter((p) => view.grants.includes(p)));
  let signed = change.signed ?? true,
    current,
    waiting = false,
    reviewed = false;
  const key = input(issue ? change.id || "" : "", {
    maxlength: 64,
    placeholder: "reporter",
    "aria-label": "Key ID",
  });
  const minutes = input(change.minutes ?? "1440", {
    type: "number",
    min: 1,
    max: 525600,
    step: 1,
    "aria-label": "Lifetime in minutes",
  });
  const invalid = el("div", { class: "mk-error", role: "alert", id: "mk-error" });
  function clear() {
    invalid.replaceChildren();
    for (const control of [key, minutes]) {
      control.removeAttribute("aria-invalid");
      control.removeAttribute("aria-describedby");
    }
  }
  function warn(text, control) {
    invalid.replaceChildren(el("span", {}, text));
    if (control) {
      control.setAttribute("aria-invalid", "true");
      control.setAttribute("aria-describedby", "mk-error");
      control.focus();
    }
    invalid.scrollIntoView({ block: "nearest" });
  }
  const body = el("div", { class: "body" });
  const content = el("div", { class: "stack" });
  const preview = el("div", { class: "stack" });
  const pending = el("p", { role: "status", class: "mk-note" });
  if (issue) {
    content.append(
      el("div", { class: "mk-inputs" }, label("Key ID", key), label("Lifetime in minutes", minutes)),
      checkbox(
        "Require signed requests",
        signed,
        (checked) => {
          signed = checked;
          clear();
        },
        true,
      ),
      selectGrants(view.grants, selected, clear),
    );
    key.addEventListener("input", clear);
    minutes.addEventListener("input", clear);
  }
  body.append(content, preview, pending, invalid);
  const cancel = button("Cancel", null, () => dialog.close());
  const back = button("Back to edit", null, () => edit());
  const proceed = button("Review key", "arrow", () => validate(), "primary");
  const confirm = button(
    issue ? "Issue 1 key" : importing ? "Import registry" : "Revoke 1 key",
    null,
    () => {
      if (!current || waiting || signal.aborted) return;
      if (!commit(current)) return warn("Allow this tab to remember the review ID to enable status checks.");
      dialog.close();
    },
    !issue && !importing ? "danger" : "primary",
  );
  const dialog = overlay(dialogTitle, trigger, body, cancel, back, proceed, confirm);
  const heading = dialog.querySelector("h2");
  const dirty = () => issue && (!!key.value || minutes.value !== "1440" || !signed || !!selected.size);
  guardDialog(dialog, () => "the API key", dirty);
  signal.addEventListener(
    "abort",
    () => {
      if (dialog.open) dialog.close();
    },
    { once: true },
  );
  dialog.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || ![key, minutes].includes(event.target)) return;
    event.preventDefault();
    validate();
  });
  function update(inReview) {
    reviewed = inReview;
    content.hidden = reviewed || !issue;
    preview.hidden = !reviewed;
    confirm.hidden = !reviewed;
    back.hidden = !issue || !reviewed;
    proceed.hidden = !issue || reviewed;
    pending.textContent = waiting ? "Checking the local registry…" : "";
    proceed.disabled = waiting;
    content.inert = waiting;
    body.scrollTop = 0;
  }
  function edit() {
    current = null;
    clear();
    heading.textContent = dialogTitle;
    dialog.setAttribute("aria-label", dialogTitle);
    update(false);
    key.focus();
  }
  async function validate() {
    if (waiting || reviewed) return;
    clear();
    const data = { ...change };
    if (issue) {
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key.value))
        return warn("Start with a letter. Use up to 64 letters, digits, hyphens or underscores.", key);
      if (
        !Number.isSafeInteger(minutes.valueAsNumber) ||
        minutes.valueAsNumber < 1 ||
        minutes.valueAsNumber > 525600
      )
        return warn("Enter a whole number from 1 to 525,600 minutes.", minutes);
      if (selected.size < 1 || selected.size > 128)
        return warn("Select 1 to 128 permissions.", content.querySelector("[type=search]"));
      Object.assign(data, {
        id: key.value,
        permissions: [...selected],
        minutes: minutes.valueAsNumber,
        signed,
      });
    }
    waiting = true;
    update(false);
    try {
      const result = await review(data);
      if (!dialog.open || signal.aborted) return;
      current = result;
      if (issue) {
        heading.textContent = "Review API key";
        dialog.setAttribute("aria-label", heading.textContent);
      }
      if (importing) {
        confirm.textContent = "Import " + count(result.keys.length, "key");
        confirm.setAttribute("aria-label", confirm.textContent);
      }
      preview.replaceChildren(
        note(
          issue
            ? "One client file and registry revision " +
                result.edition +
                " will be created. The key expires " +
                data.minutes.toLocaleString() +
                " minutes after issue."
            : importing
              ? "Review all " +
                count(result.keys.length, "key") +
                " before creating the first local registry."
              : "Revision " +
                result.edition +
                " will exclude this key. Its client will lose access once the new registry is deployed.",
        ),
        permissionList(result.keys),
        note(
          "Running services keep their current keys until an operator loads the registry and restarts them.",
        ),
      );
    } catch (error) {
      if (dialog.open && !signal.aborted) warn(message(error));
    } finally {
      waiting = false;
      if (dialog.open) {
        update(!!current);
        if (current) focus(issue ? back : cancel);
        else if (invalid.textContent) invalid.scrollIntoView({ block: "nearest" });
      }
    }
  }
  if (issue) edit();
  else validate();
}

function register(view, edit, query, remember) {
  const filter = input(query.filter, {
    type: "search",
    placeholder: "Find API keys",
    "aria-label": "Find API keys",
  });
  const head = el("tr");
  const body = el("tbody");
  const table = el("table", { "aria-label": "Local API keys" }, el("thead", {}, head), body);
  const empty = workflowState("empty", "No matching keys", "Search by key ID or permission.", [
    button("Clear filter", null, () => {
      filter.value = "";
      render();
      filter.focus();
    }),
  ]);
  const columns = [
    ["id", "Key ID", (a, b) => a.id.localeCompare(b.id)],
    ["permissions", "Permissions", (a, b) => a.permissions.length - b.permissions.length],
    ["expires", "Expires", (a, b) => a.expires - b.expires],
  ];
  const titles = columns.map(([column, title]) =>
    el(
      "th",
      { scope: "col" },
      button(
        title,
        "down",
        () => {
          query.desc = query.sort === column && !query.desc;
          query.sort = column;
          render();
        },
        "plain",
      ),
    ),
  );
  head.append(...titles, el("th", { scope: "col" }, "Action"));
  function render() {
    query.filter = filter.value;
    remember();
    const term = filter.value.trim().toLowerCase();
    const sort = columns.find(([key]) => key === query.sort) || columns[0];
    titles.forEach((th, index) => {
      th.setAttribute(
        "aria-sort",
        sort === columns[index] ? (query.desc ? "descending" : "ascending") : "none",
      );
    });
    const matches = view.keys
      .filter((k) => [k.id, ...k.permissions].some((v) => v.toLowerCase().includes(term)))
      .sort((a, b) => (query.desc ? -1 : 1) * (sort[2](a, b) || a.id.localeCompare(b.id)));
    table.hidden = !matches.length;
    empty.hidden = !!matches.length;
    body.replaceChildren(
      ...matches.map((row) => {
        const revoke = button("Revoke", null, (e) =>
          edit({ operation: "revoke", id: row.id }, e.currentTarget),
        );
        revoke.setAttribute("aria-label", "Revoke " + row.id);
        const permissions = button(
          count(row.permissions.length, "permission"),
          "secret",
          (e) => {
            const dialog = overlay(
              "Key permissions",
              e.currentTarget,
              el("div", { class: "body" }, permissionList([row])),
              button("Done", null, () => dialog.close()),
            );
          },
          "plain",
        );
        permissions.setAttribute(
          "aria-label",
          count(row.permissions.length, "permission") + " for " + row.id,
        );
        return el(
          "tr",
          {},
          el(
            "td",
            {},
            el(
              "div",
              { class: "mk-id" },
              el("code", {}, row.id),
              copy("key ID for " + row.id, row.id),
              tag(row.signed ? "Signed" : "Standard"),
            ),
          ),
          el("td", {}, permissions),
          el(
            "td",
            {},
            el("span", { class: "mk-mobile" }, "Expires "),
            format(row.expires),
            row.expires <= Date.now() / 1000 ? tag("Expired") : null,
          ),
          el("td", {}, revoke),
        );
      }),
    );
  }
  filter.addEventListener("input", render);
  render();
  return el("div", { class: "mk-list" }, el("div", { class: "mk-tools" }, filter), table, empty);
}
export async function renderApiKeys(ctx) {
  const { root, workspace, request, signal } = ctx;
  const project = workspace.projectScope;
  const attempt = "kimepop.machineKeys." + project;
  const api = (action, args) => request("/api-keys", { action, ...args }, signal);
  const prior = history.state?.keyList;
  const query =
    prior && prior.project === project ? { ...prior } : { project, filter: "", desc: false, sort: "id" };
  const remember = () => history.replaceState({ ...history.state, keyList: { ...query } }, "");
  let waiting = false,
    pending,
    outcome,
    draft;
  try {
    pending = sessionStorage.getItem(attempt);
  } catch {
    /* A write checks storage before sending. */
  }
  function unresolved(detail) {
    root.replaceChildren(
      workflowState("unknown", "Outcome unknown", detail, [
        button("Check status", "search", () => settle("check")),
      ]),
    );
  }
  function begin(review, change) {
    try {
      sessionStorage.setItem(attempt, review.review);
    } catch {
      return false;
    }
    pending = review.review;
    draft = change.operation === "issue" ? change : null;
    settle("apply");
    return true;
  }
  async function settle(action) {
    if (waiting || !pending || signal.aborted) return;
    waiting = true;
    root.replaceChildren(
      workflowState("loading", action === "apply" ? "Saving local registry…" : "Checking status…"),
    );
    try {
      const result = await api(action, { review: pending });
      if (signal.aborted) return;
      if (!["saved", "rejected"].includes(result.state)) throw Error();
      outcome = result;
      if (outcome.state === "saved") draft = null;
      sessionStorage.removeItem(attempt);
      pending = null;
      await list();
    } catch {
      if (!signal.aborted)
        unresolved(
          "Check the recorded review before continuing. A request that has not started will be cancelled.",
        );
    } finally {
      waiting = false;
    }
  }
  async function list() {
    root.replaceChildren(workflowState("loading", "Opening local registry…"));
    try {
      const view = await api("list");
      if (signal.aborted) return;
      if (view.revision !== workspace.revision) {
        root.replaceChildren(
          workflowState("error", "Service changed", "Reload to check its current permissions.", [
            button("Reload service", null, () => location.reload()),
          ]),
        );
        return;
      }
      function edit(change, trigger) {
        let reviewed;
        editor(
          view,
          change,
          trigger,
          async (data) => {
            const response = await api("review", { revision: view.revision, edition: view.edition, ...data });
            reviewed = data;
            return response;
          },
          (response) => begin(response, reviewed),
          signal,
        );
      }
      const guide = button("Registry files", "folder", () =>
        files(view, guide, () => edit({ operation: "import" }, guide)),
      );
      const create = button(
        "Issue key",
        "plus",
        (e) => edit({ operation: "issue" }, e.currentTarget),
        "primary",
      );
      create.disabled = !view.grants.length;
      const controls = inline(guide, create);
      const content = el("div", { class: "mk-content" });
      if (outcome?.state === "saved") {
        const title = { issue: "API key issued", revoke: "API key revoked", import: "API keys imported" }[
          outcome.operation
        ];
        const file = view.folder + "/revisions/" + outcome.edition;
        content.append(
          workflowState(
            "success",
            title,
            (outcome.id ? outcome.id + " · " : "") +
              "Revision " +
              outcome.edition +
              " is ready for the service operator. Running services are unchanged.",
            [
              button("Copy folder path", "copy", async () => {
                try {
                  await navigator.clipboard.writeText(file);
                  notify("Copied folder path.");
                } catch {
                  notify("Open Registry files for the folder path.");
                }
              }),
            ],
          ),
        );
      } else if (outcome?.state === "rejected") {
        content.append(
          workflowState(
            "error",
            "No change saved",
            "Check the current registry and review your changes again.",
            draft ? [button("Edit key", "pen", (e) => edit(draft, e.currentTarget))] : [],
          ),
        );
      }
      if (!view.grants.length)
        content.append(note("Generate a business module with permission-protected routes to issue a key."));
      if (view.canImport)
        content.append(
          workflowState(
            "empty",
            "Registry available",
            "Review the private import file before issuing new keys.",
            [button("Review import", "folder", (e) => edit({ operation: "import" }, e.currentTarget))],
          ),
        );
      if (!view.keys.length)
        content.append(
          workflowState(
            "empty",
            "No API keys yet",
            "Give a service access to specific routes. Import existing keys through Registry files or issue a new key.",
          ),
        );
      else content.append(register(view, edit, query, remember));
      const container = panel("Local registry", "secret", controls, content, view.keys.length);
      container.classList.add("mk-panel");
      root.replaceChildren(
        container,
        note("Registry changes take effect after you load the new file and restart the service."),
      );
    } catch (error) {
      if (!signal.aborted)
        root.replaceChildren(
          workflowState("error", "Could not open API keys", message(error), [
            button("Refresh registry", null, list),
          ]),
        );
    }
  }
  if (pending) unresolved("Check the saved review. A request that has not started will be cancelled.");
  else await list();
}
