import { button, el, workflowState } from "./ui.js";

// Keep even the operator's searches in this drawer. Neither query text nor
// decisions belong in the URL, browser history or the saved project design.
export function matrixEntry({ help, project, revision, signal, grid, detail, request, refresh }) {
  const launch = button("Permission matrix", "grid", open, "plain");
  function open() {
    const loading = el("p", { role: "status" }, "Checking the saved routes and local role seed…");
    const drawer = detail("Permission matrix", [el("strong", {}, project + " · Saved service"), loading]);
    drawer.classList.add("permission-matrix");
    const close = () => drawer.close();
    signal.addEventListener("abort", close, { once: true });
    drawer.addEventListener(
      "close",
      () => {
        signal.removeEventListener("abort", close);
        if (!signal.aborted && launch.isConnected) launch.focus({ preventScroll: true });
      },
      { once: true },
    );

    async function read() {
      const active = () => drawer.open && !signal.aborted;
      if (!active()) return;
      try {
        const report = await request({ action: "permissionMatrix", revision }, drawer);
        if (!active()) return;
        if (report.revision !== revision || !Array.isArray(report.rows)) throw Error();
        if (!report.rows.length) {
          loading.replaceWith(
            workflowState(
              "empty",
              "No supported business routes",
              "Open a service with generated business modules. IAM, nested, bulk, audit, file, export and custom policy routes are excluded.",
            ),
          );
          return;
        }
        const scope = el(
          "p",
          { class: "adm-note" },
          report.roles
            ? "Allow means the saved role includes every listed grant. Custom roles are numbered in file order to keep their names private. "
            : "No local seed roles. Unassigned means this service has no saved role to compare. ",
          "Live account, tenant, record, field and workflow checks still apply.",
        );
        const coverage = el(
          "p",
          { class: "adm-note" },
          "Includes all supported saved routes, regardless of your route search. ",
          report.excluded ? report.excluded + " other routes excluded. " : "",
          "No permissions are changed.",
        );
        const result = grid({
          title: "Route grants",
          pageSize: 12,
          localState: {},
          items: report.rows.map((row) => ({
            module: row.module,
            action: row.action,
            role: row.role,
            required: row.required.join(" + "),
            decision: { allow: "Allow", deny: "Deny", unassigned: "Unassigned" }[row.decision],
          })),
          columns: [
            { key: "role", title: "Role" },
            { key: "module", title: "Module" },
            { key: "action", title: "Action" },
            { key: "required", title: "Required grants" },
            {
              key: "decision",
              title: "Route grant",
              draw: (row) =>
                el("span", { class: "adm-badge grant-" + row.decision.toLowerCase() }, row.decision),
            },
          ],
        });
        const focus =
          drawer.querySelector("header button") === document.activeElement ||
          drawer === document.activeElement;
        loading.replaceWith(scope, ...(report.seed ? [el("code", {}, report.seed)] : []), coverage, result);
        if (focus) result.querySelector("input")?.focus({ preventScroll: true });
      } catch (error) {
        if (!active()) return;
        // Never display a diagnostic containing a source literal or path.
        const known =
          /^(Check the saved role seed in |The matrix needs |Use the local permissions matrix CLI )/;
        const message =
          error.httpStatus && known.test(error.message)
            ? error.message
            : "The service may have changed. Refresh the saved version and open the matrix again.";
        const retry = button("Refresh API documentation", "refresh", () => {
          if (!active()) return;
          close();
          refresh();
        });
        loading.replaceWith(workflowState("error", "Matrix unavailable", message, [retry]));
        retry.focus();
      }
    }
    read();
  }
  return el(
    "span",
    { class: "matrix-entry" },
    el("span", {}, help || "Review the route grants in your saved role seed."),
    launch,
  );
}
