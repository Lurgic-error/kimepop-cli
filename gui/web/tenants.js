import { el, button, input, label, icon, picker } from "./ui.js";
import { databases } from "./design.mjs";

// The operator's current project is the only source of tenant capabilities.
// Child URLs contain a new random project capability, never a connection or signing key.
export async function tenantDirectory(ctx, ui) {
  const { request, signal, design, refresh } = ctx;
  const { main, form, grid, confirmChange, note, keyValue, group, error, primary, badge, stack } = ui;
  const driver = design.runtime === "go" ? design.database : design.nodeDatabase;
  if (!["sqlite", "postgres", "mysql", "mongodb"].includes(driver)) return;
  const key = "kimepop.tenant-creation." + ui.scope;
  const api = (action, body = {}) => request("/tenants", { action, ...body });
  const loading = note("Reading tenant deployments…");
  const feedback = el("div", { class: "adm-notice", role: "status" });
  main.append(feedback, loading);
  let directory;
  try {
    directory = await api("list");
  } catch (e) {
    loading.replaceWith(error(e.message), button("Reload deployments", null, refresh));
    return;
  }
  if (signal.aborted) return;
  loading.remove();
  const add = primary("New tenant", "plus", create);
  const check = async (id) => {
    add.disabled = true;
    feedback.replaceChildren(note("Checking tenant status…"));
    try {
      const record = await api("status", { id });
      if (signal.aborted) return;
      if (record.status === "awaiting") {
        const stop = button("Cancel request", null, async () => {
          if (
            !(await confirmChange(
              "Cancel setup for " + record.tenant + "?",
              [
                note(
                  "Withdraw one request to create " +
                    record.tenant +
                    ". Kimepop will reject any delayed copy. Requests already received keep running.",
                ),
              ],
              "Cancel setup",
            ))
          )
            return;
          stop.disabled = true;
          try {
            await api("cancel", { id, confirmed: true });
          } catch {
            /* Reconcile regardless of which side won the race. */
          }
          if (!signal.aborted) await check(id);
        });
        feedback.replaceChildren(
          note(
            "No request to create " +
              record.tenant +
              " has arrived yet. Check again or cancel it before starting over.",
          ),
          group(
            button("Check status", null, () => check(id)),
            stop,
          ),
        );
      } else if (record.status === "cancelled") {
        sessionStorage.removeItem(key);
        feedback.replaceChildren(
          note("Setup for " + record.tenant + " was cancelled. No deployment was created."),
        );
        add.disabled = false;
        add.focus();
      } else if (record.status === "complete") {
        sessionStorage.removeItem(key);
        if (!directory.tenants.some((t) => t.id === id && t.status === "complete")) return refresh();
        feedback.replaceChildren(note("Tenant " + record.tenant + " created. Database verified."));
        add.disabled = false;
      } else {
        feedback.replaceChildren(
          note(
            record.status === "running"
              ? "Creating " + record.tenant + "…"
              : "Outcome unknown. Check the database and private deployment files before continuing.",
          ),
          button("Check status", null, () => check(id)),
        );
      }
    } catch {
      feedback.replaceChildren(
        error("Status unavailable. Do not submit another request."),
        button("Check status", null, () => check(id)),
      );
    }
  };
  function create() {
    const tenant = input("", { required: "", maxlength: 63, placeholder: "east" });
    const purpose = input("application", { required: "", maxlength: 63 });
    const consumer = input("", { maxlength: 63, placeholder: "Use " + design.name });
    const keyField = input("", {
      type: "password",
      autocomplete: "new-password",
      required: "",
      maxlength: 256,
    });
    const secretConnection = () =>
      input("", { type: "password", autocomplete: "new-password", required: "", maxlength: 4096 });
    const connection = secretConnection(),
      owner = secretConnection();
    const fields = [
      group(label("Tenant ID", tenant), label("Service purpose", purpose)),
      ...(directory.canIssue
        ? [
            label("Consumer service", consumer),
            note(
              "For a separate application, start its tenant first. Enter the service name and use the same tenant, purpose and signing key here. Leave blank to issue tokens for this project.",
            ),
          ]
        : []),
      label("Tenant signing key", keyField),
      note(
        "Use a different private key of at least 32 bytes for every tenant. The service checks tenant and purpose on signed requests.",
      ),
    ];
    if (driver === "sqlite") {
      fields.push(
        note("Creates a private SQLite database and service configuration outside the source folder."),
      );
    } else {
      fields.push(label("Tenant connection", connection));
      if (driver === "postgres") {
        fields.push(
          label("One-time provisioning connection", owner),
          note(
            "Use two PostgreSQL URLs for the same database. Supply a new restricted login and a separate provisioning account. Only the restricted connection is saved.",
          ),
        );
      } else {
        fields.push(
          note(
            "Use an empty " +
              databases[driver] +
              " database and an account authorized only for that database.",
          ),
        );
      }
    }
    const dialog = form(
      "New tenant",
      fields,
      "Review tenant",
      async () => {
        const data = {
          revision: directory.revision,
          tenant: tenant.value.trim(),
          purpose: purpose.value.trim(),
          secret: keyField.value,
          connection: connection.value,
          owner: owner.value,
          ...(consumer.value.trim() ? { consumerService: consumer.value.trim() } : {}),
        };
        const plan = await api("review", data);
        if (!dialog.open) return false;
        const ok = await confirmChange(
          "Create " + plan.tenant + "?",
          [
            note(
              "Initialize one " +
                databases[driver] +
                " deployment for " +
                design.name +
                ". All tenants use the same application source.",
            ),
            group(keyValue("Tenant", plan.tenant), keyValue("Purpose", plan.purpose)),
            keyValue("Storage", plan.isolation + " · " + (plan.schema || plan.database)),
            keyValue("Issuer", plan.issuer),
            keyValue("Audience", plan.audience),
            ...(plan.consumerService
              ? [
                  note(
                    "Only the reviewed " +
                      plan.consumerService +
                      " deployment can connect to this issuer in the console. The audience stays fixed.",
                  ),
                ]
              : []),
            note(
              "Kimepop saves private credentials on this computer. Each deployment has its own records, server and activity history.",
            ),
          ],
          "Create tenant",
        );
        if (!ok) return false;
        sessionStorage.setItem(key, plan.id);
        try {
          const result = await api("commit", { ...data, id: plan.id, confirmed: true });
          if (result.status !== "complete") {
            feedback.replaceChildren(
              error("Outcome unknown. Check tenant status before continuing."),
              button("Check status", null, () => check(plan.id)),
            );
            add.disabled = true;
          } else refresh();
        } catch (e) {
          if ([409, 422].includes(e.httpStatus)) {
            sessionStorage.removeItem(key);
            throw e;
          }
          add.disabled = true;
          feedback.replaceChildren(
            error("Outcome unknown. The response was lost."),
            button("Check status", null, () => check(plan.id)),
          );
        }
      },
      { drawer: true },
    );
    dialog.addEventListener(
      "close",
      () => {
        keyField.value = connection.value = owner.value = "";
      },
      { once: true },
    );
  }
  const editor = main.closest("#editor");
  async function enter(item, btn) {
    btn.disabled = true;
    try {
      const { session } = await api("open", { id: item.id });
      if (signal.aborted) return;
      // Mark the actual directory entry, never a relative history offset or
      // a saved session token. A direct visit may have no such entry.
      history.replaceState({ ...history.state, tenantReturn: { row: item.id, top: editor.scrollTop } }, "");
      const nav = window.navigation;
      if (nav?.currentEntry && ctx.workspace.projectScope)
        nav.updateCurrentEntry({
          state: {
            ...nav.currentEntry.getState(),
            tenantDirectory: { scope: ctx.workspace.projectScope, row: item.id },
          },
        });
      location.assign("/?view=server#project=" + session);
    } catch (e) {
      btn.disabled = false;
      feedback.replaceChildren(error(e.message));
    }
  }
  const panel = grid({
    title: "Tenant deployments",
    glyph: "layers",
    tool: directory.ready ? add : button("Project tools", "sliders", ctx.projectTools),
    items: directory.tenants,
    returnKey: (item) => item.id,
    description: directory.ready
      ? "Develop once and run a separate service, database scope and signing key for each tenant."
      : "Create a module and upgrade the project before adding tenants.",
    empty: "No tenants yet. Create a tenant to run this project with isolated records.",
    columns: [
      { title: "Tenant", key: "tenant" },
      { title: "Purpose", key: "purpose" },
      ...(directory.tenants.some((t) => t.consumerService)
        ? [{ title: "Consumer", key: "consumerService", draw: (t) => t.consumerService || "—" }]
        : []),
      { title: "Storage", key: "isolation", draw: (item) => item.schema || item.isolation },
      {
        title: "Status",
        key: "status",
        draw: (item) =>
          badge(
            item.status === "complete" ? "Ready" : item.status === "running" ? "Creating" : "Outcome unknown",
          ),
      },
      {
        title: "Actions",
        draw: (item) =>
          item.status === "complete"
            ? button("Open " + item.tenant, "arrow", (e) => enter(item, e.currentTarget))
            : button("Check status", null, () => check(item.id)),
      },
    ],
  });
  panel.classList.add("tenant-directory");
  const search = panel.querySelector(".adm-filter input");
  if (search) search.placeholder = "Find tenants";
  main.append(panel);
  const attempt = sessionStorage.getItem(key);
  const { tenantReturn, ...state } = history.state || {};
  if (tenantReturn) {
    history.replaceState(state, "");
    if (!attempt && document.activeElement === document.body && !document.querySelector("dialog[open]")) {
      const row = [...panel.querySelectorAll("tr[data-return-key]")].find(
        (candidate) => candidate.dataset.returnKey === tenantReturn.row,
      );
      if (row) {
        editor.scrollTop = tenantReturn.top;
        const opener = row.querySelector("button:enabled");
        opener?.focus({ preventScroll: true });
        opener?.scrollIntoView({ block: "nearest" });
      } else {
        feedback.replaceChildren(note("The previous tenant is no longer in this list."));
        (search || panel.querySelector("header button"))?.focus();
      }
    }
  }
  if (attempt) await check(attempt);
  if (signal.aborted || !ui.allowTransfers || !directory.ready || design.runtime !== "node" ||
      !["sqlite", "postgres"].includes(driver) || design.modules.some((m) => m.domain === "iam")) return;
  const eligible = directory.tenants.filter((item) => item.status === "complete" && !item.consumerService);
  if (!eligible.length) return;
  const setup = el(
    "details", { class: "adm-event" },
    el("summary", {}, "Offline tenant transfers", icon("down")),
    note("Export one tenant to an encrypted archive or import it into a separate, empty database. The copy stays offline."),
    note("Stop the tenant server and jobs. Ask the operator to set KIMEPOP_GUI_TENANT_OPERATIONS to a private profile with the deployment ID below. See docs/CONSOLE-TENANT-OPERATIONS.md."),
  );
  if (eligible.length === 1) {
    setup.append(note("Deployment ID for " + eligible[0].tenant), ui.copyId(eligible[0].id));
  } else {
    const choices = Object.fromEntries(eligible.map((item) => [item.id, item.tenant + " · " + item.purpose]));
    const selected = el("div", { role: "status" });
    setup.append(
      label("Find a deployment ID", picker("Find a deployment ID", choices, "", (id) => {
        selected.replaceChildren(ui.copyId(id));
      })),
      selected,
      note("Only the private profile selects the tenant for transfer."),
    );
  }
  if (!directory.tenantOperations) return main.append(setup);
  const { tenantTransfer } = await import("./tenant-transfer.js");
  if (!signal.aborted) await tenantTransfer(ctx, { ...ui, setup });
}
