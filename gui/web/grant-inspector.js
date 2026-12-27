import { el, button, label, picker } from "./ui.js";

const note = (text) => el("p", { class: "adm-note" }, text);
const group = (...children) => el("div", { class: "adm-actions" }, ...children);
const stamp = (time) => el("time", { datetime: time, title: time }, new Date(time).toLocaleString());

function operationGrid({ grid, routes, selectedModule, review, key, localState }) {
  const items = routes.map(({ id, module, matches }) => {
    const summary = matches.map(({ required, grant }) =>
      grant === null ? "Needs " + required : grant === required ? required : grant + " covers " + required,
    );
    return {
      operation: id,
      module,
      scope: summary.join(" · ") || null,
      verdict:
        matches.length === 0 ? "Undeclared" : matches.some((m) => m.grant === null) ? "Missing" : "Covered",
    };
  });
  return grid({
    localState, key,
    title: "Operation grants",
    glyph: "secret",
    items: items.filter((r) => !selectedModule || r.module === selectedModule),
    pageSize: 12,
    empty: "No generated operations for this service.",
    tool: button("Recheck", "refresh", () => review("Recheck")),
    columns: [
      {
        key: "operation",
        title: "Operation",
        draw: ({ operation, module }) => el("div", {}, el("strong", {}, module), note(operation)),
      },
      { key: "scope", title: "Required grants" },
      {
        key: "verdict",
        title: localState ? "Session" : "Role",
        draw: ({ verdict }) => el("span", { class: verdict === "Covered" ? "adm-badge" : "" }, verdict),
      },
    ],
  });
}

export function inspectSessionAccess({ service, userId, detail, grid, request, signal, trigger, onStale }) {
  const dialog = detail("My access", []);
  dialog.classList.add("adm-grants");
  const body = dialog.querySelector(".body");
  const saved = new Map();
  let selectedModule = "";
  let needsRefresh = false;
  dialog.addEventListener("close", () => {
    if (signal.aborted) return;
    if (needsRefresh) onStale();
    else if (trigger.isConnected) trigger.focus({ preventScroll: true });
  }, { once: true });

  function render(data, focus) {
    const facts = [service];
    if (data.deployment.tenant) facts.push("Tenant " + data.deployment.tenant);
    if (data.deployment.purpose) facts.push("Purpose " + data.deployment.purpose);
    const scope = el("div", { class: "adm-grant-scope" },
      el("strong", {}, facts.join(" · ")),
      el("p", { class: "adm-note" }, "Checked ", stamp(data.checkedAt)),
      note("Covered means all grants match. Record, field, assignment, tenant and purpose checks still apply."),
    );
    const modules = [...new Set(data.routes.map((r) => r.module))];
    if (!modules.includes(selectedModule)) selectedModule = "";
    const filter = picker(
      "Module",
      Object.fromEntries([["", "All modules"], ...modules.map((m) => [m, m])]),
      selectedModule,
      (value) => {
        selectedModule = value;
        render(data, "Module");
      },
    );
    if (modules.length > 1) scope.append(label("Module", filter));
    // Session searches can include personal information. Keep them local to
    // this drawer and discard them when the session changes or the drawer closes.
    if (!saved.has(selectedModule)) saved.set(selectedModule, {});
    const table = operationGrid({
      grid, routes: data.routes, selectedModule, review, localState: saved.get(selectedModule),
    });
    body.replaceChildren(scope, table);
    if (focus === "Recheck") table.querySelector("header button")?.focus({ preventScroll: true });
    if (focus === "Module") filter.focus({ preventScroll: true });
  }

  async function review(focus) {
    const active = () => dialog.open && !signal.aborted;
    body.replaceChildren(el("div", { class: "adm-grant-scope" },
      el("p", { role: "status" }, "Checking your session in " + service + "…")));
    try {
      const data = await request({ action: "session-grants", userId }, dialog);
      if (!active()) return;
      if (data.service !== service || !Array.isArray(data.routes))
        throw Error("The service changed. Reopen My account.");
      render(data, focus);
      needsRefresh = false;
    } catch (e) {
      if (!active()) return;
      needsRefresh = true;
      saved.clear();
      const retry = button("Recheck", "refresh", () => review("Recheck"));
      body.replaceChildren(el("div", { class: "adm-grant-scope" },
        el("p", { role: "alert" }, e.message), retry));
      retry.focus();
    }
  }
  review();
}

export function inspectRoleAccess({ roles, service, parent, detail, grid, request, signal, trigger }) {
  const dialog = detail("Role access", []);
  dialog.classList.add("adm-grants");
  const body = dialog.querySelector(".body");
  const controls = el("div", { class: "adm-grant-controls" });
  const scope = el("div", { class: "adm-grant-scope" });
  const detailArea = el("div");
  body.replaceChildren(controls, scope, detailArea);
  let current = roles.length === 1 ? roles[0] : undefined,
    selected = service,
    selectedModule = "",
    revision,
    requestNumber = 0;
  const available = Object.fromEntries(roles.map((r) => [r.roleId, r.name]));
  const choice = picker("Role", available, current?.roleId || "", (id) => {
    current = roles.find((role) => role.roleId === id);
    review("Role");
  });
  const role = label("Role", choice);
  controls.append(group(role));
  dialog.addEventListener(
    "close",
    () => {
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    },
    { once: true },
  );
  function render(data, focus) {
    const serviceChoice = picker(
      "Service",
      Object.fromEntries(data.services.map((s) => [s, s])),
      selected,
      (name) => {
        selected = name;
        selectedModule = "";
        review("Service");
      },
    );
    controls.replaceChildren(group(role, label("Service", serviceChoice)));
    const modules = [...new Set(data.routes.map((r) => r.module))];
    if (selectedModule && !modules.includes(selectedModule)) selectedModule = "";
    const moduleChoice = picker(
      "Module",
      Object.fromEntries([["", "All modules"], ...modules.map((name) => [name, name])]),
      selectedModule,
      (value) => {
        selectedModule = value;
        render(data, "Module");
      },
    );
    if (modules.length > 1) controls.append(label("Module", moduleChoice));
    if (focus === "Role") choice.focus({ preventScroll: true });
    if (focus === "Service") serviceChoice.focus({ preventScroll: true });
    if (focus === "Module") moduleChoice.focus({ preventScroll: true });
    const facts = [data.role.name + " · v" + data.role.version];
    if (data.deployment.tenant) facts.push("Issuer tenant " + data.deployment.tenant);
    if (data.deployment.purpose) facts.push("Issuer purpose " + data.deployment.purpose);
    scope.replaceChildren(
      el("strong", {}, facts.join(" · ")),
      el(
        "p",
        { class: "adm-note" },
        "Checked ",
        stamp(data.checkedAt),
        ...(data.role.updatedAt ? [" · Role updated ", stamp(data.role.updatedAt)] : []),
      ),
      note(
        "Covered means the role has every listed grant. " +
          selected +
          " still checks account and record access." +
          (selected === service ? "" : " Paths use the generated prefix."),
      ),
    );
    const table = operationGrid({
      grid, routes: data.routes, selectedModule, review,
      key: "roleChecks." + selected + "." + selectedModule,
    });
    detailArea.replaceChildren(table);
    if (focus === "Recheck") table.querySelector("header button")?.focus({ preventScroll: true });
  }
  async function review(focus) {
    const ticket = ++requestNumber,
      expected = current;
    scope.replaceChildren();
    detailArea.replaceChildren();
    if (!expected) {
      scope.append(note("Select an active role from the current page to review its service grants."));
      choice.focus();
      return;
    }
    const active = () => dialog.open && !signal.aborted && ticket === requestNumber;
    scope.append(el("p", { role: "status" }, "Checking " + expected.name + " in " + selected + "…"));
    try {
      const data = await request(
        {
          action: "role-grants",
          parent,
          roleId: expected.roleId,
          version: expected.version,
          service: selected,
          workspaceRevision: revision,
        },
        dialog,
      );
      if (!active()) return;
      if (
        data.role.id !== expected.roleId ||
        data.role.version !== expected.version ||
        data.role.name !== expected.name ||
        data.service !== selected ||
        !data.services.includes(selected) ||
        (revision && revision !== data.workspaceRevision)
      )
        throw Error("The role or service changed. Reopen the permission matrix.");
      revision = data.workspaceRevision;
      render(data, focus);
    } catch (e) {
      if (!active()) return;
      scope.replaceChildren(
        el("p", { role: "alert" }, e.message),
        button("Recheck", "refresh", () => review("Recheck")),
      );
    }
  }
  review();
}
