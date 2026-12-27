import {
  responsiveChoices,
  el,
  button,
  icon,
  action,
  checkbox,
  input,
  label,
  modal,
  guardDialog,
  notify,
  panel,
  picker,
  downloadFile,
  workflowState,
} from "./ui.js";

const key = (row) => row.module + "." + row.field;
// Give the browser a preferred break at each path boundary. Copying the
// displayed name still yields the exact identifier, including separators.
const pathLabel = (id) =>
  el("code", {}, ...id.split(/(?<=[./])/).flatMap((part, i) => (i ? [el("wbr"), part] : [part])));
const message = (error) =>
  error.httpStatus ? error.message : "The local console did not respond. Check the connection and try again.";
const classes = { suspected: "Needs review", unclassified: "Unclassified" };
const cols = { field: "Field", type: "Type", classification: "Privacy" };
const size = 25;

export async function renderPrivacy(ctx) {
  const { signal, root, workspace } = ctx;
  const revision = workspace.revision;
  const inspect = (input, stop = signal) => ctx.request("/source/privacy", { ...input, revision }, stop);
  async function load() {
    if (signal.aborted) return;
    root.replaceChildren(workflowState("loading", "Reading saved fields…", "Checking declarations only."));
    try {
      const report = await inspect({ action: "inventory" });
      if (signal.aborted) return;
      if (report.revision !== revision || workspace.revision !== revision) throw Error();
      if (
        report.modules.some((name) => {
          const max = report.maxRows?.[name];
          return !Number.isSafeInteger(max) || max < 1 || max > 10000;
        })
      )
        throw Error();
      const launch = report.modules.length
        ? button("Generate test data", "download", () => fixtures(launch, report, inspect, ctx))
        : null;
      const file = report.tools?.length
        ? button("Review a file", "file", () => reviewFile(file, report, inspect, ctx))
        : null;
      const tools = file && launch ? el("div", { class: "privacy-actions" }, file, launch) : file || launch;
      const body = el("div", { class: "privacy-body" });
      const surface = panel("Saved fields", "table", tools, body, report.fields.length);
      surface.classList.add("privacy-report");
      root.replaceChildren(surface);
      if (!report.fields.length) {
        body.append(
          el(
            "p",
            { class: "empty", role: "status" },
            report.hidden
              ? "No public fields to show. Protected declarations stay hidden."
              : "No fields saved yet. Add a module and save the source to populate this list.",
          ),
        );
        return;
      }
      inventory(ctx, report, body);
    } catch (error) {
      if (signal.aborted) return;
      root.replaceChildren(
        workflowState("error", "Privacy inventory unavailable", message(error), [
          button("Retry", "refresh", load),
        ]),
      );
    }
  }
  await load();
}

// Keep list preferences local to one source revision. Never persist selections,
// synthetic data or the contents of an authored field.
function inventory({ workspace, persisted, signal }, report, body) {
  const saved = history.state?.privacy;
  const prefs = saved?.revision === report.revision && saved.project === workspace.projectScope ? saved : {};
  const selected = new Set();
  const search = input(typeof prefs.query === "string" ? prefs.query.slice(0, 128) : "", {
    type: "search",
    maxlength: 128,
    placeholder: "Search fields",
    "aria-label": "Search fields",
  });
  const tabs = el("div", { class: "privacy-tabs", role: "group", "aria-label": "Field review" });
  let page = Number.isSafeInteger(prefs.page) ? prefs.page : 0;
  let sort = Object.hasOwn(cols, prefs.sort) ? prefs.sort : "field",
    desc = prefs.desc === true,
    review = prefs.review === true;
  const all = button("All fields", null, () => filter(false)),
    needs = button("Needs review", null, () => filter(true));
  tabs.append(all, needs);
  responsiveChoices(tabs);
  const context = el("p", { class: "privacy-context", role: "status" });
  const bulk = el("div", { class: "privacy-bulk" });
  const elsewhere = el("span", { role: "status" });
  const status = el("span", { "aria-live": "polite" });
  const clear = button("Clear selection", null, () => {
    selected.clear();
    syncSelection();
    // The narrow layout uses a sort picker in place of the table header.
    (selectPage.getClientRects().length ? selectPage : rows).querySelector("input")?.focus();
  });
  const copyMany = button("", "copy", () => copy(matches.map(key).filter((id) => selected.has(id))));
  bulk.append(elsewhere, copyMany, clear);
  const content = el("div", { class: "privacy-content" });
  const table = el("table", { "aria-label": "Public fields" });
  const rows = el("tbody");
  const selectPage = checkbox("Select visible fields", false, (value) => {
    for (const row of visible) value ? selected.add(key(row)) : selected.delete(key(row));
    syncSelection();
  });
  const headers = el("tr", {}, el("th", { scope: "col" }, selectPage));
  const headings = new Map();
  for (const [name, text] of Object.entries(cols)) {
    const b = button(text, null, () => {
      order(name, sort === name ? !desc : false);
    });
    const th = el("th", { scope: "col" }, b);
    headings.set(name, th);
    headers.append(th);
  }
  table.append(el("thead", {}, headers), rows);
  const sorting = el("div", { class: "privacy-sorting" });
  const previous = button("Previous", null, () => move(-1)),
    next = button("Next", null, () => move(1));
  const pages = el("div", { class: "privacy-paging" }, previous, status, next);
  const note = el(
    "details",
    { class: "privacy-note" },
    el("summary", {}, "How fields are identified", icon("down")),
    el(
      "p",
      {},
      "The CLI flags names and types that may hold personal data. Check the field’s purpose before collecting or sharing values. Unclassified fields can still contain personal data. The report reads saved declarations only. It never reads records.",
    ),
  );
  body.append(
    el("div", { class: "privacy-tools" }, search, tabs),
    sorting,
    context,
    bulk,
    content,
    pages,
    note,
  );
  let matches = [],
    visible = [];
  function filter(mode) {
    if (review === mode) return;
    review = mode;
    apply();
  }
  function apply() {
    page = 0;
    const count = selected.size;
    selected.clear();
    refresh();
    if (count) notify("Selection cleared when the filters changed.");
  }
  function order(name, descending) {
    sort = name;
    desc = descending;
    page = 0;
    refresh();
  }
  function move(delta) {
    page += delta;
    refresh();
    (next.disabled || (delta < 0 && !previous.disabled) ? previous : next).focus();
  }
  async function copy(paths) {
    if (!paths.length) return;
    try {
      await navigator.clipboard.writeText(paths.join("\n"));
      if (!signal.aborted)
        notify(paths.length === 1 ? "Field path copied." : paths.length + " field paths copied.");
    } catch {
      if (!signal.aborted) notify("Could not copy. Select the paths in the list.");
    }
  }
  function syncSelection() {
    const boxes = rows.querySelectorAll("input[type=checkbox]");
    boxes.forEach((b, i) => (b.checked = selected.has(key(visible[i]))));
    const header = selectPage.querySelector("input");
    const n = visible.filter((row) => selected.has(key(row))).length;
    header.checked = !!n && n === visible.length;
    header.indeterminate = !!n && n !== visible.length;
    const offPage = selected.size - n;
    elsewhere.hidden = offPage === 0;
    elsewhere.textContent = offPage ? offPage + " selected on other pages" : "";
    bulk.hidden = !selected.size;
    const copyText = "Copy " + selected.size + (selected.size === 1 ? " path" : " paths");
    copyMany.querySelector("span").textContent = copyText;
    copyMany.setAttribute("aria-label", copyText);
  }
  const values = { field: key, type: (r) => r.type, classification: (r) => classes[r.classification] };
  const collator = new Intl.Collator("en", { numeric: true });
  function refresh() {
    all.setAttribute("aria-pressed", String(!review));
    needs.setAttribute("aria-pressed", String(review));
    const term = search.value.trim().toLowerCase();
    matches = report.fields.filter(
      (r) =>
        (!review || r.classification === "suspected") &&
        (!term || [key(r), r.type, classes[r.classification]].some((k) => k.toLowerCase().includes(term))),
    );
    matches.sort(
      (a, b) =>
        (desc ? -1 : 1) *
        (collator.compare(values[sort](a), values[sort](b)) || collator.compare(key(a), key(b))),
    );
    page = Math.max(0, Math.min(page, Math.ceil(matches.length / size) - 1));
    const first = page * size;
    visible = matches.slice(first, first + size);
    for (const [name, th] of headings) {
      if (name === sort) th.setAttribute("aria-sort", desc ? "descending" : "ascending");
      else th.removeAttribute("aria-sort");
    }
    if (!sorting.firstChild || sorting.dataset.value !== sort + desc) {
      const options = Object.fromEntries(
        Object.entries(cols).flatMap(([name, label]) => [
          [name + "-asc", label + " · A to Z"],
          [name + "-desc", label + " · Z to A"],
        ]),
      );
      const pick = picker("Sort by", options, sort + (desc ? "-desc" : "-asc"), (value) => {
        const [name, direction] = value.split("-");
        order(name, direction === "desc");
        sorting.firstChild.focus();
      });
      sorting.replaceChildren(pick);
      sorting.dataset.value = sort + desc;
    }
    const total = report.fields.length;
    context.textContent =
      matches.length +
      " of " +
      total +
      " public " +
      (total === 1 ? "field" : "fields") +
      " · " +
      report.hidden +
      " hidden" +
      (persisted ? "" : " · Pending edits excluded");
    rows.replaceChildren(
      ...visible.map((row) => {
        const id = key(row);
        const mark = checkbox("Select " + id, selected.has(id), (v) => {
          v ? selected.add(id) : selected.delete(id);
          syncSelection();
        });
        const type = el("span", { class: "privacy-type" }, row.type);
        const decision = el(
          "span",
          { class: "privacy-state " + row.classification },
          classes[row.classification],
        );
        return el(
          "tr",
          {},
          el("td", {}, mark),
          el(
            "td",
            {},
            el(
              "div",
              { class: "privacy-field" },
              pathLabel(id),
              action("Copy " + id, "copy", () => copy([id])),
            ),
            row.exported ? el("small", {}, "Included in CSV export") : null,
          ),
          el("td", { "aria-label": "Type · " + row.type }, type),
          el("td", { "aria-label": "Privacy · " + classes[row.classification] }, decision),
        );
      }),
    );
    if (matches.length) {
      if (table.parentNode !== content) content.replaceChildren(table);
    } else {
      const clear = button("Clear filters", null, () => {
        search.value = "";
        review = false;
        apply();
        search.focus();
      });
      content.replaceChildren(
        el("div", { class: "privacy-no-match" }, el("p", {}, "No matching fields."), clear),
      );
    }
    pages.hidden = matches.length <= size;
    status.textContent = first + 1 + "–" + (first + visible.length) + " of " + matches.length;
    previous.disabled = !page;
    next.disabled = first + size >= matches.length;
    syncSelection();
    history.replaceState(
      {
        ...history.state,
        privacy: {
          revision: report.revision,
          project: workspace.projectScope,
          query: search.value,
          page,
          sort,
          desc,
          review,
        },
      },
      "",
    );
  }
  search.addEventListener("input", apply);
  refresh();
}

function fixtures(trigger, { modules, maxRows }, inspect, ctx) {
  trigger.focus({ preventScroll: true });
  let key = modules[0],
    pending = false;
  const count = input(String(Math.min(5, maxRows[key])), {
    type: "number",
    min: 1,
    step: 1,
    required: "",
    "aria-describedby": "privacy-row-range privacy-row-notice",
  });
  const range = el("p", { id: "privacy-row-range", class: "data-note", "aria-live": "polite" });
  const notice = el("div", { id: "privacy-row-notice", "aria-live": "polite" });
  function clearError() {
    notice.replaceChildren();
    count.removeAttribute("aria-invalid");
  }
  function updateLimit() {
    clearError();
    count.max = String(maxRows[key]);
    range.textContent =
      "Choose 1–" +
      maxRows[key].toLocaleString("en-US") +
      " rows. The 100,000-field limit counts all top-level fields, even those left out of the file.";
  }
  updateLimit();
  const choose = picker("Module", Object.fromEntries(modules.map((m) => [m, m])), key, (k) => {
    key = k;
    updateLimit();
  });
  const submit = button("Download JSON", "download", download, "primary");
  const close = () => dialog.close();
  const cancel = button("Cancel", null, close);
  const controls = el(
    "div",
    { class: "body" },
    el("p", {}, "Create synthetic rows from a saved module. No records will be read or created."),
    label("Module", choose),
    label("Rows", count),
    range,
    notice,
    el(
      "p",
      { class: "data-note" },
      "The JSON includes supported public scalar values only. Table filters and selections do not apply. Maximum file size is 16 MiB.",
    ),
  );
  const dialog = modal("Generate test data", controls, el("footer", {}, cancel, submit));
  dialog.classList.add("privacy-fixtures");
  const controller = new AbortController();
  ctx.signal.addEventListener("abort", close, { once: true });
  dialog.addEventListener(
    "close",
    () => {
      controller.abort();
      ctx.signal.removeEventListener("abort", close);
      if (trigger.isConnected && !ctx.signal.aborted) trigger.focus({ preventScroll: true });
    },
    { once: true },
  );
  count.addEventListener("input", clearError);
  count.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      download();
    }
  });
  async function download() {
    if (pending) return;
    const amount = count.valueAsNumber;
    if (!/^[1-9][0-9]{0,4}$/.test(count.value) || amount > maxRows[key]) {
      notice.replaceChildren(
        el(
          "p",
          { role: "alert" },
          "Enter a whole number from 1 to " + maxRows[key].toLocaleString("en-US") + ".",
        ),
      );
      count.setAttribute("aria-invalid", "true");
      count.focus();
      return;
    }
    pending = submit.disabled = choose.disabled = count.disabled = true;
    notice.replaceChildren(
      el("p", { role: "status" }, "Preparing " + amount + (amount === 1 ? " row…" : " rows…")),
    );
    try {
      const response = await inspect({ action: "fixtures", module: key, count: amount }, controller.signal);
      if (!dialog.open || ctx.signal.aborted) return;
      if (
        response.revision !== ctx.workspace.revision ||
        response.module !== key ||
        !Array.isArray(response.rows) ||
        response.rows.length !== amount
      )
        throw Error();
      // Keep readable formatting where it fits. The console already bounds
      // the entire compact response (including revision and module) to 16 MiB.
      let json = JSON.stringify(response.rows, null, 2) + "\n";
      if (new TextEncoder().encode(json).length > 16 << 20) json = JSON.stringify(response.rows) + "\n";
      downloadFile(key.replaceAll("/", "-") + "-samples.json", "application/json", json);
      close();
      notify("Download requested for " + amount + (amount === 1 ? " sample row." : " sample rows."));
    } catch (error) {
      if (!dialog.open || ctx.signal.aborted) return;
      notice.replaceChildren(el("p", { role: "alert" }, message(error)));
      pending = submit.disabled = choose.disabled = count.disabled = false;
    }
  }
}

const operations = {
  discover: "Find sensitive data",
  register: "Check processing register",
  anonymize: "Count groups",
  release: "Release categories",
  pseudonymize: "Pseudonymize values",
};
const explanations = {
  discover:
    "Find possible emails, phone numbers and credentials. The report shows field names and detector labels only.",
  register:
    "Check that your processing activities cover every module field. The report includes activity codes and field classifications.",
  anonymize: "Count distinct people by one category. Groups below the minimum are left out.",
  release: "Return only categories, once per person. Combinations below the minimum are left out.",
  pseudonymize: "A new key per run links matching values only within this file. Keep the output private.",
};
const choices = (names) => Object.fromEntries(names.map((name) => [name, name]));

function fileContent(file, signal) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const stop = () => reader.abort();
    signal.addEventListener("abort", stop, { once: true });
    reader.onloadend = () => {
      signal.removeEventListener("abort", stop);
      if (reader.error || !reader.result) reject(new Error("Choose the file again."));
      else resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
}

// Local read-only workflow. Keep the file in this dialog and require fresh
// approval whenever the operator changes the input or the report's scope.
function reviewFile(trigger, { revision, tools }, inspect, ctx) {
  trigger.focus({ preventScroll: true });
  let operation = "discover",
    selected,
    subject = "",
    groups = [];
  let file,
    pending,
    report,
    downloaded = false,
    unavailable = false;
  const modulePicker = picker("Module", choices(tools.map((tool) => tool.module)), "", (key) => {
    if (selected?.module === key) return;
    selected = tools.find((tool) => tool.module === key);
    configure();
  });
  const operationPicker = picker("Operation", operations, operation, (value) => {
    if (operation === value) return;
    operation = value;
    configure();
  });
  const intro = el("p");
  const settings = el("div", { class: "privacy-scope" });
  const amount = input("5", {
    type: "number",
    step: 1,
    min: 5,
    max: 10000,
    "aria-label": "Minimum group size",
    oninput: () => changed(),
  });
  const details = el("details", { class: "privacy-note" });
  const pick = el("input", {
    type: "file",
    hidden: "",
    accept: ".json,application/json",
    "aria-label": "JSON file",
    onchange: () => selectFile(pick.files[0]),
  });
  const browse = button("Choose JSON file", "file", () => pick.click());
  const attached = el("div", { class: "privacy-attached" });
  const consent = checkbox("I have approval for this tenant and purpose.", false, () => changed(true), true);
  const approval = consent.querySelector("input");
  const files = el(
    "div",
    { class: "privacy-scope" },
    details,
    pick,
    browse,
    attached,
    el(
      "p",
      { class: "data-note" },
      "One JSON file up to 8 MiB. Runs locally on this file only. No records change.",
    ),
    consent,
  );
  const notice = el("div", { "aria-live": "polite" });
  const submit = button("Run report", null, run, "primary");
  const download = button("Download JSON", "download", save, "primary");
  const cancel = button("Cancel", null, () => dialog.close());
  const done = button("Done", null, () => dialog.close());
  const stop = button("Stop", null, stopRead);
  const body = el(
    "div",
    { class: "body" },
    el("div", { class: "privacy-row" }, label("Module", modulePicker), label("Operation", operationPicker)),
    intro,
    settings,
    files,
    notice,
  );
  const dialog = modal("Review a file", body, el("footer", {}, cancel, done, submit, download, stop));
  dialog.classList.add("privacy-input", "privacy-fixtures");
  const close = () => dialog.close();
  guardDialog(
    dialog,
    () => "the file review",
    () => !downloaded && !!(file || selected || operation !== "discover"),
    () => !!pending,
  );
  ctx.signal.addEventListener("abort", close, { once: true });
  dialog.addEventListener(
    "close",
    () => {
      ctx.signal.removeEventListener("abort", close);
      pending?.abort();
      pick.value = "";
      file = report = undefined;
      if (trigger.isConnected && !ctx.signal.aborted) trigger.focus({ preventScroll: true });
    },
    { once: true },
  );
  dialog.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && pending) {
      event.preventDefault();
      stopRead();
    }
  });
  configure();
  modulePicker.focus();

  function configure() {
    intro.textContent = explanations[operation];
    subject = "";
    groups = [];
    settings.replaceChildren();
    const count = operation === "anonymize";
    const grouped = count || operation === "release";
    const categories = selected?.groups.filter((name) => !count || name !== "count");
    const register = operation === "register";
    const reason = !selected
      ? ""
      : register && !selected.register
        ? "This module has hidden fields. Choose a fully public module or use the Go CLI."
        : grouped && (!selected.subjects.length || !categories.length)
          ? "Choose a module with a public identifier and an unclassified boolean or enum category."
          : "";
    unavailable = !selected || !!reason;
    if (reason) settings.append(el("p", { role: "status" }, reason));
    if (grouped && !unavailable) {
      const id = picker("Subject", choices(selected.subjects), "", (key) => {
        subject = key;
        changed();
      });
      const row = el(
        "div",
        { class: "privacy-row" },
        label("Subject", id),
        label("Minimum group size", amount),
      );
      settings.append(row);
      if (count) {
        const group = picker("Category", choices(categories), "", (key) => {
          groups = [key];
          changed();
        });
        settings.append(label("Category", group));
      } else {
        const box = el("fieldset", {}, el("legend", {}, "Categories · Choose 1–4"));
        for (const name of categories) {
          box.append(
            checkbox(
              name,
              false,
              (checked) => {
                groups = checked ? [...groups, name] : groups.filter((key) => key !== name);
                changed();
              },
              true,
            ),
          );
        }
        settings.append(box);
      }
    }
    details.replaceChildren(
      el("summary", {}, "File requirements", icon("down")),
      el(
        "p",
        {},
        register
          ? "Use a JSON array of 1–1,000 activities. Each needs owner, purpose and basis codes, subjects and recipients as lists of codes, retentionDays from 1 to 36,500 and a fields list. Use non-personal codes only."
          : "Use a JSON array of 1–10,000 records with public fields only. Each subject must have consistent categories for grouped reports.",
      ),
      el(
        "p",
        {},
        "Public fields",
        selected ? " for " + selected.module : "",
        " · ",
        selected ? selected.fields.join(", ") : "Choose a module.",
      ),
    );
    changed();
  }

  function changed(keepApproval = false) {
    if (!keepApproval) approval.checked = false;
    report = undefined;
    downloaded = false;
    body.querySelector("#privacy-input-error")?.remove();
    notice.replaceChildren();
    for (const input of body.querySelectorAll("[aria-invalid]")) {
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-errormessage");
    }
    sync();
  }

  function sync() {
    body.querySelectorAll("button,input").forEach((control) => (control.disabled = !!pending));
    dialog.querySelector("header button").disabled = !!pending;
    files.hidden = !selected;
    browse.hidden = !!file;
    browse.disabled = unavailable || !!pending;
    consent.hidden = !file || unavailable;
    submit.hidden = !!report;
    submit.disabled = !!pending || unavailable || !file || !approval.checked;
    download.hidden = !report;
    done.hidden = !downloaded;
    cancel.hidden = !!pending || downloaded;
    stop.hidden = !pending;
  }

  function warn(text, target) {
    body.querySelector("#privacy-input-error")?.remove();
    const alert = el("span", { id: "privacy-input-error", role: "alert", tabindex: "-1" }, text);
    const field = target?.closest(".control, fieldset");
    if (field) field.append(alert);
    else notice.replaceChildren(alert);
    if (target) {
      target.setAttribute("aria-invalid", "true");
      target.setAttribute("aria-errormessage", alert.id);
    }
    (target || alert).focus();
    (field || alert).scrollIntoView({ block: "center" });
  }

  function selectFile(value) {
    if (!value) return;
    pick.value = "";
    changed();
    if (
      !/\.json$/i.test(value.name) ||
      (value.type && value.type !== "application/json") ||
      !value.size ||
      value.size > 8 << 20
    )
      return warn("Choose one non-empty JSON file up to 8 MiB.", browse);
    file = value;
    const remove = button("Remove file", null, () => {
      file = undefined;
      attached.replaceChildren();
      changed();
      browse.focus();
    });
    attached.replaceChildren(
      el(
        "div",
        {},
        el("bdi", {}, file.name),
        el("p", {}, "JSON · " + file.size.toLocaleString("en-US") + " bytes"),
      ),
      remove,
    );
    sync();
    remove.focus();
  }

  function stopRead() {
    if (!pending) return;
    pending.abort();
    pending = undefined;
    sync();
    notice.replaceChildren(el("p", { role: "status" }, "Stopped. No file was downloaded."));
    submit.focus();
  }

  async function run() {
    if (pending || !selected || !file || unavailable || !approval.checked) return;
    const data = { module: selected.module, action: operation, approved: true };
    if (operation === "release" || operation === "anonymize") {
      const minimum = amount.valueAsNumber;
      if (!subject) return warn("Choose a public identifier.", settings.querySelector(".picker"));
      if (!Number.isInteger(minimum) || minimum < 5 || minimum > 10000)
        return warn("Choose 5 to 10,000 distinct people per group.", amount);
      if (!groups.length || groups.length > 4)
        return warn(
          operation === "release" ? "Choose 1 to 4 categories." : "Choose a category.",
          settings.querySelector("fieldset input, .control:last-child .picker"),
        );
      Object.assign(data, { subject, groups, minimum });
    }
    const controller = (pending = new AbortController());
    sync();
    notice.replaceChildren(el("p", { role: "status" }, "Preparing report…"));
    stop.focus();
    const current = () => pending === controller && dialog.open && !ctx.signal.aborted;
    let read = false;
    try {
      const input = await fileContent(file, controller.signal);
      if (!current()) return;
      read = true;
      const response = await inspect({ ...data, input }, controller.signal);
      if (!current()) return;
      if (
        response.revision !== revision ||
        ctx.workspace.revision !== revision ||
        response.module !== data.module ||
        response.action !== data.action ||
        !Array.isArray(response.rows)
      )
        throw Error();
      report = response;
      const count = report.rows.length;
      const outcome = count
        ? count.toLocaleString("en-US") + (count === 1 ? " result" : " results") + " ready."
        : operation === "discover"
          ? "No patterns detected. Review the data before sharing."
          : "No groups reached the minimum.";
      notice.replaceChildren(el("p", { role: "status", tabindex: "-1" }, outcome));
    } catch (error) {
      if (!current()) return;
      warn(read ? message(error) : "Could not read the file. Remove it and choose it again.");
    } finally {
      if (current()) {
        pending = undefined;
        sync();
        notice.firstChild?.focus();
        if (report) download.scrollIntoView({ block: "nearest" });
      }
    }
  }

  function save() {
    if (!report || !approval.checked || report.revision !== ctx.workspace.revision) return;
    const name = report.module.replaceAll("/", "-") + "-" + report.action + ".json";
    downloadFile(name, "application/json", JSON.stringify(report.rows) + "\n");
    downloaded = true;
    sync();
    notice.replaceChildren(el("p", { role: "status" }, "Download requested for " + name + "."));
  }
}
