import { el, button, picker, panel, label, notify } from "./ui.js";

// Definition metadata is private to a principal, service and deployment.
// Only opaque selection and operation IDs survive a page reload in this tab.
export function reportDesigner({
  books,
  report,
  signal,
  scope,
  refresh,
  form,
  confirmChange,
  group,
  stack,
  primary,
  note,
  error,
  textField,
  keyValue,
}) {
  const key = "kp.report." + scope;
  const pending = key + ".receipt";
  const body = stack();
  const result = el("div", { class: "adm-report-stack" });
  const notice = el("div", { class: "adm-report-stack", "aria-live": "polite" });
  const { progress, start } = csvJob({ signal, group, note, error });
  const tools = group();
  const section = panel("Saved reports", "quantity", tools, body);
  const create = primary("New report", "plus", () => edit());
  const items = () => [...books].flatMap(([module, book]) => book.reports.map((row) => ({ ...row, module })));
  let selection,
    version = 0,
    writing = false;
  function remember(id) {
    selection = id;
    const locationURL = new URL(location.href);
    if (id) locationURL.searchParams.set("report", id);
    else locationURL.searchParams.delete("report");
    history.replaceState(history.state, "", locationURL);
  }
  const ids = new URL(location.href).searchParams.getAll("report");
  if (ids.length) selection = ids.length === 1 ? ids[0] : "";

  function unresolved(attempt) {
    writing = true;
    draw();
    const check = button("Check status", null, async () => {
      check.disabled = true;
      try {
        const receipt = await report(attempt.module, "status", { id: attempt.id });
        if (signal.aborted) return;
        if (["saved", "removed"].includes(receipt.state)) {
          sessionStorage.removeItem(pending);
          remember(receipt.state === "saved" ? receipt.reportId : undefined);
          notify(receipt.state === "saved" ? "Report saved" : "Report deleted");
          refresh();
          return;
        }
        if (receipt.state === "running") {
          notice.replaceChildren(note("Saving report…"), check);
          return;
        }
        const dismiss = button("Review outcome", null, async () => {
          const confirmed = await confirmChange(
            "Finish checking the report?",
            [
              keyValue("Module", attempt.module),
              note(
                "No receipt was found. Compare the saved definitions below before dismissing. This clears 1 pending notice without sending another change.",
              ),
            ],
            "Dismiss 1 notice",
          );
          if (confirmed && !signal.aborted) {
            sessionStorage.removeItem(pending);
            refresh();
          }
        });
        notice.replaceChildren(
          note("Outcome unknown. Inspect saved reports before making another change."),
          check,
          button("Refresh list", null, refresh),
          dismiss,
        );
      } catch (e) {
        notice.replaceChildren(error(e.message), check);
      } finally {
        check.disabled = false;
      }
    });
    notice.replaceChildren(note("Outcome unknown. Check status before making another change."), check);
  }
  async function write(module, operation, args) {
    if (writing) throw Error("Check the last report change before continuing.");
    const id = crypto.randomUUID(),
      book = books.get(module);
    const attempt = { module, id };
    try {
      sessionStorage.setItem(pending, JSON.stringify(attempt));
    } catch {
      throw Error("Enable tab storage to recover report changes.");
    }
    writing = true;
    let response;
    try {
      response = await report(module, operation, { id, version: book.version, ...args });
    } catch (e) {
      if (e.httpStatus === 422 || e.httpStatus === 409) {
        sessionStorage.removeItem(pending);
        writing = false;
        throw e;
      }
      if (!signal.aborted) unresolved(attempt);
      return;
    }
    sessionStorage.removeItem(pending);
    if (signal.aborted) return;
    writing = false;
    book.version = response.version;
    book.reports = book.reports.filter((r) => r.id !== response.reportId);
    if (response.report) book.reports.push(response.report);
    remember(response.report?.id);
    notice.replaceChildren();
    notify(response.report ? "Report saved" : "Report deleted");
    draw();
    requestAnimationFrame(() => tools.querySelector("button")?.focus());
  }
  function edit(row) {
    let module = row?.module || books.keys().next().value;
    let { group: dimension = "month", scope: range = "active", status = "" } = row?.definition || {};
    const name = textField(row?.definition.name, { required: "", maxlength: 60 });
    const from = textField(row?.definition.from, { maxlength: 10, placeholder: "YYYY-MM-DD" });
    const to = textField(row?.definition.to, { maxlength: 10, placeholder: "YYYY-MM-DD" });
    const options = el("div", { class: "adm-report-stack" });
    function fields() {
      const { groups, statuses } = books.get(module);
      options.replaceChildren(
        label(
          "Group by",
          picker("Group by", groups, dimension, (v) => (dimension = v)),
        ),
        label(
          "Records",
          picker("Records", { active: "Active only", all: "Active and archived" }, range, (v) => (range = v)),
        ),
      );
      if (statuses.length) {
        const choices = { "": "Any status", ...Object.fromEntries(statuses.map((v) => [v, v])) };
        options.append(
          label(
            "Workflow status",
            picker("Workflow status", choices, status, (v) => (status = v)),
          ),
        );
      }
    }
    fields();
    const modules = Object.fromEntries([...books.keys()].map((m) => [m, m]));
    const moduleInput =
      row || books.size === 1
        ? keyValue("Module", module)
        : label(
            "Module",
            picker("Module", modules, module, (v) => {
              if (v !== module) {
                module = v;
                dimension = "month";
                status = "";
                fields();
              }
            }),
          );
    form(
      row ? "Edit report" : "New report",
      [
        label("Report name", name),
        moduleInput,
        options,
        el("div", { class: "adm-report-dates" }, label("From (UTC)", from), label("To (UTC)", to)),
        note(
          "Creation dates are optional and include both days. Reports read up to 500 records before filters and display up to 60 groups. Larger scopes return no results.",
        ),
        note(
          "Only your definition is saved on this computer. Leave sensitive information out of report names.",
        ),
      ],
      "Save report",
      () =>
        write(module, "save", {
          reportId: row?.id,
          definition: {
            name: name.value.trim(),
            group: dimension,
            scope: range,
            status,
            from: from.value.trim(),
            to: to.value.trim(),
          },
        }),
      { drawer: true },
    );
  }
  async function remove(row) {
    const approved = await confirmChange(
      "Delete saved report?",
      [
        keyValue("Report", row.definition.name),
        keyValue("Module", row.module),
        note("This removes 1 saved definition from this computer. No service records will change."),
      ],
      "Delete 1 report",
    );
    if (!approved || signal.aborted || writing) return;
    try {
      await write(row.module, "remove", { reportId: row.id, confirmed: true });
    } catch (e) {
      notice.replaceChildren(error(e.message), button("Reload reports", null, refresh));
    }
  }

  function describe(d) {
    return [
      d.scope === "all" ? "Active and archived" : "Active only",
      d.status ? "Status " + d.status : "All statuses",
      d.from || d.to
        ? "Created " + (d.from || "from first record") + " through " + (d.to || "latest") + " (UTC)"
        : "All creation dates",
    ].join(" · ");
  }
  async function run(row) {
    const request = ++version;
    result.replaceChildren(note("Reading all authorized pages…"));
    const rerun = button("Run again", null, () => run(row));
    try {
      const output = await report(row.module, "run", { reportId: row.id });
      if (signal.aborted || request !== version) return;
      const { definition: d, matched, inspected, groups, snapshot } = output;
      if (JSON.stringify(row.definition) !== JSON.stringify(d))
        throw Error("Saved reports changed. Refresh before continuing.");
      const dimension = books.get(row.module).groups[d.group];
      const chart = el("div", {
        class: "adm-chart",
        role: "list",
        "aria-label": "Record counts by " + dimension,
      });
      const max = Math.max(1, ...groups.map((g) => g.count));
      for (const { label, count } of groups) {
        chart.append(
          el(
            "div",
            { role: "listitem" },
            el("strong", {}, label),
            el("meter", { min: 0, max, value: count, "aria-label": label + " records" }),
            el("span", {}, String(count)),
          ),
        );
      }
      const detail = describe(d);
      const actions = group(rerun);
      if (matched)
        actions.append(
          button("Export report", "download", () =>
            start({
              state: "running",
              title: d.name + " · " + row.module,
              file: row.module + "-report.csv",
              prepare: async () => (await report(row.module, "export", { reportId: row.id, snapshot })).csv,
              detail: detail + " · " + matched + " records in " + groups.length + " groups by " + dimension,
            }),
          ),
        );
      result.replaceChildren(
        group(
          keyValue("Grouped by", dimension),
          keyValue("Records matched", matched),
          keyValue("Records checked", inspected),
        ),
        note(detail),
        matched
          ? chart
          : note(
              inspected
                ? "No records match these filters. Edit the report to widen the scope."
                : "No records in this scope yet.",
            ),
        note(
          "Counts cover the listed groups at " +
            new Date().toLocaleTimeString() +
            ". The CSV includes these totals and filters only. Access and results are checked again before download.",
        ),
        actions,
      );
    } catch (e) {
      if (signal.aborted || request !== version) return;
      result.replaceChildren(error(e.message), group(rerun, button("Reload reports", null, refresh)));
    }
  }
  function draw() {
    version++;
    const choices = items();
    const row = selection === undefined ? choices[0] : choices.find((r) => r.id === selection);
    const controls = group();
    tools.replaceChildren(create);
    create.disabled = writing;
    body.replaceChildren(notice, progress);
    if (!row && selection !== undefined) {
      body.append(
        error("Report unavailable for this account."),
        button("Show saved reports", null, () => {
          remember();
          draw();
        }),
      );
      return;
    }
    if (!row) {
      body.append(
        el("strong", {}, "No saved reports yet."),
        note(
          "Compare record counts by creation month, workflow status or category. Save filters for your next visit.",
        ),
      );
      return;
    }
    remember(row.id);
    controls.classList.add("adm-report-select");
    const list = Object.fromEntries(choices.map((r) => [r.id, r.module + " · " + r.definition.name]));
    controls.append(
      picker("Saved report", list, row.id, (id) => {
        remember(id);
        draw();
        body.querySelector(".adm-report-select .picker")?.focus();
      }),
    );
    if (!writing)
      controls.append(
        button("Edit report", "pen", () => edit(row)),
        button("Delete report", "trash", () => remove(row)),
      );
    body.append(controls, result);
    if (writing) result.replaceChildren(note(describe(row.definition)));
    else return run(row);
  }
  let attempt;
  try {
    attempt = JSON.parse(sessionStorage.getItem(pending));
  } catch {}
  const ready = attempt ? unresolved(attempt) : draw();
  return { section, ready };
}

// Freeze the initial projection while users inspect a different report or
// filter the register. Cancellation discards in-flight reads before download.
export function csvJob({ signal, group, note, error }) {
  const progress = el("div", { class: "adm-report-stack", "aria-live": "polite" });
  let job;
  function showJob() {
    if (!job) {
      progress.replaceChildren();
      return;
    }
    if (job.hidden) {
      progress.replaceChildren(
        button("Show export", "download", () => {
          job.hidden = false;
          showJob();
        }),
      );
      return;
    }
    const controls = group();
    const parts = [el("strong", {}, job.title), note(job.detail)];
    if (job.state === "running") {
      parts.push(note("Rechecking access and preparing CSV…"));
      controls.append(
        button("Hide export", null, () => {
          job.hidden = true;
          showJob();
        }),
        button("Cancel export", null, () => {
          job.state = "cancelled";
          showJob();
        }),
      );
    } else {
      if (job.state === "failed") {
        parts.push(error(job.message));
        controls.append(button("Retry export", null, () => start({ ...job, state: "running" })));
      } else
        parts.push(
          note(
            job.state === "cancelled"
              ? "Export cancelled. No download was started."
              : "CSV sent to your browser.",
          ),
        );
      controls.append(
        button("Dismiss", null, () => {
          job = null;
          showJob();
        }),
      );
    }
    progress.replaceChildren(...parts, controls);
  }
  async function start(next) {
    if (job?.state === "running") {
      job.hidden = false;
      showJob();
      return;
    }
    job = next;
    showJob();
    try {
      const csv = await next.prepare(() => signal.aborted || job !== next || next.state !== "running");
      if (signal.aborted || job !== next || next.state !== "running") return;
      const link = el("a", {
        download: next.file,
        href: URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" })),
      });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 2000);
      next.state = "sent";
    } catch (e) {
      if (signal.aborted || job !== next || next.state !== "running") return;
      next.state = "failed";
      next.message = e.message;
    }
    next.hidden = false;
    showJob();
  }
  return { progress, start };
}
