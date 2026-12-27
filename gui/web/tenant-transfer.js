import { el, button, panel } from "./ui.js";

// The host owns all files and operator settings. Never store these in a
// project, send a filename back, or treat a lost response as permission to retry.
export async function tenantTransfer(ctx, ui) {
  const { request, signal } = ctx;
  const { main, note, stack, confirmChange, error, badge, scope, copyId } = ui;
  const key = "kimepop.tenant-operation." + scope;
  const api = (operation, body = {}) =>
    request("/database", { action: "tenant-operations", operation, ...body });
  let node = note("Reading the operator’s tenant settings…");
  main.append(node);
  let target,
    restore = false,
    provision = false;
  let name = "operation",
    verb = "Review";
  function show(tool, ...children) {
    if (signal.aborted) return;
    const moveFocus =
      node.matches("section") &&
      (document.activeElement === document.body || node.contains(document.activeElement));
    const card = panel("Tenant " + name, "file", tool, stack(...children, ...(ui.setup ? [ui.setup] : [])));
    node.replaceWith(card);
    node = card;
    // Follow this task when the focused action disappears. Leave navigation
    // alone on first load, or if the operator moved to a different panel.
    if (moveFocus) {
      const next = tool?.matches("button") ? tool : card.querySelector("h2");
      if (next.tagName === "H2") next.tabIndex = -1;
      next.focus();
    }
  }
  const message = (text) => el("p", { role: "status", class: "adm-note" }, text);
  const facts = (rows) =>
    el(
      "dl",
      { class: "adm-review-facts" },
      ...rows.map(([label, value]) => el("div", {}, el("dt", {}, label), el("dd", {}, String(value)))),
    );
  const labels = (item) => [
    ["Tenant", item.tenant],
    ["Service", item.service],
    ...(item.runtime === "node" ? [["Runtime", "Node.js"], ["Issuer", item.issuer]] : []),
    ["Audience", item.audience],
    ...(item.port ? [["PostgreSQL", "127.0.0.1 · port " + item.port]] : []),
    ["Purpose", item.purpose],
    ...(item.active ? [["In use", item.active]] : []),
    [item.active ? "Destination" : "Database", item.database],
    ...(item.role ? [["Offline role", item.role]] : [["Archive", item.archive]]),
    ...(item.separateFieldKey ? [["Protected fields", "Keep the original field key separately. The copy stays encrypted."]] : []),
  ];
  const summary = (item) =>
    item.role
      ? [...labels(item), ["Migrations", item.version], ["Modules", item.modules]]
      : [
          ...labels(item),
          ["Revision", item.version],
          ["Tables", item.tables],
          ["Records", item.records],
          ["Attachments", item.files],
          ["Audit entries", item.audits],
          ["Outbox entries", item.outbox],
          ["Total rows", item.rows],
          ...(item.sha256
            ? [
                ["Archive size", item.bytes + " bytes"],
                ["SHA-256", item.sha256],
              ]
            : []),
        ];
  async function load(rejectedId) {
    try {
      target = await api("read");
      if (signal.aborted) return;
      if (target.state === "available") {
        restore = target.action === "tenant-import";
        provision = target.action === "tenant-provision";
        name = provision ? "schema" : restore ? "import" : "export";
        verb = provision ? "Create schema" : restore ? "Import" : "Export";
      }
      const previous = sessionStorage.getItem(key);
      if (previous) return uncertain(previous, "Check the last tenant operation before continuing.");
      if (target.receipt && !(target.receipt.status === "rejected" && target.receipt.id === rejectedId))
        return outcome(target.receipt);
      if (target.state !== "available")
        return show(
          null,
          note("Ask the operator to supply a private tenant operation profile for this service."),
        );
      const review = button("Review " + name, "arrow", async () => {
        review.disabled = true;
        status.textContent = provision
          ? "Checking the database, new schema and role…"
          : "Checking the scope and counting rows…";
        try {
          const plan = await api("review", { revision: target.revision });
          if (signal.aborted) return;
          status.textContent = "";
          review.disabled = false;
          review.focus({ preventScroll: true });
          const subject = plan.tenant.length > 24 ? "this tenant" : plan.tenant;
          const ok = await confirmChange(
            verb + (provision ? " for " : " ") + subject + "?",
            [
              note(
                provision
                  ? "Create one empty schema, apply the tracked migrations and grant the existing NOLOGIN role access under row policies."
                  : restore
                    ? "Copy all archived rows into the empty destination and record one import there."
                    : "Save one encrypted archive of all managed rows and add one transfer entry to the source journal.",
              ),
              facts(summary(plan)),
              note(
                provision
                  ? "The new schema stays offline. Login, credentials and service routing stay unchanged."
                  : restore
                    ? "Keep the destination offline. The service will still use " + plan.active + "."
                    : "Confirm that writers and delivery workers are stopped. Keep the key separate. This does not switch databases.",
              ),
            ],
            provision ? verb : verb + " tenant",
            "Cancel",
            true,
          );
          if (!ok || signal.aborted) {
            if (!signal.aborted) await api("cancel", { id: plan.id });
            return;
          }
          sessionStorage.setItem(key, plan.id);
          show(
            null,
            message(provision ? "Creating the reviewed tenant schema…" : verb + "ing the reviewed tenant…"),
          );
          try {
            const result = await api("commit", { id: plan.id, confirmed: true });
            if (!signal.aborted) outcome(result);
          } catch (error) {
            if (!signal.aborted)
              uncertain(
                plan.id,
                error.httpStatus === 422
                  ? "The review may have changed. Check the receipt before continuing."
                  : "The response was lost. Check the receipt before continuing.",
              );
          }
        } catch (problem) {
          if (!signal.aborted) {
            review.disabled = false;
            status.textContent = problem.message;
          }
        }
      });
      const status = message("");
      show(
        review,
        note(
          provision
            ? "Review a new PostgreSQL schema and its dedicated NOLOGIN role. The service stays on the current database."
            : restore
              ? "Check the encrypted archive and the empty, offline destination before importing."
              : "The host operator selected one local archive. Review its contents and scope before writing.",
        ),
        facts(labels(target)),
        status,
      );
    } catch (problem) {
      show(button("Reload operation", "refresh", load), error(problem.message));
    }
  }
  function outcome(result) {
    if (result.status === "running" || result.status === "unconfirmed")
      return uncertain(
        result.id,
        result.status === "running"
          ? "The tenant operation is running."
          : "Outcome unknown. Ask the operator to inspect the migration journal and destination before any further action.",
      );
    if (result.status === "awaiting") {
      const cancel = button("Withdraw request", null, async () => {
        if (
          !(await confirmChange(
            "Withdraw the tenant request?",
            [
              note(
                "Cancel the pending " +
                  name +
                  " for " +
                  target.tenant +
                  ". A request already received by the host will continue.",
              ),
            ],
            "Withdraw request",
          )) ||
          signal.aborted
        )
          return;
        cancel.disabled = true;
        try {
          const next = await api("cancel", { id: result.id });
          if (!signal.aborted) outcome(next);
        } catch {
          uncertain(result.id, "Check the operation receipt before continuing.");
        }
      });
      return show(
        cancel,
        message(
          "The host has not received the confirmation. Withdraw the request before reviewing another " +
            name +
            ".",
        ),
      );
    }
    if (!["complete", "rejected", "cancelled"].includes(result.status))
      return uncertain(result.id, "The receipt is unavailable.");
    sessionStorage.removeItem(key);
    if (result.status === "complete") {
      show(
        badge(provision ? "Schema created" : verb + " complete"),
        message(
          provision
            ? "The host verified the new row policies and recorded the migration."
            : restore
              ? "The host restored the archived rows and recorded the import in the destination."
              : "The host saved the encrypted archive and recorded the transfer.",
        ),
        facts(summary(result)),
        note("Receipt"),
        copyId(result.id),
        note(
          provision
            ? "The role still has NOLOGIN. Review access and service routing separately before any activation."
            : restore
              ? "Verify the restored rows and pending deliveries before connecting a service. The active database has not changed."
              : "Keep the archive and its key separate. The service still uses the original database.",
        ),
      );
    } else
      show(
        button("Review again", "refresh", () =>
          load(result.status === "rejected" ? result.id : target.receipt?.id),
        ),
        message(
          result.status === "cancelled"
            ? "Request withdrawn. No changes were recorded."
            : "Checks failed before the write. Review the current scope and destination again.",
        ),
      );
  }
  function uncertain(id, text) {
    const check = button("Check status", "refresh", async () => {
      check.disabled = true;
      status.textContent = "Looking up this receipt…";
      try {
        const result = await api("status", { id });
        if (!signal.aborted && result.id === id) outcome(result);
      } catch {
        status.textContent = "Status unavailable. Check the host before continuing.";
        check.disabled = false;
      }
    });
    const status = message(text);
    show(check, status);
  }
  await load();
}
