import { el, button, action, label, input, checkbox, picker, panel, modal, icon } from "./ui.js";
import { checkModuleGroup, field, serviceDesign, delegationRegisters, moduleNaming } from "./design.mjs";
import { moduleGrant } from "./project-model.mjs";
import { indexPreview } from "./db-review.js";
import {
  supportsRegister,
  supportsTrash,
  validateRecordScope,
  arithmetic,
  billingUnits,
  rateCurrencies,
  rateExample,
  orderedFormulas,
  assignable,
  arity,
  defaultOperations,
  documentColumn,
  documentOperations,
  contextActions,
  fieldAccessCandidates,
  validDeadlineInstant,
  formulaSource,
  formulaTarget,
  workflowReachable,
  indexable,
  indexSupport,
  managedIndexes,
  operands,
  portalColumn,
  portalCommand,
  permissionOf,
  queryField,
  responseShape,
  responseTypes,
  roundings,
  slug,
  transitionsFor,
} from "./domain.mjs";

const group = (...items) => el("div", { class: "domain-group" }, ...items);
const grid = (...items) => el("div", { class: "domain-grid" }, ...items);
const tag = (text, kind = "") => el("span", { class: "domain-tag " + kind }, text);
const mono = (text) => el("code", {}, text);
const bold = (text) => el("strong", {}, text);
const note = (text) => el("p", { class: "domain-note" }, text);
const heading = (title, subtitle) =>
  el("div", { class: "domain-label" }, bold(title), subtitle ? el("small", {}, subtitle) : null);
const list = (rows, empty) =>
  rows.length ? el("ul", { class: "domain-list" }, ...rows) : el("p", { class: "empty" }, empty);
const row = (...children) => el("li", {}, ...children);
function operationRow(key, ...children) {
  const item = row(...children);
  item.dataset.operation = key;
  item.tabIndex = -1;
  return item;
}
const choices = (items) => Object.fromEntries(items.map((x) => [x, x]));
const uniq = (items) => [...new Set(items)];
const title = (s) => (s === "changeStatus" ? "Change status" : s[0].toUpperCase() + s.slice(1));
const entity = (m) => m.name.split("/").at(-1);
const modulePerm = (m, op) => moduleGrant(m, permissionOf(op));
const routePath = (m) => m.behavior?.basePath || "{module}";
const stateName = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;
const route = {
  list: ["GET", ""],
  find: ["GET", "/{id}"],
  create: ["POST", ""],
  update: ["PATCH", "/{id}"],
  archive: ["PATCH", "/{id}/archive"],
  restore: ["PATCH", "/{id}/restore"],
  delete: ["DELETE", "/{id}"],
  changeStatus: ["PATCH", "/{id}/status"],
};

function reviewDrawer(title, body) {
  const dialog = modal(title, body);
  dialog.classList.add("domain-form", "domain-drawer", "domain-task");
  body.tabIndex = 0;
  body.setAttribute("role", "region");
  body.setAttribute("aria-label", title + " details");
  return dialog;
}

function confirmation(title, details, verb, callback, style) {
  const dialog = modal(title, el("div", { class: "body" }, ...details));
  dialog.classList.add("domain-form", "domain-task");
  const content = dialog.querySelector(".body");
  content.tabIndex = 0;
  content.setAttribute("role", "region");
  content.setAttribute("aria-label", "Review changes");
  if (style) {
    dialog.classList.add(style);
  }
  dialog.append(
    el(
      "footer",
      {},
      button("Cancel", null, () => dialog.close()),
      button(
        verb,
        "check",
        () => {
          dialog.close();
          callback();
        },
        "primary",
      ),
    ),
  );
}

function form(ctx, name, verb, build, save, { review, wide = false } = {}) {
  const trigger = document.activeElement?.getAttribute("aria-label");
  const content = el("div", { class: "body" });
  const error = el("p", { role: "alert", tabindex: -1 });
  const form = el("form", {}, content);
  const dialog = modal(name, form);
  dialog.classList.add("domain-form", "domain-task");
  if (wide) dialog.classList.add("domain-drawer");
  let dirty = false;
  const changed = () => {
    dirty = true;
    error.textContent = "";
  };
  const close = (onDiscard) => {
    if (!dirty) return dialog.close();
    const ask = modal(
      "Discard edits?",
      el("div", { class: "body" }, note("Unsaved changes to " + ctx.selected.name + " will be lost.")),
    );
    ask.classList.add("domain-form", "domain-task");
    ask.append(
      el(
        "footer",
        {},
        button("Keep editing", null, () => ask.close()),
        button(
          "Discard edits",
          null,
          () => {
            ask.close();
            dirty = false;
            dialog.close();
            if (typeof onDiscard === "function") onDiscard();
          },
          "danger",
        ),
      ),
    );
  };
  dialog.querySelector("header button").addEventListener(
    "click",
    (e) => {
      e.stopImmediatePropagation();
      close();
    },
    true,
  );
  dialog.oncancel = (e) => {
    e.preventDefault();
    close();
  };
  form.oninput = changed;
  form.onchange = changed;
  dialog.addEventListener(
    "click",
    (e) => {
      if (e.target.closest('[role="option"]')) changed();
    },
    true,
  );
  const before = (e) => {
    if (dirty) {
      e.preventDefault();
      e.returnValue = "";
    }
  };
  window.addEventListener("beforeunload", before);
  const navigate = (e) => {
    if (!dialog.open || !e.destination.sameDocument || e.navigationType !== "traverse") return;
    if (!dirty) return dialog.close();
    if (!e.cancelable) return;
    e.preventDefault();
    if (document.querySelectorAll("dialog[open]").length === 1)
      close(() => window.navigation.traverseTo(e.destination.key));
  };
  window.navigation?.addEventListener("navigate", navigate);
  dialog.addEventListener(
    "close",
    () => {
      window.removeEventListener("beforeunload", before);
      window.navigation?.removeEventListener("navigate", navigate);
    },
    { once: true },
  );
  const controls = build(changed);
  content.append(...controls, error);
  const submit = el("button", { type: "submit", class: "primary" }, verb);
  form.append(el("footer", {}, button("Cancel", null, close), submit));
  form.onsubmit = (e) => {
    e.preventDefault();
    error.textContent = "";
    try {
      const next = structuredClone(ctx.selected);
      next.behavior ??= {};
      const details = save(next, next.behavior);
      verify(ctx, next);
      const apply = () => {
        if (!dialog.open || ctx.signal.aborted) return;
        dirty = false;
        dialog.close();
        commit(ctx, next, ["workflow","rules"].includes(ctx.view) ? trigger : undefined);
      };
      if (review) return confirmation(verb, details, review, apply);
      apply();
    } catch (e) {
      error.textContent = e.message;
      error.focus();
    }
  };
  content.querySelector("input:not([type=checkbox]):not([readonly]),button")?.focus({ preventScroll: true });
}

function verify(ctx, next) {
  if (ctx.signal.aborted || !ctx.design.modules.includes(ctx.selected))
    throw Error("The selected module changed. Reopen the editor.");
  // The service chooses the adapter. The project owns the issuer and profiles.
  const modules = ctx.design.modules.map((m) => (m === ctx.selected ? next : m));
  checkModuleGroup(
    { ...ctx.design, modules },
    modules.filter((m) => (m.service || ctx.design.name) === (next.service || ctx.design.name)),
  );
}
function commit(ctx, next, trigger) {
  Object.assign(ctx.selected, next);
  const ready = ctx.refresh();
  ctx.announceDomainEdit();
  Promise.resolve(ready).then(() => {
    const root = document.querySelector(".domain-workbench");
    if (!root || !root.classList.contains("domain-" + ctx.view) || document.querySelector("dialog[open]"))
      return;
    const target =
      trigger &&
      Array.from(root.querySelectorAll("button")).find((b) => b.getAttribute("aria-label") === trigger);
    if (target) target.focus();
    else root.querySelector("h2")?.focus({ preventScroll: true });
  });
}
function remove(ctx, subject, description, mutate) {
  const next = structuredClone(ctx.selected);
  try {
    mutate(next.behavior);
    verify(ctx, next);
  } catch (e) {
    ctx.notify(e.message);
    return;
  }
  confirmation("Remove " + subject + "?", [note(description)], "Remove " + subject, () => {
    if (!ctx.signal.aborted) commit(ctx, next);
  });
}
function editTools(subject, edit, del) {
  return group(action("Edit " + subject, "pen", edit, "operation-edit"), action("Remove " + subject, "trash", del, "remove"));
}

// The local neighbourhood stays readable for dense workflows. The full list
// remains available below, including states outside the initial state's paths.
const inspectedStatus = new WeakMap();
// Workflow layouts are personal. Use the same stable project boundary as the
// schema editor and never put a workspace capability in browser storage.
const localWorkflowScope = crypto.randomUUID();

function statusDiagram(ctx, edges, initial, edit, mapTools) {
  const m = ctx.selected,
    states = m.statuses;
  const scope = ctx.workspace
    ? ["folder", ctx.workspace.projectScope || localWorkflowScope]
    : ["draft", ctx.state().serviceKey || "main", ctx.design.architecture?.project?.id || ctx.design.name];
  const owner = m.service || ctx.design.name;
  const id = (name) => "status:" + name;
  const reachable = workflowReachable(m);
  const destinations = new Map();
  for (const [name, action] of Object.entries(m.behavior?.customActions || {})) {
    for (const to of action.to || []) {
      if (!destinations.has(to)) destinations.set(to, []);
      destinations.get(to).push(name);
    }
  }
  const details = (state) =>
    [
      state === initial && tag("Initial", "active"),
      !reachable.has(state) && tag("Unreachable"),
      !edges[state]?.some((to) => to !== state) && tag("Terminal"),
      destinations.has(state) && tag("Action · " + destinations.get(state).join(", ")),
    ].filter(Boolean);
  const region = el("div", { class: "workflow-diagram", role: "region", "aria-label": "Workflow diagram" });
  const summary = el("p", { class: "domain-note", role: "status" });
  let active;
  ctx.signal.addEventListener("abort", () => active?.abort(), { once: true });
  function select(next, move) {
    if (ctx.signal.aborted) return;
    active?.abort();
    active = new AbortController();
    const { signal } = active;
    inspectedStatus.set(m, next);
    const previous = new Set(states.filter((s) => s !== next && edges[s]?.includes(next)));
    const following = new Set((edges[next] || []).filter((to) => to !== next));
    const left = [...previous].filter((s) => !following.has(s)),
      right = [...following].filter((s) => !previous.has(s));
    // A two-way transition needs two arrowheads but only one draggable card.
    for (const s of previous) if (following.has(s)) (left.length <= right.length ? left : right).push(s);
    const lanes = [left, [next], right].filter((l) => l.length);
    const board = el("div", { class: "flow-canvas flow-board" });
    const lines = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    lines.classList.add("connections");
    lines.setAttribute("aria-hidden", "true");
    board.append(lines);
    board.style.setProperty("--flow-columns", lanes.length);
    board.style.setProperty("--flow-rows", Math.max(1, left.length, right.length));
    const nodes = [],
      links = [];
    let camera, current;
    function link(from, to, offset) {
      const path = document.createElementNS(lines.namespaceURI, "path");
      path.setAttribute("data-link", String(links.length));
      links.push({ from, to, path, offset });
      lines.append(path);
    }
    for (const [column, lane] of lanes.entries()) {
      for (const [row, name] of lane.entries()) {
        const here = name === next,
          incoming = previous.has(name),
          outgoing = following.has(name);
        const badges = details(name);
        const caption = here
          ? "Selected status"
          : incoming && outgoing
            ? "Previous and next"
            : incoming
              ? "Previous"
              : "Next";
        let open;
        if (here) {
          if (states.length > 1) open = button("Edit paths", "pen", () => edit(next));
        } else {
          const label = outgoing ? "Follow " + next + " to " + name : "Inspect " + name + " before " + next;
          open = button(outgoing ? "Follow" : "Inspect", "arrow", () => select(name, true));
          open.setAttribute("aria-label", label);
          open.setAttribute("aria-description", [caption, ...badges.map((t) => t.textContent)].join(", "));
        }
        const grip = mapTools
          ? action("Move " + name, "grip", () => camera.select(id(name)), "map-grab")
          : null;
        const title = bold(name);
        title.title = name;
        const card = el(
          "article",
          {
            class: "flow-card" + (here ? " flow-current" : ""),
            "aria-label": name,
            "aria-current": here ? "true" : undefined,
            tabindex: -1,
          },
          el("header", {}, title, grip),
          el("div", { class: "flow-body" }, el("small", {}, caption), ...badges, open),
        );
        card.style.setProperty("--flow-column", column + 1);
        card.style.setProperty("--flow-row", row + 1);
        board.append(card);
        nodes.push({ id: id(name), label: name, card });
        if (here) current = card;
        if (incoming) link(name, next, outgoing ? -8 : 0);
        if (outgoing) link(next, name, incoming ? 8 : 0);
      }
    }
    // Work in board pixels so pan and zoom never detach links from cards.
    function draw() {
      const boxes = new Map(
        nodes.map(({ label, card }) => [
          label,
          {
            x: card.offsetLeft,
            y: card.offsetTop + card.offsetHeight / 2,
            right: card.offsetLeft + card.offsetWidth,
          },
        ]),
      );
      for (const { from, to, path, offset } of links) {
        const a = boxes.get(from),
          b = boxes.get(to);
        const forward = a.right <= b.x,
          reverse = b.right <= a.x;
        const start = forward ? a.right : a.x,
          end = reverse ? b.right : b.x;
        const bend = forward || reverse ? (start + end) / 2 : Math.min(start, end) - 17 - offset / 2;
        const arrow = reverse ? 6 : -6;
        path.setAttribute(
          "d",
          `M${start} ${a.y + offset} H${bend} V${b.y + offset} H${end} m${arrow} -5 l${-arrow} 5 ${arrow} 5`,
        );
      }
    }
    const choose = label(
      el("span", {}, "Inspect status"),
      picker("Inspect status", choices(states), next, (s) => select(s, true)),
    );
    choose.classList.add("flow-picker");
    summary.textContent =
      next +
      " · " +
      previous.size +
      " incoming · " +
      following.size +
      " outgoing" +
      (m.behavior?.workflowPolicy?.finalStatuses?.length
        ? " · Final statuses · " + m.behavior.workflowPolicy.finalStatuses.join(", ")
        : "") +
      (reachable.size !== states.length
        ? " · " + (states.length - reachable.size) + " unreachable from " + initial
        : "");
    const stage = el("div", { class: "flow-stage" }, board);
    const fullscreen = !!region.querySelector(".flow-stage.map-full");
    region.replaceChildren(stage, summary);
    if (mapTools) {
      camera = mapTools({
        board,
        nodes,
        signal,
        draw,
        initial: id(next),
        startFullScreen: fullscreen,
        key: "workflow." + JSON.stringify([...scope, owner, m.id || m.name, next]),
        searchLabel: "Search workflow statuses",
        searchHint: "Find status",
        results: (query) =>
          states.filter((s) => s.toLowerCase().includes(query)).map((label) => ({ id: id(label), label })),
        choose: ({ label }) => select(label, true),
      });
      camera.bar.prepend(choose);
      if (states.length <= 6) camera.bar.querySelector(".map-find").hidden = true;
      // Keep the selected status reachable when the desktop layout is opened
      // in a smaller window. Pan this viewport without moving the editor.
      const viewport = camera.frame.querySelector(".map-viewport");
      let width = Infinity;
      const observer = new ResizeObserver(() => {
        const shrinking = viewport.clientWidth < width;
        width = viewport.clientWidth;
        if (!shrinking || !board.classList.contains("map-free")) return;
        const status = (board.querySelector(".map-selected") || current).getBoundingClientRect();
        const view = viewport.getBoundingClientRect();
        if (status.left >= view.left && status.right <= view.right) return;
        viewport.scrollLeft += status.left - view.left - Math.max(6, (width - status.width) / 2);
      });
      observer.observe(viewport);
      signal.addEventListener("abort", () => observer.disconnect(), { once: true });
    } else {
      // Previously opened hosts may not yet serve the shared canvas controls.
      board.before(choose);
      const observer = new ResizeObserver(draw);
      for (const { card } of nodes) observer.observe(card);
      observer.observe(board);
      signal.addEventListener("abort", () => observer.disconnect(), { once: true });
    }
    if (move) {
      const target = current.querySelector(".flow-body button") || current;
      target.focus({ preventScroll: true });
      requestAnimationFrame(() => {
        if (signal.aborted || !target.isConnected || document.activeElement !== target) return;
        camera?.reveal(id(next), target);
        target.scrollIntoView({ block: "nearest", inline: "nearest" });
      });
    }
  }
  const selected = inspectedStatus.get(m);
  select(states.includes(selected) ? selected : initial, false);
  return region;
}

function workflow(ctx, files, mapTools) {
  const m = ctx.selected,
    states = m.statuses,
    edges = transitionsFor(m);
  const initial = m.behavior?.initialStatus || states[0];
  const add = () => {
    const name = input("", { required: "" });
    form(
      ctx,
      "Add status",
      "Add status",
      () => [
        label("Status name", name),
        note(states.length ? "A new status starts with no transitions." : "This becomes the initial status."),
      ],
      (next, b) => {
        const value = name.value.trim();
        if (
          !stateName.test(value) ||
          value in Object.prototype ||
          states.includes(value) ||
          states.length >= 32
        )
          throw Error("Use a unique status starting with a letter. A module can have 32 statuses.");
        next.statuses.push(value);
        b.transitions = { ...edges, [value]: [] };
      },
    );
  };
  const initialForm = () => {
    let start = initial;
    form(
      ctx,
      "Initial status",
      "Set initial status",
      () => [
        label(
          "New records start in",
          picker(
            "Initial status",
            choices(states.filter((s) => s !== "archived")),
            start,
            (v) => (start = v),
          ),
        ),
        note("Existing records keep their current status."),
      ],
      (next, b) => {
        if (
          m.fields.some((f) => [f.numbering?.reserveUntil, f.numbering?.voidOn].includes(start)) ||
          Object.values(b.customActions || {}).some((a) => a.to.includes(start))
        )
          throw Error("Choose an initial status outside action and numbering destinations.");
        b.initialStatus = start;
      },
    );
  };
  const edit = (from) => {
    const candidates = states.filter((s) => s !== from);
    const selected = new Set(edges[from]);
    form(
      ctx,
      "Transitions from " + from,
      "Save transitions",
      () => [
        note(
          "Choose which statuses can follow " +
            from +
            " in " +
            m.name +
            ". Leave all unchecked for a terminal status.",
        ),
        el(
          "div",
          { class: "domain-checks" },
          ...candidates.map((to) =>
            checkbox(to, selected.has(to), (v) => (v ? selected.add(to) : selected.delete(to)), true),
          ),
        ),
      ],
      (next, b) => {
        // Both runtimes treat a same-status update as a no-op. Preserve its
        // authored declaration when a different destination is edited.
        b.transitions = { ...edges, [from]: states.filter((s) => selected.has(s)) };
      },
      { wide: candidates.length > 6 },
    );
  };
  const changes = (from) => edges[from].filter((to) => to !== from);
  const rows = states.map((from) =>
    row(
      group(bold(from), from === initial ? tag("Initial", "active") : null),
      icon("arrow"),
      group(...(changes(from).length ? changes(from).map((to) => tag(to)) : [note("Terminal")])),
      states.length > 1 ? action("Edit transitions from " + from, "pen", () => edit(from)) : null,
    ),
  );
  const delivery = states.length > 1 && ctx.workflowDeliveries &&
    (ctx.workspace ? ctx.loadMembers : ctx.design.modules.some(n => (n.service || ctx.design.name) !== (m.service || ctx.design.name)));
  const problem = el("p", {role:"alert", class:"domain-note flow-delivery-error", hidden:true});
  const effects = delivery && button("Transition deliveries", "workflow", async () => {
    if (effects.hasAttribute("aria-busy")) return;
    effects.focus({preventScroll:true});
    effects.setAttribute("aria-busy", "true");
    effects.setAttribute("aria-disabled", "true");
    if (ctx.workspace) {
      effects.querySelector("span").textContent = "Checking service…";
      effects.setAttribute("aria-label", "Checking service…");
    }
    problem.hidden = true;
    try {
      await ctx.workflowDeliveries(ctx);
    } catch (err) {
      if (!ctx.signal.aborted) {
        problem.textContent = err.message;
        problem.hidden = false;
      }
    } finally {
      effects.querySelector("span").textContent = "Transition deliveries";
      effects.setAttribute("aria-label", "Transition deliveries");
      effects.removeAttribute("aria-disabled");
      effects.removeAttribute("aria-busy");
    }
  });
  if (effects) effects.dataset.returnKey = "transition-deliveries";
  const tools = group(
    files || null,
    effects || null,
    states.filter((s) => s !== "archived").length > 1 ? button("Initial status", null, initialForm) : null,
    button("Add status", "plus", add, "primary"),
  );
  const count = states.reduce((n, state) => n + changes(state).length, 0);
  return [
    panel(
      "Status transitions",
      "workflow",
      tools,
      states.length
        ? el("div", {}, problem, statusDiagram(ctx, edges, initial, edit, mapTools), list(rows))
        : list(rows, "Add a status to start the workflow. The first status is the starting point."),
      states.length,
    ),
    note(
      count +
        " allowed transition" +
        (count === 1 ? "" : "s") +
        " · Actions can reserve a destination so that ordinary status changes cannot reach it.",
    ),
  ];
}

function databaseIndexes(ctx, driver, references = false) {
  const title = references ? "Database foreign keys" : "Database indexes";
  const kind = references ? "references" : "indexes";
  const target = ctx.selected.name;
  const commands = (ctx.profile.runtime === "go" ? "kimepop-go" : "kimepop") + " " + kind + " plan " + target;
  const step = button("Migrations", "arrow", () => ctx.go("migrations"));
  const deployment = ctx.workspace?.deployment;
  if (deployment && !ctx.persisted)
    return panel(
      title,
      "db",
      step,
      note("Reopen this deployment to load its saved declarations."),
    );
  if (!ctx.workspace || !ctx.persisted)
    return panel(
      title,
      "db",
      ctx.workspace ? button("Review changes", "arrow", () => ctx.review()) : null,
      list([
        row(
          heading(
            ctx.workspace ? "Save the module first" : "After generation",
            ctx.workspace
              ? "Review the source changes, then inspect the database for a separate migration."
              : "Create the base schema, then open this project or run the command in its folder.",
          ),
          mono(commands),
        ),
      ]),
    );
  const revision = ctx.workspace.revision;
  // Two checkouts can have identical source but independent private journals.
  // An older host can still isolate receipts by the current folder session.
  const folder = ctx.workspace.projectScope || ctx.state().session;
  const previousKey = "kimepop." + kind + "." + (deployment ? deployment.id + "." : "") + revision + "." + target;
  const saved = previousKey + "." + folder;
  let previous;
  const scope = (database) =>
    [deployment?.tenant, database, deployment?.schema, target].filter(Boolean).join(" / ");
  const content = el("div", { class: "index-results" });
  const controls = group();
  const status = (text, alert = false) => el("p", { class: "empty", role: alert ? "alert" : "status" }, text);
  const inspect = button(references ? "Inspect foreign keys" : "Inspect database", "search", () => run("plan"));
  const buttons = (...items) => controls.replaceChildren(...items, ...(references ? [] : [step]));
  const request = async (action, extra = {}) => {
    const result = await ctx.request("/indexes", {
      action,
      target,
      revision,
      deploymentId: deployment?.id,
      ...(references ? {kind} : {}),
      ...extra,
    });
    if (
      result.deploymentId !== deployment?.id ||
      result.target !== target ||
      (references && result.kind !== kind) ||
      (action === "status"
        ? result.id !== extra.id ||
          result.kind !== kind ||
          result.revision !== revision ||
          !["complete", "pending", "unconfirmed", "rejected"].includes(result.status)
        : result.driver !== driver || (action === "apply" && !result.applied))
    )
      throw Error("Index details do not match the selected module and database.");
    return result;
  };
  const details = (item) => references ? item.field + " → " + item.to :
    Object.entries(item.fields)
      .map(([name, dir]) => name + (dir === 1 ? " ↑" : " ↓"))
      .join(" · ");
  const changes = (plan) => [
    ...plan.create.map((item) => ["Create", item]),
    ...plan.drop.map((item) => ["Drop", item]),
  ];
  function show(plan) {
    const actions = changes(plan);
    const checked = plan.records + (plan.records === 1 ? " record checked" : " records checked");
    const review = button(
      references ? "Review foreign keys" : "Review migration",
      "arrow",
      () => {
        const summary = actions.map(([verb, item]) =>
          references
            ? heading(details(item), "Create foreign key")
            : heading(verb + (item.unique ? " unique index" : " index") + " on " + details(item), item.name),
        );
        if (plan.refresh)
          summary.push(
            note(
              "Refresh public search keys on " +
                plan.refresh +
                " records. Record values and versions stay unchanged.",
            ),
          );
        if (plan.drop.some((item) => item.unique))
          summary.push(note("Removing a unique index can allow duplicate values."));
        if (references) summary.push(note("SQLite will enforce these links and prevent deletion of referenced targets. Removing a key requires a separate migration."));
        summary.push(note("Back up first and pause writes to prevent conflicts."));
        confirmation(
          references ? "Apply foreign keys?" : "Apply index migration?",
          [
            heading(
              scope(plan.database),
              references ? checked : plan.create.length + " to create · " + plan.drop.length + " to drop · " + checked,
            ),
            ...summary,
          ],
          references ? "Apply foreign keys" : "Apply index migration",
          () => run("apply", plan.id),
          "domain-index-review",
        );
      },
      "primary",
    );
    buttons(...(plan.id ? [review] : []), inspect);
    const current = plan.active.filter((item) => !plan.drop.some((d) => item.name === d.name));
    const rows = [...actions, ...current.map((item) => ["Active", item])].map(([verb, item]) =>
      row(
        heading(details(item), item.name),
        group(
          tag(references ? "Foreign key" : item.unique ? "Unique" : "Index"),
          tag(verb, verb === "Active" ? "active" : ""),
          action((references ? "Copy key ID " : "Copy index ID ") + item.name, "copy", async () => {
            try {
              await navigator.clipboard.writeText(item.name);
              ctx.notify(references ? "Key ID copied." : "Index ID copied.");
            } catch {
              ctx.notify("Select the ID and copy it manually.");
            }
          }),
        ),
      ),
    );
    const title = plan.applied
      ? "Migration verified"
      : plan.issues.length
        ? "Resolve issues first"
        : plan.id
          ? "Changes pending"
          : "Database verified";
    content.replaceChildren(
      list([
        row(
          heading(scope(plan.database), driver + " · " + checked),
          tag(title, "active"),
        ),
        ...plan.issues.map((message) => row(el("span", { role: "alert" }, message))),
        ...rows,
        ...(plan.refresh ? [row(heading("Refresh search keys", plan.refresh + " existing records"))] : []),
        ...(!rows.length ? [row(note(references ? "No eligible public, checked references with restricted deletion." : "No managed indexes for this module."))] : []),
      ]),
    );
  }
  function unknown(id, message) {
    controls.replaceChildren(button("Check status", "search", () => run("status", id)));
    content.replaceChildren(status(message, true));
  }
  async function run(action, id) {
    if (ctx.signal.aborted) return;
    controls.replaceChildren();
    content.replaceChildren(
      status(
        action === "apply"
          ? references ? "Applying foreign keys…" : "Applying index migration…"
          : action === "status"
            ? "Checking status…"
            : references ? "Inspecting installed keys…" : "Inspecting installed indexes…",
      ),
    );
    try {
      if (action === "apply") {
        try {
          sessionStorage.setItem(saved, id);
        } catch {
          throw Object.assign(Error("Enable session storage for migration recovery."), { httpStatus: 400 });
        }
      }
      const result = await request(action, { id, confirmed: action === "apply" });
      if ((action === "status" && result.status !== "pending") || action === "apply") {
        const key = id === previous ? previousKey : saved;
        if (sessionStorage.getItem(key) === id) sessionStorage.removeItem(key);
      }
      if (ctx.signal.aborted) return;
      if (action !== "status") return show(result);
      if (result.status === "pending") return unknown(id, "Migration running. Check status again.");
      buttons(inspect);
      content.replaceChildren(
        status(
          result.status === "complete"
            ? references ? "Migration verified. Inspect the database to see current keys." : "Migration verified. Inspect the database to see current indexes."
            : result.status === "rejected"
              ? "The plan changed. No changes were applied. Inspect the database again."
              : "Outcome unknown. Inspect the database before reviewing any further changes.",
        ),
      );
    } catch (error) {
      if (ctx.signal.aborted) return;
      if (
        action === "status" &&
        id === previous &&
        error.httpStatus === 422 &&
        error.message.startsWith("No matching migration receipt.")
      ) {
        // Keep the unscoped attempt for its original folder. The next step
        // here can only inspect the database, never submit the old review.
        buttons(inspect);
        content.replaceChildren(
          status("No matching receipt in this project. Inspect the database before continuing."),
        );
        return;
      }
      if (action === "status")
        return unknown(
          id,
          "Outcome unknown. Status unavailable. Check this migration again before continuing.",
        );
      if (
        id &&
        (!error.httpStatus ||
          error.httpStatus >= 500 ||
          /could not be verified|during installation/.test(error.message))
      )
        return unknown(id, "Outcome unknown. Check the original migration before continuing.");
      if (id) sessionStorage.removeItem(saved);
      buttons(inspect);
      content.replaceChildren(status(error.message, true));
    }
  }
  let id;
  try {
    id = sessionStorage.getItem(saved);
    if (!id) previous = sessionStorage.getItem(previousKey);
  } catch {}
  if (id) unknown(id, "A migration was submitted. Check its status before continuing.");
  else if (previous) run("status", previous);
  else {
    buttons(inspect);
    content.replaceChildren(
      status(references ? "Check public, single-value references that restrict deletion. Only links within this service are eligible." : "Inspect saved declarations against the connected database before applying changes."),
    );
  }
  return panel(title, "db", controls, content);
}

function tableMapping(ctx) {
  const m = ctx.selected,
    previous = m.behavior?.existingTable;
  const schema = input(previous?.schema || "", { required: "", maxLength: 63 }),
    table = input(previous?.table || "", { required: "", maxLength: 63 }),
    id = input(previous?.id || "", { required: "", maxLength: 63 }),
    version = input(previous?.version || "", { required: "", maxLength: 63 });
  const fields = m.fields.map((f) => [
    f,
    input(previous?.columns[f.name] || f.name, { required: "", maxLength: 63 }),
  ]);
  form(
    ctx,
    "Map existing table",
    "Review mapping",
    () => [
      note(
        "Use a PostgreSQL table owned by this service. Grant SELECT only on the source. The service reads current rows without copying data or altering the table.",
      ),
      grid(
        label("Source schema", schema),
        label("Source table", table),
        label("Primary key column", id),
        label("Version column", version),
      ),
      note(
        "Use a single text, UUID or integer primary key and a required integer version. Choose a distinct source column for every public field.",
      ),
      heading("Columns", m.name),
      grid(
        ...fields.map(([f, control]) =>
          label("Column for " + f.name, control, f.type + (f.required ? " · required" : " · optional")),
        ),
      ),
    ],
    (next, b) => {
      if (b.actions && !["list", "find"].every((a) => b.actions.includes(a)))
        throw Error("Enable List and Find in API endpoints before mapping.");
      const columns = Object.fromEntries(fields.map(([f, c]) => [f.name, c.value.trim()]));
      b.existingTable = {
        schema: schema.value.trim(),
        table: table.value.trim(),
        id: id.value.trim(),
        version: version.value.trim(),
        columns,
      };
      delete b.storage;
      b.actions = ["list", "find"];
      b.bulk = false;
      return [
        heading(schema.value + "." + table.value, "Read only · List and Find"),
        note(
          "This replaces generated write routes. Review access before generating. No SQL runs here. Startup stops if permissions, keys or column definitions differ.",
        ),
        list(
          [
            [id.value, "Record ID"],
            [version.value, "Version"],
            ...fields.map(([f, c]) => [c.value, f.name]),
          ].map(([column, name]) => row(heading(column), tag(name))),
        ),
      ];
    },
    { review: "Use mapping", wide: true },
  );
}

function storagePanel(ctx) {
  const m = ctx.selected;
  const mapped = m.behavior?.existingTable;
  const active = m.behavior?.storage === "relational";
  const existing = ctx.workspace?.design?.modules?.some((v) => v.name === m.name);
  const change = () => {
    let enabled = active;
    form(
      ctx,
      "Change storage",
      "Review storage",
      () => [
        checkbox("Use relational storage", enabled, (v) => (enabled = v), true),
        note(
          ctx.profile.runtime === "node"
            ? "Store public scalar values in typed columns. Set checked reference targets to relational storage first. Review and apply the migration before starting the service."
            : "Store public scalar values in typed columns. Metadata and protected values stay in the record envelope.",
        ),
        heading("Columns", m.name),
        list(
          m.fields.map((f) =>
            row(
              heading(f.name, f.type + (f.array ? "[]" : "")),
              tag(f.required ? "Required" : "Optional"),
              ...(f.options?.unique ? [tag("Unique")] : []),
            ),
          ),
        ),
        note(
          "Existing databases require a separate reviewed migration and backup. This choice never runs SQL.",
        ),
      ],
      (next, rules) => {
        if (enabled) rules.storage = "relational";
        else delete rules.storage;
        return [
          heading(m.name, enabled ? "Relational" : "Document"),
          note(
            enabled
              ? ctx.profile.runtime === "node" ? "Generate a typed table for the next migration." : "Generate a native table and a read view for this module."
              : "Use the default record store.",
          ),
        ];
      },
      { review: "Apply storage", wide: true },
    );
  };
  if (mapped)
    return panel(
      "Storage",
      "cube",
      existing ? null : button("Edit mapping", "pen", () => tableMapping(ctx)),
      list([
        row(
          heading(
            mapped.schema + "." + mapped.table,
            "Read only · " + mapped.id + " · version " + mapped.version,
          ),
          tag("PostgreSQL"),
        ),
        ...Object.entries(mapped.columns).map(([key, col]) => row(heading(key), mono(col))),
      ]),
    );
  return panel(
    "Storage",
    "cube",
    existing
      ? null
      : el(
          "div",
          { class: "actions" },
          button("Change storage", "pen", change),
          ctx.profile.runtime === "go" && ctx.profile.database === "postgres"
            ? button("Map existing table", "table", () => tableMapping(ctx))
            : null,
        ),
    list([
      row(
        heading(
          active ? "Relational" : "Document",
          existing
            ? "Changing an existing module requires a reviewed migration."
            : active
              ? "Typed columns with the record envelope for metadata."
              : "Default record store.",
        ),
      ),
    ]),
  );
}
function indexes(ctx) {
  const m = ctx.selected;
  const fields = m.fields.filter((f) => indexable(f, m)).map((f) => f.name);
  const items = m.behavior?.indexes || [];
  const driver = ctx.profile.runtime === "go" ? ctx.profile.database : ctx.profile.nodeDatabase;
  const support = indexSupport(ctx.profile.runtime + ":" + driver);
  const managed = managedIndexes(ctx.profile.runtime + ":" + driver);
  const unsupported = support === "unsupported";
  const isolated = !!ctx.workspace?.deployment;
  const subject = "index";
  const edit = (i) => {
    const existing = items[i];
    const pairs = existing ? Object.entries(existing.fields) : [[fields[0], 1]];
    let unique = !!existing?.options?.unique;
    const columns = el("div", { class: "domain-columns" });
    const warning = note("");
    warning.setAttribute("aria-live", "polite");
    const preview = indexPreview(ctx, driver, () => ({pairs, unique}));
    let conflict;
    function overlap() {
      const first = pairs[0][0];
      const field = defined.find((f) => f.name === first);
      let shared = 0, closest, reverse;
      conflict = "";
      for (const [j, item] of items.entries()) {
        if (j === i) continue;
        const columns = Object.entries(item.fields);
        let n = 0;
        while (n < Math.min(columns.length, pairs.length) && columns[n][0] === pairs[n][0]) n++;
        if (!n) continue;
        const aligned = n === columns.length && n === pairs.length;
        if (aligned && columns.every(([, dir], k) => pairs[k][1] === dir)) {
          conflict = "An index with those columns and directions already exists. Edit that index instead.";
          break;
        }
        const reversed = aligned && columns.every(([, dir], k) => pairs[k][1] === -dir);
        if (n > shared || reversed) {
          closest = (item.options?.unique ? "Unique" : "Index") + " (" +
            columns.map(([key, dir]) => key + (dir === 1 ? " ↑" : " ↓")).join(", ") + ")";
          reverse = reversed;
          shared = n;
        }
      }
      if (field && pairs.length === 1 && pairs[0][1] === 1 &&
          (!existing || Object.keys(existing.fields).length !== 1 || existing.fields[first] !== 1))
        conflict = "A field index on " + first + " already exists. Edit that field to change its uniqueness.";
      const guidance = managed && driver !== "mongodb"
        ? "This document adapter uses equality lookups. Check the query plan before adding another key."
        : reverse && driver === "postgres"
          ? "A PostgreSQL B-tree can scan backward for the reverse order. Check uniqueness and the query plan."
          : "Compare direction, uniqueness and query plans before keeping both.";
      warning.textContent = conflict || (closest || field
        ? (closest || "The field index") + " has the same leading column, " + first + ". " + guidance
        : "");
      warning.hidden = !warning.textContent;
      preview.invalidate(!!conflict);
    }
    const add = button("Add column", "plus", () => {
      pairs.push([fields.find((f) => !pairs.some(([name]) => name === f)), 1]);
      draw();
      columns.lastElementChild.querySelector("button").focus();
    });
    function draw() {
      columns.replaceChildren(
        ...pairs.map((pair, index) => {
          const pos = index + 1;
          const available = fields.filter((f) => !pairs.some((p, j) => j !== index && p[0] === f));
          const change = (delta) => {
            const dest = index + delta;
            [pairs[index], pairs[dest]] = [pairs[dest], pair];
            draw();
            columns.children[dest].querySelector("button").focus();
          };
          return el(
            "div",
            { class: "domain-column" },
            label(
              "Column " + pos,
              picker("Column " + pos, choices(available), pair[0], (v) => {
                pair[0] = v;
                draw();
                columns.children[index].querySelector("button").focus();
              }),
            ),
            label(
              "Direction " + pos,
              picker(
                "Direction " + pos,
                { 1: "Ascending", "-1": "Descending" },
                String(pair[1]),
                (v) => {
                  pair[1] = Number(v);
                  overlap();
                },
              ),
            ),
            group(
              index ? button("Earlier", null, () => change(-1))
                : pairs.length > 1 ? button("Later", null, () => change(1)) : null,
              pairs.length > 1
                ? action(
                    "Remove column " + pos,
                    "trash",
                    () => {
                      pairs.splice(index, 1);
                      draw();
                      columns.children[Math.min(index, pairs.length - 1)].querySelector("button").focus();
                    },
                    "remove",
                  )
                : null,
            ),
          );
        }),
      );
      overlap();
      add.disabled = pairs.length >= Math.min(8, fields.length);
    }
    draw();
    form(
      ctx,
      (existing ? "Edit " : "Add ") + "index",
      "Save " + subject,
      (changed) => {
        add.addEventListener("click", changed);
        columns.addEventListener("click", (e) => {
          if (e.target.closest("button:not(.picker)")) changed();
        });
        return [
          warning,
          note("The leading column is the first search key. Add columns in query order."),
          columns,
          add,
          checkbox("Unique combination", unique, (v) => { unique = v; overlap(); }, true),
          note("A unique index rejects duplicate combinations. Check existing records before applying."),
          preview.element,
        ];
      },
      (next, b) => {
        if (conflict) throw Error(conflict);
        b.indexes ??= [];
        b.indexes[i] = {
          fields: Object.fromEntries(pairs),
          ...(unique ? { options: { unique: true } } : {}),
        };
      },
      {wide:true},
    );
  };
  const rows = items.map(({ fields, options }, i) => {
    const name = Object.keys(fields).join(", ");
    return row(
      group(...Object.entries(fields).map(([k, d]) => tag(k + (d === 1 ? " ↑" : " ↓")))),
      tag(options?.unique ? "Unique" : "Index", options?.unique ? "active" : ""),
      isolated
        ? null
        : editTools(
            subject + " " + name,
            () => edit(i),
            () =>
              remove(
                ctx,
                subject,
                options?.unique
                  ? "Remove 1 unique index on " +
                      m.name +
                      " (" +
                      name +
                      "). Apply a separate migration to allow duplicates."
                  : "Remove 1 index on " +
                      m.name +
                      " (" +
                      name +
                      "). Existing database objects require a separate migration.",
                (b) => b.indexes.splice(i, 1),
              ),
          ),
    );
  });
  const empty = isolated
    ? "No composite indexes declared for this module."
    : unsupported
      ? "This Go storage adapter supports field uniqueness only. Choose PostgreSQL or SQLite for composite indexes."
      : !fields.length
        ? "Add a scalar field before defining an index."
        : "No custom indexes yet. Group fields that are queried or checked together.";
  const defined = m.fields.filter((f) => f.options?.index || f.options?.unique);
  return [
    ...(!isolated && ["postgres","sqlite"].includes(driver)
      ? [storagePanel(ctx)] : []),
    panel(
      "Composite indexes",
      "table",
      !isolated && fields.length && !unsupported
        ? button("Add index", "plus", () => edit(items.length), "primary")
        : null,
      list(rows, empty),
      items.length,
    ),
    panel(
      "Field indexes",
      "cube",
      isolated ? null : button("Edit fields", "pen", () => ctx.go("fields", m.name)),
      list(
        defined.map((f) => row(heading(f.name, f.type), tag(f.options.unique ? "Unique" : "Index"))),
        isolated
          ? "No field indexes declared for this module."
          : "No field indexes. Configure a field to index it individually.",
      ),
      defined.length,
    ),
    ...(managed && !isolated && driver === "sqlite" && ctx.profile.runtime === "node" &&
      ctx.workspace && ctx.persisted && m.fields.some(f => f.type === "ref")
      ? [databaseIndexes(ctx, driver, true)] : []),
    managed
      ? databaseIndexes(ctx, driver)
      : isolated
        ? ctx.profile.runtime === "go"
          ? panel(
              "Database indexes",
              "db",
              button("Review schema", "workflow", () => ctx.schemaMigration(false, "revision")),
              note(
                "This deployment uses native schema revisions. Review the prepared revision before applying changes.",
              ),
            )
          : note(
              "This deployment uses Mongoose schema indexes. Check existing MongoDB indexes before deploying schema changes.",
            )
        : note("Index changes enter the source review. Apply the matching migration before resuming writes."),
  ];
}

function formulas(ctx) {
  const m = ctx.selected;
  const entries = Object.entries(m.behavior?.computed || {});
  const eligible = (op, i, target) =>
    m.fields.filter(
      (f) =>
        formulaSource(f, m) &&
        !(op === "tierCharge" && m.behavior?.computed?.[f.name]) &&
        f.name !== target &&
        !!f.array === (op === "sum") &&
        operands(op, i).includes(f.type),
    );
  const available = Object.fromEntries(
    Object.entries(arithmetic).filter(([op]) =>
      (op!=="tierCharge" || eligible(op,1).length>1) &&
      Array.from({ length: arity(op) }, (_, i) => eligible(op, i).length).every(Boolean),
    ),
  );
  const edit = (key, original) => {
    let op = original?.op || Object.keys(available)[0];
    const args = [...(original?.args || [])];
    let rounding = original?.rounding || "exact";
    let target = key || "";
    const area = el("div", { class: "domain-columns" });
    const newName = input("", { placeholder: "total" });
    const precision = input("18", { inputmode: "numeric" }),
      scale = input("2", { inputmode: "numeric" });
    const outputType = () => (op === "addDays" ? "dateOnly" : "decimal");
    const rate = original?.rate;
    let currency=rate?.currency||"", unit=rate?.unit||"";
    const effective=input(rate?.effective||"",{placeholder:"YYYY-MM-DD",maxLength:10});
    let declared = original?.args[3] || "";
    const tolerance = input(rate?.tolerance ?? "0", {inputmode:"decimal", maxLength:27});
    const bandRow=(from,bps)=>({
      from:input(from,{inputmode:"decimal",maxLength:27}),
      bps:input(String(bps),{inputmode:"numeric",maxLength:5}),
    });
    const bands=rate?.bands.map(b=>bandRow(b.from,b.bps))||[bandRow("0","")];
    const tiers=el("div",{class:"domain-columns"});
    let origin = rate?.origin || "";
    const authority = input(rate?.authority || "", { maxLength: 96 });
    const reference = input(rate?.reference || "", { maxLength: 96 });
    const citations = el("div", { class: "domain-columns" });
    const amount = input("", { inputmode: "decimal", maxLength: 39 });
    const trace = el("div", { class: "domain-label", role: "status", "aria-atomic": "true" });
    const readRate = () => ({
      currency, unit, effective: effective.value.trim(),
      ...(origin ? { origin } : {}),
      ...(origin === "external" ? { authority: authority.value.trim(), reference: reference.value.trim() } : {}),
      ...(declared ? { tolerance: tolerance.value.trim() } : {}),
      bands: bands.map(b => ({
        from: b.from.value.trim(),
        bps: /^[0-9]{1,5}$/.test(b.bps.value) ? Number(b.bps.value) : null,
      })),
    });
    function showSource() {
      citations.replaceChildren(...(origin === "external" ? [
        grid(label("Approving authority", authority), label("Document reference", reference)),
        note("Check this version against the original document. Kimepop records the citation and cannot verify approval."),
      ] : []));
      citations.hidden = origin !== "external";
      refreshTrace();
    }
    function refreshTrace() {
      trace.replaceChildren();
      if (op !== "tierCharge" || !amount.value.trim()) return;
      const [width, places] = target
        ? (m.fields.find(f => f.name === target)?.arg || "").split(",")
        : [precision.value.trim(), scale.value.trim()];
      try {
        if (!/^\d{1,2}$/.test(width) || !/^\d{1,2}$/.test(places))
          throw Error("Check result precision and decimal places.");
        const ex = rateExample(readRate(), amount.value.trim(), rounding, Number(width), Number(places));
        trace.append(
          el("small", {}, "Minimum " + ex.minimum + " · " + ex.bps + " basis points · " + roundings[rounding]),
          bold(ex.exact + " → " + ex.result + " " + currency),
        );
      } catch (error) {
        trace.append(note(error.message));
      }
    }
    area.addEventListener("input", refreshTrace);
    // Keep copies independent of the source module and its approval history.
    const schedules = new Map();
    for (const source of ctx.design.modules) {
      if ((source.service || ctx.design.name) !== (m.service || ctx.design.name)) continue;
      for (const [field, rule] of Object.entries(source.behavior?.computed || {})) {
        if (rule.op !== "tierCharge" || (source === m && field === key)) continue;
        const id = source.name + "." + field + " · v" + rule.version + " · " + rule.rate.currency + " / " + rule.rate.unit;
        schedules.set(id, rule);
      }
    }
    function copySchedule(id) {
      const rule = schedules.get(id);
      if (!rule) return;
      currency = rule.rate.currency;
      unit = rule.rate.unit;
      effective.value = rule.rate.effective;
      rounding = rule.rounding || "exact";
      origin = "";
      authority.value = reference.value = "";
      bands.splice(0, bands.length, ...rule.rate.bands.map(b => bandRow(b.from, b.bps)));
      renderBands();
      draw();
      effective.focus();
    }
    function renderBands(){
      const add=button("Add tier","plus",()=>{
        bands.push(bandRow("",""));
        renderBands();
        bands.at(-1).from.focus();
      });
      add.disabled=bands.length>=24;
      refreshTrace();
      tiers.replaceChildren(...bands.map((band,i)=>el("div",{class:"domain-columns"},
        grid(label("Minimum "+(i+1),band.from),label("Rate "+(i+1)+" in basis points",band.bps)),
        ...(i?[button("Remove tier "+(i+1),"minus",()=>{
          bands.splice(i,1);
          effective.dispatchEvent(new Event("change",{bubbles:true}));
          renderBands();
          bands.at(-1).bps.focus();
        })]:[])
      )),add);
    }
    renderBands();
    function draw() {
      const targetFields = m.fields.filter(
        (f) =>
          f.type === outputType() &&
          formulaTarget(f, m) &&
          (f.name === key || !m.behavior?.computed?.[f.name]),
      );
      if (!key && !targetFields.some((f) => f.name === target)) target = "";
      const output = key
        ? heading("Calculated field", key)
        : label(
            "Result",
            picker(
              "Result",
              { "": "New " + outputType() + " field", ...choices(targetFields.map((f) => f.name)) },
              target,
              (v) => {
                target = v;
                draw();
              },
            ),
          );
      const fields = Array.from({ length: arity(op) }, (_, i) => {
        const names = eligible(op, i, target).map((f) => f.name);
        if (!names.includes(args[i])) args[i] = names[op==="tierCharge"&&i?i-1:i] || names[0];
        const name =
          op === "if"
            ? ["Condition", "If true", "If false"][i]
            : op === "addDays"
              ? ["Date", "Days"][i]
              : op === "tierCharge" ? ["Amount field","Currency field","Unit field"][i]
              : op === "countShare" ? ["Count","Total"][i]
              : op === "basisPoints" ? ["Numerator","Denominator"][i] : "Operand " + (i + 1);
        return names.length
          ? label(
              name,
              picker(name, choices(names), args[i], (v) => (args[i] = v)),
            )
          : note("No compatible field for " + name + ". Choose another result.");
      });
      const declarations = eligible("tierCharge", 3, target)
        .filter(f => !m.behavior?.computed?.[f.name]).map(f => f.name);
      area.replaceChildren(
        output,
        ...(!target
          ? [
              label("New field name", newName),
              ...(op === "addDays"
                ? []
                : [grid(label("Precision", precision), label("Decimal places", scale))]),
            ]
          : []),
        grid(...fields),
        ...(op==="tierCharge"?[
          heading("Rate schedule", "The highest matching minimum applies to the full amount. 100 basis points equal 1%. Round once at the end."),
          ...(schedules.size ? [
            label("Copy schedule", picker("Copy schedule", choices([...schedules.keys()]), "", copySchedule)),
            note("Copying replaces the tiers, currency, unit, date and rounding. The copy starts as a proposal. Your reconciliation settings stay the same."),
          ] : []),
          label("Schedule source", picker("Schedule source",
            { "": "Proposed", fictional: "Fictional", external: "External approval on file" },
            origin, value => { origin = value; showSource(); })),
          citations,
          grid(label("Currency code",picker("Currency code",choices(rateCurrencies),currency,v=>{ currency=v; refreshTrace(); })),
            label("Billing unit",picker("Billing unit",choices(billingUnits),unit,v=>{ unit=v; refreshTrace(); }))),
          label("Effective from in UTC",effective),
          note("The server uses the record creation date. Earlier records without a rate are rejected. Existing priced records retain their rate schedule."),
          tiers,
          ...(declarations.length > 1 || declared ? [
            heading("Reconciliation","Compare a separate declared charge with the final rounded charge in the same currency. The server rejects larger differences."),
            grid(label("Declared charge", picker("Declared charge",
              {"":"Skip comparison", ...choices(declarations)}, declared, value => {
                declared = value;
                tolerance.disabled = !declared;
                refreshTrace();
              })),
              label("Allowed difference", tolerance))
          ] : [])
        ]:[]),
        ...(op==="countShare"?[note("Use a nonnegative count up to the total. The total must be positive. The result is in basis points.")]:[]),
        ...(op==="basisPoints"?[note("Divide the numerator by the denominator and multiply by 10,000. Round once to the result scale. Zero denominators are rejected.")]:[]),
      );
      tolerance.disabled = !declared;
      if (op !== "addDays")
        area.append(
          label(
            "Rounding",
            picker("Rounding", roundings, rounding, (v) => { rounding = v; refreshTrace(); }),
          ),
        );
      if (op === "tierCharge") {
        area.append(heading("Check a calculation", "Preview the charge before reconciliation. Example amounts stay out of your design."),
          label("Example amount", amount), trace);
        showSource();
      }
    }
    draw();
    const ops = Object.fromEntries(
      Object.entries(available).filter(
        ([name]) => !key || (name === "addDays") === (original.op === "addDays"),
      ),
    );
    form(
      ctx,
      key ? "Edit formula" : "Add formula",
      "Save formula",
      () => [
        label(
          "Operation",
          picker("Operation", ops, op, (v) => {
            op = v;
            args.length = 0;
            draw();
          }),
        ),
        area,
        note(
          "The service calculates this field on writes. The service owns the result. Existing records need a reviewed recalculation.",
        ),
      ],
      (next, b) => {
        const output = target || newName.value.trim();
        if (!target) {
          if (!stateName.test(output) || next.fields.some((f) => f.name === output))
            throw Error("Use a unique field name.");
          const f = field(output, outputType());
          if (op !== "addDays") f.arg = precision.value.trim() + "," + scale.value.trim();
          next.fields.push(f);
        }
        b.computed ??= {};
        if (output in Object.prototype) throw Error("Use a different field name.");
        b.computed[output] = {
          op,
          args: [...args.slice(0, arity(op)), ...(op==="tierCharge" && declared ? [declared] : [])],
          ...(op === "tierCharge" ? {rate: readRate()} : {}),
          ...(op === "addDays" ? {} : { rounding }),
          version: (original?.version || 0) + 1,
        };
        return [
          note(
            "Make " +
              m.name +
              "." +
              output +
              " server-calculated on future writes. Existing records keep their current values until recalculated.",
          ),
        ];
      },
      { wide: true },
    );
  };
  function calculationOrder() {
    const fields = new Map(m.fields.map(f => [f.name, f]));
    const formulas = m.behavior.computed;
    const describe = key => {
      const f = fields.get(key);
      return key + " · " + f.type + (f.array ? "[]" : "") + (f.type === "decimal" ? " (" + f.arg + ")" : "");
    };
    const body = el("div", { class: "body" });
    try {
      const ordered = orderedFormulas(fields, formulas, m);
      body.append(note("The server calculates " + m.name + " in this order. Later steps use the saved precision of earlier results."),
        list(ordered.map((key, i) => {
          const c = formulas[key];
          return row(el("div", { class: "domain-label" },
            bold((i + 1) + ". " + arithmetic[c.op] + " · v" + c.version),
            mono(c.args.join(", ") + " → " + key),
            el("small", {}, c.args.map(describe).join(" · ")),
            el("small", {}, describe(key) + (c.rounding ? " · " + roundings[c.rounding] : "")),
          ));
        })));
    } catch (error) {
      body.append(el("p", { role: "alert" }, error.message));
    }
    const dialog = reviewDrawer("Calculation order", body);
    dialog.append(el("footer", {}, button("Done", null, () => dialog.close())));
  }
  const rows = entries.map(([name, c]) =>
    row(
      heading(name, "Version " + c.version + (c.rate ? " · " +
        (c.rate.origin === "external" ? "External reference · " + c.rate.authority + " · " + c.rate.reference :
          c.rate.origin === "fictional" ? "Fictional" : "Proposed") : "")),
      group(mono(arithmetic[c.op] + "(" + c.args.join(", ") + ")"), tag(roundings[c.rounding] || "Exact")),
      editTools(
        "formula " + name,
        () => edit(name, c),
        () =>
          remove(
            ctx,
            "formula",
            "Remove the formula for " +
              m.name +
              "." +
              name +
              ". The field stays in the schema and becomes writable.",
            (b) => delete b.computed[name],
          ),
      ),
    ),
  );
  const can = Object.keys(available).length;
  return [
    panel(
      "Calculated values",
      "integer",
      group(
        entries.length ? button("Calculation order", "table", calculationOrder) : null,
        ctx.workspace && ctx.persisted && entries.length && !m.name.includes("/")
          ? button("Review stored results", "table", () => ctx.schemaMigration(false, "formulas"))
          : null,
        can
          ? button("Add formula", "plus", () => edit(), "primary")
          : button("Edit fields", "pen", () => ctx.go("fields", m.name)),
      ),
      list(
        rows,
        can
          ? "No formulas yet. Calculate a value from existing fields."
          : "Add an integer or fixed-precision decimal field to start a calculation.",
      ),
      entries.length,
    ),
    note(
      "Use decimal, percentage or integer operands for exact arithmetic. Date calculations take a date and a whole number of days.",
    ),
  ];
}
// The target determines the wire type. A developer can expose a different
// argument name, but cannot turn an assignment into executable source.
function canAssign(m, f) {
  return (
    assignable(f, m.behavior) &&
    (!m.lockedAssignments || (Array.isArray(m.lockedAssignments) && !m.lockedAssignments.includes(f.name)))
  );
}
function assignmentEditor(m, a, changed) {
  const fields = m.fields.filter((f) => canAssign(m, f));
  const entries = Object.entries(a?.set || {}).map(([target, expr]) => ({
    target,
    source: expr === "now" ? "now" : typeof expr === "string" ? "input" : "constant",
    arg: typeof expr === "string" && expr.startsWith("input.") ? expr.slice(6) : target,
    value: typeof expr === "string" ? "" : (expr?.literal ?? String(expr)),
  }));
  const block = el("div", { class: "domain-columns" });
  const get = (name) => fields.find((f) => f.name === name);
  const add = button("Add assignment", "plus", () => {
    const target = fields.find((f) => !entries.some((e) => e.target === f.name)).name;
    entries.push({ target, source: "input", arg: target, value: "" });
    changed();
    draw(entries.length - 1);
  });
  const draw = (focus) => {
    add.disabled = entries.length >= Math.min(fields.length, 16);
    block.replaceChildren(
      ...entries.map((item, index) => {
        const n = index + 1;
        const field = get(item.target);
        const del = action(
          "Remove assignment " + n,
          "trash",
          () => {
            entries.splice(index, 1);
            changed();
            draw(Math.min(index, entries.length - 1));
          },
          "remove",
        );
        if (!field)
          return group(
            note("The field " + item.target + " is unavailable. Remove the assignment or restore the field."),
            del,
          );
        const names = Object.fromEntries(
          fields
            .filter((f) => !entries.some((e) => e !== item && e.target === f.name))
            .map((f) => [f.name, f.name + " · " + f.type]),
        );
        const sources = { input: "Required input" };
        if (field.type === "date") sources.now = "Current time";
        if (["integer", "number", "boolean", "enum"].includes(field.type)) sources.constant = "Fixed value";
        const target = picker("Target field " + n, names, item.target, (name) => {
          if (item.arg === item.target) item.arg = name;
          item.target = name;
          item.source = "input";
          item.value = "";
          changed();
          draw(index);
        });
        const source = picker("Value source " + n, sources, item.source, (kind) => {
          item.source = kind;
          changed();
          draw(index);
        });
        let control;
        if (item.source === "now") control = note("Saved in UTC when the action runs.");
        else if (item.source === "constant" && field.type === "enum") {
          const values = field.arg.split(",");
          if (!item.value) item.value = values[0];
          control = label(
            "Fixed value " + n,
            picker("Fixed value " + n, choices(values), item.value, (v) => (item.value = v)),
          );
        } else if (item.source === "constant" && field.type === "boolean") {
          if (!item.value) item.value = "false";
          control = label(
            "Fixed value " + n,
            picker("Fixed value " + n, { false: "False", true: "True" }, item.value, (v) => (item.value = v)),
          );
        } else {
          const arg = item.source === "input";
          const value = input(arg ? item.arg : item.value, {
            required: "",
            maxlength: arg ? 63 : 32,
            ...(arg ? {} : { inputmode: "decimal" }),
          });
          value.oninput = () => (item[arg ? "arg" : "value"] = value.value);
          control = label((arg ? "Input name " : "Fixed value ") + n, value);
        }
        return el(
          "div",
          { class: "domain-assignment" },
          group(heading("Assignment " + n, field.type), del),
          label("Target field " + n, target),
          grid(label("Value source " + n, source), control),
          item.source === "input" && field.type === "enum"
            ? note("Accepted values · " + field.arg.split(",").join(", "))
            : null,
        );
      }),
    );
    if (focus !== undefined) {
      const row = block.children[focus];
      (row?.querySelector(".picker") || row?.querySelector(".remove") || add).focus();
    }
  };
  draw();
  return {
    controls: fields.length
      ? [
          heading(
            "Field assignments",
            "Choose a target to set the input type. Only public, editable fields are listed.",
          ),
          block,
          add,
        ]
      : [],
    serialize() {
      const request = Object.create(null),
        set = Object.create(null);
      for (const { target, source, arg, value } of entries) {
        const type = get(target)?.type;
        if (!type) throw Error("Review the assignment to " + target + ".");
        if (source === "input") {
          const key = arg.trim();
          if (request[key] && request[key].type !== type)
            throw Error("Use different input names for different types.");
          request[key] = {
            type,
            required: true,
            ...(type === "enum" ? { values: get(target).arg.split(",") } : {}),
          };
          set[target] = "input." + key;
        } else if (source === "now") set[target] = "now";
        else if (type === "enum") set[target] = { literal: value };
        else if (type === "boolean") set[target] = value === "true";
        else {
          if (!/^-?\d+(\.\d+)?$/.test(value.trim())) throw Error("Enter a number for " + target + ".");
          set[target] = Number(value);
        }
      }
      return {
        ...(Object.keys(request).length ? { input: request } : {}),
        ...(entries.length ? { set } : {}),
      };
    },
  };
}

const wireType = (f) => (f.type === "enum" ? "enum · " + f.values.join(", ") : f.type);
function assignmentSummary(a) {
  return Object.entries(a.set || {}).map(
    ([name, v]) =>
      name +
      " ← " +
      (v === "now"
        ? "Current time"
        : typeof v === "string"
          ? v + " (" + wireType(a.input[v.slice(6)]) + ")"
          : (v?.literal ?? String(v))),
  );
}

const queryResult = { workflow: "Workflow catalog", transitions: "Transitions by stage" };
const stageQuery = (stage) => "?stage=" + encodeURIComponent(stage);

function transitionExample(m, action) {
  const initial = m.behavior?.initialStatus || m.statuses[0];
  const output = el("div", { class: "domain-label", "aria-live": "polite" });
  const render = (stage) => {
    const destinations = transitionsFor(m)[stage].filter((s) => s !== stage);
    output.replaceChildren(
      mono("GET /" + routePath(m) + "/" + action.path + stageQuery(stage)),
      mono(JSON.stringify({ stage, destinations, terminal: !destinations.length })),
    );
  };
  render(initial);
  return [
    heading("Example response", "Declared transitions only. Access and record checks run separately."),
    label("Example stage", picker("Example stage", choices(m.statuses), initial, render)),
    output,
  ];
}

function recordQueries(ctx) {
  const m = ctx.selected,
    b = m.behavior || {};
  const entries = Object.entries(b.customActions || {}).filter(([, a]) => a.builtin === "records");
  const available = (kind) => m.fields.filter((f) => queryField(f, kind, m));
  const blocked = m.lockedViews?.includes("actions")
    ? "Review authored actions in this module’s source spec."
    : !(b.actions || defaultOperations(m)).includes("list")
      ? "Enable List in Standard operations to run permission-checked record queries."
      : !available("filters").length
        ? "Add a public string, enum or boolean field to filter this module."
        : "";
  const details = (key, a) => {
    const { filters, columns, limit } = a.projection;
    const describe = (alias, name) =>
      mono(alias + " ← " + name + " · " + m.fields.find((f) => f.name === name)?.type);
    return [
      heading(m.name + " · " + key, "GET /" + routePath(m) + "/" + a.path),
      heading("Required permissions", a.permission + " + " + modulePerm(m, "read")),
      heading("Query parameters", "Supply all parameters once. Each value must match exactly."),
      ...Object.entries(filters).map(([alias, name]) => describe(alias, name)),
      heading(
        "Response fields",
        "data.items contains up to " + limit + " active records visible to the caller.",
      ),
      ...Object.entries(columns).map(([alias, name]) => describe(alias, name)),
      note("data.truncated is true when more visible records match."),
    ];
  };
  function inspect(key, a) {
    const d = reviewDrawer(key + " endpoint", el("div", { class: "body" }, ...details(key, a)));
    d.append(
      el(
        "footer",
        {},
        button("Close preview", null, () => d.close()),
      ),
    );
  }
  function edit(key, existing) {
    const projection = existing?.projection;
    const name = input(key || "", { placeholder: "lookupByCode", required: "" });
    if (key) name.readOnly = true;
    const path = input(existing?.path || "", { required: "" });
    const permission = input(existing?.permission || "", { required: "", maxlength: 128 });
    const limit = input(projection?.limit ?? 20, {
      required: "",
      inputmode: "numeric",
      maxlength: 2,
      pattern: "[0-9]{1,2}",
    });
    const auto = new Set([path, permission]);
    for (const control of auto) control.oninput = () => auto.delete(control);
    name.oninput = () => {
      const value = name.value.trim();
      if (auto.has(path)) path.value = slug(value);
      if (auto.has(permission)) permission.value = value ? entity(m) + ":" + value : "";
    };
    const maps = {};
    function mapping(kind, changed) {
      const filtering = kind === "filters";
      const fields = available(kind);
      const first = fields[0].name;
      const pairs = projection ? Object.entries(projection[kind]) : [[first, first]];
      const max = Math.min(fields.length, filtering ? 4 : 8);
      const rows = el("div", { class: "domain-columns" });
      const unused = (current) =>
        fields.filter((f) => !pairs.some((pair) => pair !== current && pair[1] === f.name));
      const add = button(filtering ? "Add filter" : "Add response field", "plus", () => {
        const next = unused()[0].name;
        pairs.push([next, next]);
        changed();
        draw(pairs.length - 1);
      });
      const fieldTitle = filtering ? "Filter field " : "Response field ";
      function draw(focus) {
        add.disabled = pairs.length >= max;
        rows.replaceChildren(
          ...pairs.map((pair, i) => {
            const number = i + 1;
            const alias = input(pair[0], { required: "" });
            alias.oninput = () => (pair[0] = alias.value);
            const field = picker(
              fieldTitle + number,
              Object.fromEntries(unused(pair).map((f) => [f.name, f.name + " · " + f.type])),
              pair[1],
              (value) => {
                if (pair[0] === pair[1]) pair[0] = value;
                pair[1] = value;
                changed();
                draw(i);
              },
            );
            const drop = action(
              "Remove " + fieldTitle.toLowerCase() + number,
              "trash",
              () => {
                pairs.splice(i, 1);
                changed();
                draw(Math.min(i, pairs.length - 1));
              },
              "remove",
            );
            return el(
              "div",
              { class: "domain-column query-pair" },
              label(fieldTitle + number, field),
              label((filtering ? "Parameter " : "Response key ") + number, alias),
              pairs.length > 1 ? drop : null,
            );
          }),
        );
        if (focus !== undefined) rows.children[focus].querySelector(".picker").focus();
      }
      draw();
      maps[kind] = () => {
        const entries = pairs.map(([alias, field]) => [alias.trim(), field]);
        const map = Object.fromEntries(entries);
        if (Object.keys(map).length !== entries.length)
          throw Error(filtering ? "Use unique parameters." : "Use unique response keys.");
        return map;
      };
      return el(
        "div",
        { class: "domain-assignment query-section" },
        group(heading(filtering ? "Required filters" : "Response fields"), add),
        rows,
      );
    }
    form(
      ctx,
      (key ? "Edit" : "Add") + " record query",
      "Review record query",
      (changed) => [
        grid(label("Query name", name), label("GET path segment", path)),
        grid(label("Required permission", permission), label("Result limit", limit)),
        note(
          "Require " +
            modulePerm(m, "read") +
            " and the query permission. Set the result limit from 1 to 50.",
        ),
        mapping("filters", changed),
        mapping("columns", changed),
        note("Match all filters exactly. Choose a camelCase parameter or response key for each field."),
      ],
      (next, rules) => {
        const k = name.value.trim();
        rules.customActions ??= {};
        if (!key && k in rules.customActions) throw Error("Choose a unique action name.");
        const item = {
          builtin: "records",
          target: "query",
          from: [],
          to: [],
          method: "GET",
          path: path.value.trim(),
          permission: permission.value.trim(),
          projection: { filters: maps.filters(), columns: maps.columns(), limit: Number(limit.value) },
        };
        rules.customActions[k] = item;
        const review = details(k, item);
        if (existing)
          review.push(
            heading(
              "Previous endpoint",
              "GET /" + routePath(m) + "/" + existing.path + " · " + existing.permission,
            ),
            note("Check clients and role grants before deploying these changes."),
          );
        return review;
      },
      { review: "Apply record query", wide: true },
    );
  }
  const rows = entries.map(([key, a]) =>
    operationRow(
      key,
      heading(key, "GET /" + routePath(m) + "/" + a.path),
      heading("Permissions", a.permission + " + " + modulePerm(m, "read")),
      group(
        action("Inspect " + key + " endpoint", "url", () => inspect(key, a)),
        ...(blocked
          ? []
          : [
              action("Edit record query " + key, "pen", () => edit(key, a), "operation-edit"),
              action(
                "Remove record query " + key,
                "trash",
                () =>
                  remove(
                    ctx,
                    "record query",
                    "Remove 1 query from " +
                      m.name +
                      " · " +
                      key +
                      ". Clients will lose GET /" +
                      routePath(m) +
                      "/" +
                      a.path +
                      ".",
                    (rules) => delete rules.customActions[key],
                  ),
                "remove",
              ),
            ]),
      ),
    ),
  );
  return panel(
    "Record queries",
    "table",
    blocked ? null : button("Add record query", "plus", () => edit()),
    list(rows, blocked || "Filter active records and choose the fields returned by a custom GET endpoint."),
    entries.length,
  );
}

function serviceActions(ctx) {
  const m = ctx.selected;
  const entries = Object.entries(m.behavior?.customActions || {}).filter(
    ([, a]) => a.builtin && a.builtin !== "records",
  );
  function edit(kind, key, a) {
    const query = kind !== "publish";
    const detail = note("");
    function describe(value) {
      kind = value;
      detail.textContent =
        kind === "transitions"
          ? "Require one stage from the workflow. Return its destinations and whether it is terminal."
          : "Return the declared statuses and starting status without reading any records.";
    }
    if (query) describe(kind);
    const name = input(key || "", { placeholder: query ? "stages" : "requestReview", required: "" });
    if (key) name.readOnly = true;
    const path = input(a?.path || "", { required: "" });
    const permission = input(a?.permission || "", { maxlength: 128, required: "" });
    const event = input(a?.event || "", { maxlength: 96, required: "" });
    const generated = new Set([permission, path, event]);
    for (const el of generated) el.oninput = () => generated.delete(el);
    name.oninput = () => {
      const id = name.value.trim();
      if (generated.has(path)) path.value = slug(id);
      if (generated.has(permission)) permission.value = entity(m) + ":" + id;
      if (generated.has(event)) event.value = slug(id).replaceAll("-", "_").toUpperCase();
    };
    const verb = query ? "GET" : "POST";
    const type = query ? "query" : "event";
    form(
      ctx,
      (key ? "Edit " : "Add ") + (query ? "workflow query" : "collection event"),
      "Review " + type,
      () => [
        ...(query
          ? [
              key
                ? heading(queryResult[kind])
                : label("Query result", picker("Query result", queryResult, kind, describe)),
              detail,
            ]
          : [
              heading(
                "Publish a module event",
                "Accept a required reason of up to 180 characters and publish one event. The action does not change records.",
              ),
            ]),
        label(query ? "Query name" : "Action name", name),
        label(verb + " path segment", path),
        ...(query ? [] : [label("Event", event)]),
        label("Required permission", permission),
        note(
          query
            ? "This describes the workflow. The service still decides which transitions an actor may perform."
            : "Use a dedicated permission. Keep sensitive data out of event reasons. Subscribers run according to your project configuration.",
        ),
      ],
      (next, b) => {
        const k = name.value.trim();
        b.customActions ??= {};
        if (!key && k in b.customActions) throw Error("Choose a unique action name.");
        const item = {
          builtin: kind,
          target: query ? "query" : "collection",
          from: [],
          to: [],
          method: verb,
          path: path.value.trim(),
          permission: permission.value.trim(),
          ...(query ? {} : { event: event.value.trim() }),
        };
        b.customActions[k] = item;
        return [
          heading(
            m.name + " · " + k,
            verb +
              " /" +
              routePath(m) +
              "/" +
              item.path +
              (kind === "transitions" ? stageQuery(m.behavior?.initialStatus || m.statuses[0]) : ""),
          ),
          heading("Required permission", (a?.permission || "New endpoint") + " → " + item.permission),
          query ? heading("Statuses", m.statuses.join(", ")) : heading("Published event", item.event),
          note(
            kind === "transitions"
              ? "Each request requires a stage. The response includes its destinations and terminal flag."
              : query
                ? "Returns the workflow catalog."
                : "Each accepted request publishes an event with its reason. Delivery to external subscribers is separate.",
          ),
        ];
      },
      { review: "Apply " + type },
    );
  }
  const rows = entries.map(([name, a]) =>
    operationRow(
      name,
      heading(name, a.method + " /" + routePath(m) + "/" + a.path),
      group(
        tag(a.target === "query" ? queryResult[a.builtin] : "Event", "active"),
        ...(a.event ? [mono(a.event)] : []),
      ),
      heading("Permission", a.permission),
      editTools(
        "module action " + name,
        () => edit(a.builtin, name, a),
        () =>
          remove(
            ctx,
            "endpoint",
            "Remove 1 endpoint from " +
              m.name +
              " · " +
              name +
              " (" +
              a.method +
              " /" +
              a.path +
              "). Clients calling this path will lose access.",
            (b) => delete b.customActions[name],
          ),
      ),
    ),
  );
  const tools = group(
    ...(m.statuses.length ? [button("Add query", "plus", () => edit("workflow"))] : []),
    button("Add event", "plus", () => edit("publish")),
  );
  return panel(
    "Module endpoints",
    "url",
    tools,
    list(
      rows,
      m.statuses.length
        ? "Add a workflow query or a collection event. Both operate without a record ID."
        : "Add a collection event here. Define statuses in Workflows to enable catalog queries.",
    ),
    entries.length,
  );
}

function commandReview(ctx, m, key, command, previous) {
  const owner = m.service || ctx.design.name;
  const parts = m.name.split("/");
  const base = parts.map((_, i) => {
    const path = parts.slice(0, i + 1).join("/");
    const module = ctx.design.modules.find(
      (candidate) => candidate.name === path && (candidate.service || ctx.design.name) === owner,
    );
    return module?.behavior?.basePath || moduleNaming(module || { name: path }).path;
  });
  const id = moduleNaming(m).key;
  if (!id || base.some((segment) => !segment))
    throw Error("Restart the local builder to review generated routes.");
  const path = "/api/v1/" + base.join("/") + "/{" + id + "}/";
  const route = (a) => a.method + " " + path + a.path;
  const samples = {
    boolean: true,
    integer: 1,
    number: 1.5,
    date: "2026-01-01T00:00:00Z",
    dateOnly: "2026-01-01",
    timestamp: "2026-01-01T00:00:00Z",
    email: "name@example.org",
    phone: "+12025550123",
    url: "https://example.org/",
    uuid: "00000000-0000-4000-8000-000000000001",
  };
  const body = Object.fromEntries(
    Object.entries(command.input || {}).map(([name, f]) => [
      name,
      f.values?.[0] ?? samples[f.type] ?? "Example",
    ]),
  );
  const go = ctx.profile.runtime === "go";
  return [
    heading("Request example", owner + " · record ID · " + id),
    mono(route(command)),
    ...(previous && route(previous) !== route(command) ? [note("Replaces " + route(previous))] : []),
    mono(JSON.stringify(body, null, 2)),
    ...(command.replaySeconds
      ? [note("Optional headers · If-Match for the current ETag and Idempotency-Key for a retry.")]
      : []),
    ...(go
      ? [
          heading("One transaction"),
          note(
            "Check access, revision and workflow rules. Apply the assignments and status change, then save the record and audit together. A failed write rolls back the transaction.",
          ),
          heading("Event suffix", command.event),
          heading("OpenAPI · internal/modules/openapi.json"),
          note(
            "200 returns the public record. 400 indicates invalid input, 403 denied access, 409 a conflict and 422 a rejected rule.",
          ),
          heading("Go action hook"),
          mono("internal/modules/" + m.name + "/action_" + key + ".go"),
        ]
      : []),
  ];
}

function actions(ctx) {
  const m = ctx.selected;
  const edges = transitionsFor(m);
  const valid = Object.fromEntries(
    Object.entries(edges)
      .filter(([from]) => from !== "archived")
      .map(([from, list]) => [
        from,
        list.filter(
          (t) => t !== from && t !== "archived" && t !== (m.behavior?.initialStatus || m.statuses[0]),
        ),
      ])
      .filter(([, list]) => list.length),
  );
  const entries = Object.entries(m.behavior?.customActions || {}).filter(([, a]) => !a.builtin);
  const canSet = m.fields.some((f) => canAssign(m, f));
  const allowed = Object.keys(valid).length || canSet;
  const edit = (key, a) => {
    const name = input(key || "", { placeholder: "approve" });
    if (key) name.readOnly = true;
    let method = a?.method || "PATCH";
    const replay = input(String(a?.replaySeconds ?? ""), {inputmode:"numeric", maxlength:5, placeholder:"Off"});
    const canReplay = ctx.profile.runtime === "go" && ["sqlite","postgres","mysql","mongodb"].includes(ctx.profile.database) && !m.iam && m.domain !== "iam";
    const path = input(a?.path || "", { placeholder: "approve" });
    const event = input(a?.event || "", { placeholder: "APPROVED" });
    const permission = input(a?.permission || "", { maxlength: 128, placeholder: entity(m) + ":approve" });
    const auto = new Set([path, event, permission]);
    for (const control of auto) control.oninput = () => auto.delete(control);
    name.oninput = () => {
      const derived = slug(name.value.trim());
      if (auto.has(path)) path.value = derived;
      if (auto.has(event)) event.value = derived.replaceAll("-", "_").toUpperCase();
      if (auto.has(permission)) permission.value = entity(m) + ":" + name.value.trim();
    };
    let to = a ? a.to[0] || "" : Object.values(valid)[0]?.[0] || "";
    const from = new Set(a?.from || (to ? [Object.keys(valid)[0]] : []));
    let assignments;
    const effect = note("");
    const sources = el("div", { class: "domain-checks" });
    function draw() {
      sources.replaceChildren();
      const options = to
        ? Object.keys(valid).filter((k) => valid[k].includes(to))
        : m.statuses.filter((s) => s !== "archived");
      sources.hidden = !options.length;
      effect.textContent = to
        ? "The destination is reserved for permitted actions. Standard status changes cannot reach it."
        : "Add at least one assignment. Leave all statuses unchecked to allow this action from any active status.";
      for (const key of from) if (!options.includes(key)) from.delete(key);
      if (to && !from.size) from.add(options[0]);
      for (const key of options)
        sources.append(checkbox(key, from.has(key), (v) => (v ? from.add(key) : from.delete(key)), true));
    }
    draw();
    form(
      ctx,
      key ? "Edit action" : "Add action",
      "Save action",
      (changed) => {
        assignments = assignmentEditor(m, a, changed);
        return [
          label("Action name", name),
          label(
            "Move to",
            picker(
              "Move to",
              {
                ...choices(uniq(Object.values(valid).flat())),
                ...(canSet ? { "": "Keep current status" } : {}),
              },
              to,
              (v) => {
                to = v;
                draw();
              },
            ),
          ),
          ...(m.statuses.some((s) => s !== "archived")
            ? [heading("Allowed starting statuses"), sources]
            : []),
          effect,
          ...assignments.controls,
          grid(
            label(
              "Method",
              picker("Method", { PATCH: "PATCH", POST: "POST" }, method, (v) => (method = v)),
            ),
            label("Path segment", path),
          ),
          label("Event", event),
          label("Required permission", permission),
          ...(canReplay ? [
            label("Replay window in seconds", replay),
            note("Leave blank to turn off retries. For up to 86,400 seconds, the same caller can retry an identical request with its Idempotency-Key. Changed requests or results cause a conflict. Use If-Match for a specific revision.")
          ] : []),
          note(
            "This permission authorizes all selected assignments. Review existing role grants before enabling it.",
          ),
        ];
      },
      (next, b) => {
        b.customActions ??= {};
        const k = name.value.trim();
        if (!key && k in b.customActions) throw Error("Use a unique action name.");
        b.customActions[k] = {
          from: [...from],
          to: to ? [to] : [],
          ...assignments.serialize(),
          ...(canReplay && replay.value.trim() ? {replaySeconds:/^[0-9]+$/.test(replay.value.trim()) ? Number(replay.value) : null} : {}),
          method,
          path: path.value.trim(),
          event: event.value.trim(),
          permission: permission.value.trim(),
        };
        const current = b.customActions[k];
        if (!to && !current.set) throw Error("Add an assignment or choose a destination status.");
        const removed = Object.keys(a?.set || {}).filter((field) => !Object.hasOwn(current.set || {}, field));
        return [
          heading(m.name + " · " + k),
          ...commandReview(ctx, next, k, current, a),
          note("From " + (current.from.join(" or ") || "any active status") + " → " + (to || "unchanged")),
          ...(canReplay ? [note(current.replaySeconds ? "Replay for " + current.replaySeconds + " s" : "Request replay off")] : []),
          heading("Assignments · " + Object.keys(current.set || {}).length),
          ...assignmentSummary(current).map(mono),
          ...(removed.length ? [note("Remove " + removed.length + " · " + removed.join(", "))] : []),
          heading("Required permission"),
          mono((a?.permission || "No action") + " → " + permission.value.trim()),
        ];
      },
      { wide: true, review: "Apply action" },
    );
  };
  const rows = entries.map(([name, a]) =>
    operationRow(
      name,
      heading(name, a.method + " /{id}/" + a.path),
      group(
        tag(a.from.join(" or ") || "Any active status"),
        icon("arrow"),
        tag(a.to[0] || "Unchanged", "active"),
        ...(a.replaySeconds ? [tag("Replay for " + a.replaySeconds + " s")] : []),
        ...(a.set
          ? [tag(Object.keys(a.set).length + (Object.keys(a.set).length === 1 ? " field" : " fields"))]
          : []),
      ),
      heading(a.event, a.permission),
      editTools(
        "action " + name,
        () => edit(name, a),
        () =>
          remove(
            ctx,
            "action",
            "Remove " +
              m.name +
              "." +
              name +
              " and its endpoint. " +
              (a.to.length ? "Check whether the normal status endpoint may now set " + a.to[0] + "." : ""),
            (b) => delete b.customActions[name],
          ),
      ),
    ),
  );
  return [
    panel(
      "Record actions",
      "cube",
      allowed
        ? button("Add action", "plus", () => edit(), "primary")
        : button("Edit workflow", "workflow", () => ctx.go("workflow", m.name)),
      list(
        rows,
        allowed
          ? "Create a record action with a dedicated route, permission and event."
          : "Add a workflow transition to a non-initial status to create an action.",
      ),
      entries.length,
    ),
    serviceActions(ctx),
    recordQueries(ctx),
  ];
}

function releasePanel(ctx) {
  const m=ctx.selected;
  const slot=m.fields.find(f=>f.type==="document");
  if (!slot) return [];
  const current=m.behavior?.release;
  const committed=ctx.persisted&&ctx.workspace?.design?.modules?.find(v=>v.name===m.name&&v.service===m.service)?.behavior?.release;
  const edit=()=>{
    const states=m.statuses.filter(s=>s!==(m.behavior?.initialStatus||m.statuses[0]));
    let enabled=!!current, approval=current?.approval||states[0], granted=current?.granted||states[1];
    const minutes=input(String(current?.minutes??1440),{inputmode:"numeric"});
    const formats = ["txt", "csv", "pdf", "png", "jpeg"];
    const policy = current?.document;
    const classifications = { "": "Standard", confidential: "Confidential", restricted: "Restricted" };
    let classification = policy?.classification || "";
    const permitted = new Set(policy?.formats ?? formats);
    const limit = input(String(policy?.maxKiB ?? 8192), {inputmode:"numeric"});
    let scan = policy?.scan ?? false, signature = policy?.signature ?? false;
    const registers=delegationRegisters(ctx.design,m);
    const key=r=>r.provider+"/"+r.module;
    const purpose=input(current?.delegation?.purpose??"",{maxLength:63});
    const timeout=input(String(current?.delegation?.timeoutMs??1500),{inputmode:"numeric"});
    let selection=current?.delegation?key(current.delegation):"";
    const options=Object.fromEntries([["","No delegation check"],...registers.map(r=>[key(r),r.provider+" · "+r.module])]);
    const details=group(label("Required purpose",purpose),label("Lookup timeout in milliseconds",timeout),
      note("Each issue command checks a live mandate for this user, record and purpose. Configure the service origin and read token outside the design. If the lookup fails, issuance is denied."));
    const show=()=>{details.hidden=!selection;};
    show();
    form(ctx,"Configure release","Review release",()=>[
      checkbox("Restrict downloads to the record creator",enabled,v=>enabled=v,true),
      heading("Document",slot.name),
      note("Use one document field and enable record history. Approval and issue each need an independent workflow guard. Include a transition out of the granted status to revoke access."),
      label("Approval status",picker("Approval status",choices(states),approval,v=>approval=v)),
      label("Granted status",picker("Granted status",choices(states),granted,v=>granted=v)),
      label("Grant length in minutes",minutes),
      label("Classification", picker("Classification", classifications, classification, v => classification = v)),
      note("Confidential documents require a signed scan. Restricted documents also require signature verification."),
      heading("Accepted formats", "The server checks the file extension and detected content type."),
      group(...formats.map(type => checkbox(type.toUpperCase(), permitted.has(type),
        value => value ? permitted.add(type) : permitted.delete(type), true))),
      label("Maximum file size in KiB", limit),
      checkbox("Require a signed scan result", scan, value => scan = value, true),
      checkbox("Require signature verification", signature, value => signature = value, true),
      note("Each required check needs a current signed receipt for the exact document from a trusted provider. Configure public keys and receipts on the service. Missing proof blocks approval, issue and download."),
      ...(registers.length||selection?[label("Delegation register",picker("Delegation register",options,selection,v=>{selection=v;show();})),details]:[]),
      note("Choose 1–1440 minutes from issuance. The record creator also needs read and download permissions. File deletion is blocked. Revocation stops later chunks. Bytes already sent cannot be recalled."),
    ],(next,rules)=>{
      if(enabled){
        if(!/^[1-9]\d{0,3}$/.test(minutes.value)||Number(minutes.value)>1440)throw Error("Enter 1–1440 minutes.");
        rules.release={version:1,field:slot.name,approval,granted,minutes:Number(minutes.value)};
        if (!permitted.size) throw Error("Choose at least one document format.");
        if (!/^[1-9]\d{0,3}$/.test(limit.value) || Number(limit.value) > 8192)
          throw Error("Choose a document limit from 1 to 8192 KiB.");
        if (classification === "restricted" && (!scan || !signature))
          throw Error("Restricted documents require both a signed scan and signature verification.");
        if (classification === "confidential" && !scan)
          throw Error("Confidential documents require a signed scan.");
        if (policy || scan || signature || permitted.size < formats.length || Number(limit.value) !== 8192) {
          rules.release.document = {formats: formats.filter(type => permitted.has(type)),
            maxKiB: Number(limit.value), scan, signature, ...(classification ? {classification} : {})};
        }
        if(selection){
          const register=registers.find(r=>key(r)===selection);
          if(!register)throw Error("Choose an available delegation register.");
          if(!/^[a-z][a-zA-Z0-9]{0,62}$/.test(purpose.value))throw Error("Enter a purpose starting with a lowercase letter. Use up to 63 letters or digits.");
          if(!/^[1-9][0-9]{2,3}$/.test(timeout.value)||Number(timeout.value)>5000)throw Error("Choose a timeout of 100–5000 milliseconds.");
          rules.release.delegation={version:1,...register,purpose:purpose.value,timeoutMs:Number(timeout.value)};
        }
      }else delete rules.release;
      return [heading(slot.name,enabled?approval+" → "+granted+" · "+minutes.value+" minutes":"Use ordinary attachment permissions"),
        ...(rules.release?.document ? [heading("Document checks",
          classifications[classification] + " · " + rules.release.document.formats.join(", ").toUpperCase() + " · " + limit.value + " KiB" +
          (scan ? " · Signed scan" : "") + (signature ? " · Signature verification" : ""))] : []),
        ...(rules.release?.delegation?[heading("Delegation",options[selection]+" · "+purpose.value+" · "+timeout.value+" ms")]:[]),
        note(enabled?"After generation, only the creator can download the approved version during its grant.":"Any reader with download access may retrieve attachments.")];
    },{review:"Apply release",wide:true});
  };
  return [panel("Document release","url",committed||m.statuses.length<3?null:button("Configure release","pen",edit),
    list([row(heading(slot.name,current?current.approval+" → "+current.granted+" · "+current.minutes+" minutes · Record creator"+(current.document?.classification?" · "+current.document.classification:"")+(current.delegation?" · "+current.delegation.provider+" / "+current.delegation.module+" · "+current.delegation.purpose:""):
      m.statuses.length<3?"Configure an initial, approval and granted status first.":"Standard attachment permissions"))]),
    ...(committed?[note("Review active grants in source before changing this policy.")]:[]))];
}

function portalPanel(ctx) {
  const m = ctx.selected;
  const current = m.behavior?.portal;
  const edit = () => {
    let enabled = !!current;
    const name = input(current?.title ?? title(m.name), {maxLength:80});
    const candidates = m.fields.filter((f) => portalColumn(f) && !f.numbering && !m.behavior?.computed?.[f.name]);
    const columns = new Set(current?.columns ?? candidates.slice(0, 6).map((f) => f.name));
    let timeline=!!current?.timeline, dashboard=!!current?.dashboard, administration=!!current?.administration;
    const application=input(current?.application||"",{maxlength:80,placeholder:"Registers"});
    const preview=()=>{
      const content=el("div",{class:"body"});
      const previewDialog=modal("Portal preview",content);
      previewDialog.classList.add("domain-form", "domain-task");
      const sample=el("div",{class:"portal-sample"});
      const render=role=>{
        const available=role==="operator"?[...commands]:[];
        sample.replaceChildren(heading(application.value.trim()||"Registers",name.value.trim()||m.name),
          ...(dashboard?[note("Register summary enabled")]:[]),
          ...[...columns].map(k=>heading(k,"Example · "+m.fields.find(f=>f.name===k)?.type)),
          ...(columns.size ? [] : [note("Choose fields to preview this register.")]),
          note(available.length?"Available with permission · "+available.join(", "):"Read-only preview"),
          ...(role==="admin" && administration?[note("Inspect the published register configuration. No business actions granted.")]:[]));
      };
      content.append(note("Fictional preview. The service checks actual permissions on every request."),
        label("Preview role",picker("Preview role",{reader:"Reader",operator:"Operator",admin:"Register administrator"},"reader",render)),
        sample);
      previewDialog.append(el("footer", {}, button("Close preview", null, () => previewDialog.close())));
      render("reader");
    };
    const commands = new Set(current?.commands || []);
    const choices = Object.entries(m.behavior?.customActions || {}).filter(([, action]) => portalCommand(action));
    form(ctx, "Design portal", "Review portal", () => [
      checkbox("Publish register", enabled, (v) => enabled = v, true),
      label("Application name",application),
      label("Register title", name),
      checkbox("Show register dashboard",dashboard,v=>dashboard=v,true),
      checkbox("Allow register administration",administration,v=>administration=v,true),
      note("Inspect published settings with read access and the explicit "+m.name+":portalAdmin permission. This grants no business actions."),
      button("Preview portal","search",preview),
      ...(m.behavior?.auditTrail ? [
        checkbox("Show audit timeline",timeline,v=>timeline=v,true),
        note("People with audit access can review up to 100 events per record. The timeline shows dates, event names and revisions.")
      ] : []),
      heading("Register and form fields", "The first column identifies each row."),
      el("div", {class:"domain-checks"}, ...candidates.map((f) =>
        checkbox(f.name, columns.has(f.name), (v) => v ? columns.add(f.name) : columns.delete(f.name), true))),
      ...(choices.length ? [heading("Record actions", "People confirm each transition before it runs."),
        el("div", {class:"domain-checks"}, ...choices.map(([key, action]) =>
          checkbox(key + " · " + action.from.join(", ") + " → " + action.to[0], commands.has(key),
            (v) => v ? commands.add(key) : commands.delete(key), true)))] : []),
      note("List and Find are required. API grants control who can read, create and edit. Hiding a column here does not restrict API access."),
    ], (next, rules) => {
      if (enabled) rules.portal = {version:1, title:name.value.trim(),
        ...(dashboard?{dashboard:true}:{}),...(administration?{administration:true}:{}),
        ...(application.value.trim()?{application:application.value.trim()}:{}), columns:[...columns], ...(timeline ? {timeline:true} : {}), ...(commands.size ? { commands:[...commands] } : {})};
      else delete rules.portal;
      return [heading(m.name, enabled ? rules.portal.title : "Register off"),
        ...(enabled ? [heading("Application name", rules.portal.application || "Registers")] : []),
        note(enabled ? (dashboard?"Register summary enabled. ":"")+(administration?"Administration review enabled. ":"")+(timeline ? "Audit timeline enabled. " : "")+"Show at /portal after generation. Fields in order · " + [...columns].join(", ") + (commands.size ? " · Actions · " + [...commands].join(", ") : "") :
          "This module will have no register. The API is unchanged.")];
    }, {review:"Apply portal", wide:true});
  };
  return panel("Application portal", "url", button("Design portal", "pen", edit),
    list([row(heading(current?.title || "Register off",
      current ? "/portal · " + current.columns.join(", ") : "Generate a searchable register and forms in the application."))]));
}

const documentTitles = {
  export: "CSV export", publish: "Publish", unpublish: "Unpublish", unarchive: "Unarchive",
  uploadFile: "Upload file", listFiles: "List files", downloadFile: "Download file", deleteFile: "Delete file",
};
const needsRecordRead = name => name === "export" || name.endsWith("File") || name === "listFiles";
const documentAccess = (m, name) => needsRecordRead(name)
  ? modulePerm(m, "read") + " + " + modulePerm(m, name)
  : modulePerm(m, name);

function documentRoutesPanel(ctx) {
  const m = ctx.selected, b = m.behavior || {};
  if (!["go","node"].includes(ctx.profile.runtime) || m.iam || m.domain === "iam") return [];
  if (m.lockedViews?.includes("documents"))
    return [note("This service has custom document routes. Review their fields and permissions in source.")];
  const references = m.fields.some(f => ["file", "image", "document"].includes(f.type));
  const managed = ctx.profile.runtime === "go" && references;
  const external = ctx.profile.runtime === "node" && references;
  const routesFor = mod => documentOperations(managed ? { ...mod, behavior: { ...mod.behavior, files: true } } : mod);
  const routes = routesFor(m);
  const installed = ctx.workspace?.design?.modules?.find(other =>
    other.name === m.name && (other.service || "") === (m.service || ""))?.behavior;
  const edit = (event) => {
    // Pointer activation in WebKit does not focus the button automatically.
    // Give the native dialog a stable return target on Cancel and Escape.
    event.currentTarget.focus({ preventScroll: true });
    const picked = new Set(b.exportFields || []);
    const available = m.fields.filter(f => documentColumn(f, m));
    const flags = {
      files: managed || !!b.files, unarchive: !!b.unarchive, publication: !!b.publication,
      csv: !!b.exportFields?.length,
    };
    const lockedPublication = m.lockedViews?.some(k => ["actions", "workflow"].includes(k));
    const option = (key, name, help, locked, refresh) => {
      const field = checkbox(name, flags[key], value => {
        flags[key] = value;
        refresh?.();
      });
      field.querySelector("input").disabled = !!locked;
      field.append(el("span", { class: "domain-label" }, bold(name), el("small", {}, help)));
      return field;
    };
    const order = el("p", { class: "domain-note", "aria-live": "polite" });
    const update = () => {
      order.textContent = picked.size ? "CSV order · Record ID, " + [...picked].join(", ") : "Choose at least one column.";
    };
    const columnList = el("div", { class: "domain-checks" },
      ...available.map(f => checkbox(f.name, picked.has(f.name), enabled => {
        if (enabled) picked.add(f.name);
        else picked.delete(f.name);
        update();
      }, true)));
    const search = input("", { type: "search", placeholder: "Search by field name", "aria-label": "Find a column" });
    const empty = note("No matching columns. Clear the search to see all fields.");
    empty.hidden = true;
    search.onkeydown = event => {
      if (event.key === "Enter") event.preventDefault();
    };
    search.onchange = event => event.stopPropagation();
    search.oninput = event => {
      event.stopPropagation();
      const term = search.value.trim().toLowerCase();
      let count = 0;
      for (const item of columnList.children) {
        item.hidden = !item.textContent.toLowerCase().includes(term);
        if (!item.hidden) count++;
      }
      empty.hidden = count > 0;
      columnList.hidden = count === 0;
    };
    const columns = el("div", { class: "document-columns" },
      heading("Export columns", "Select public fields in order. Clear and select a field again to move it to the end."),
      available.length > 8 ? label("Find a column", search) : null,
      columnList,
      empty,
      order,
    );
    const showColumns = () => { columns.hidden = !flags.csv; };
    update();
    showColumns();
    form(ctx, "Document routes", "Review document routes", () => [
      heading(m.name, "Each route checks its own permission. Roles stay unchanged."),
      el("div", { class: "domain-checks document-options" },
        option("publication", "Publish and unpublish", installed?.publication
          ? "Publication is installed. Review published records in source before removing the lock."
          : lockedPublication ? "This workflow has custom rules. Review publication in source."
          : "Publish a draft and lock ordinary updates until it returns to draft." +
            (m.statuses.length ? " Requires draft first and a published status." : " Adds draft, published and archived."),
          installed?.publication || lockedPublication),
        option("files", "Record files", managed
          ? "File fields require these routes."
          : external ? "These file fields use existing storage grants. Keep record uploads in a separate module."
          : installed?.files ? "Review stored files in source before removing access."
          : "Upload, list, download and delete attachments. Requires Find.", references || installed?.files),
        option("unarchive", "Unarchive alias", "Add a second path to Restore using the same permission."),
        option("csv", "CSV export", available.length
          ? "Export selected columns with the record ID. Requires List and a separate export grant."
          : "Add a public scalar field before enabling export.", !available.length, showColumns),
      ),
      columns,
    ], (next, settings) => {
      for (const key of ["publication", "files", "unarchive"]) {
        if (flags[key] && (key !== "files" || !managed || b.files)) settings[key] = true;
        else delete settings[key];
      }
      if (flags.publication && !next.statuses.length) next.statuses = ["draft", "published", "archived"];
      if (flags.csv) settings.exportFields = [...picked];
      else delete settings.exportFields;
      const after = routesFor(next);
      const removed = routes.filter(r => !after.some(a => a.name === r.name));
      const add = after.filter(r => !routes.some(a => a.name === r.name));
      return [
        heading(m.name, "Enable " + add.length + " · Remove " + removed.length + " · Keep " + (after.length - add.length)),
        ...(removed.length ? [note("Remove " + removed.map(r => r.method + " " + r.path).join(", "))] : []),
        ...(flags.publication ? [note("Publish locks ordinary updates. Statuses · " + next.statuses.join(", "))] : []),
        ...(b.exportFields ? [note("Previous CSV · Record ID, " + b.exportFields.join(", "))] : []),
        ...(flags.csv ? [note(order.textContent)] : []),
        ...after.map(r => heading(r.method + " /" + routePath(next) + r.path, documentAccess(next, r.name))),
        note("Apply to the design. Generate or review the project to update the service. Role grants stay unchanged."),
      ];
    }, { review: "Apply document routes", wide: true });
  };
  return [panel("Document routes", "attachment", button("Configure document routes", "sliders", edit),
    list(routes.map(r => operationRow(r.name, tag(r.method, "active"),
      heading(documentTitles[r.name], "/" + routePath(m) + r.path), mono(documentAccess(m, r.name)), tag("Enabled"))),
      "Add publishing, record files, an unarchive alias or CSV export."), routes.length)];
}

function endpoints(ctx) {
  const m = ctx.selected;
  const b = m.behavior || {},
    ops = b.actions || defaultOperations(m);
  const edit = () => {
    const path = input(b.basePath || "", { placeholder: "Generated plural" });
    const selected = new Set(ops);
    let bulk = b.bulk !== false;
    const defaults = defaultOperations(m);
    const supportsAudit =
      ctx.profile.runtime === "go" &&
      ["sqlite", "postgres", "mysql", "mongodb"].includes(ctx.profile.database);
    let audit = !!b.auditTrail;
    const installed = ctx.workspace?.design?.modules?.find((v) =>
      v.name === m.name && (v.service || "") === (m.service || ""))?.behavior;
    const committed = installed?.auditTrail;
    const replay = ["sqlite","postgres","mysql","mongodb"].includes(ctx.profile.database) && !m.iam && m.domain !== "iam"
      ? input(String(b.idempotencySeconds ?? ""), { inputmode: "numeric", maxlength: 7, placeholder: "Off" }) : null;
    let trash = !!b.softDelete;
    const savedTrash = installed?.softDelete;
    const eligible = supportsTrash({...m, behavior:{...b, actions:defaults}});
    form(
      ctx,
      "Edit endpoints",
      "Review endpoints",
      () => [
        label("Base path", path),
        note("One path segment under the API prefix. Changing it affects all clients of this module."),
        heading("Enabled operations"),
        el(
          "div",
          { class: "domain-checks" },
          ...defaults.map((op) =>
            checkbox(title(op), selected.has(op), (v) => (v ? selected.add(op) : selected.delete(op)), true),
          ),
        ),
        checkbox("Enable bulk writes", bulk, (value) => (bulk = value), true),
        note("Bulk writes apply to enabled operations. Clear all operations and bulk writes to close standard endpoints."),
        ...(replay ? [
          label("Create and update replay window in seconds", replay),
          note("The same caller can retry an identical single-record JSON request with its Idempotency-Key. The result must still be current and readable."),
          note(installed?.idempotencySeconds
            ? "Keep at least " + installed.idempotencySeconds + " seconds. Review pending retries before shortening this window in source."
            : "Leave blank to turn off replay or choose up to 30 days. A request after expiry can create a new record."),
        ] : []),
        ...(eligible ? [
          savedTrash
            ? note("Trash is enabled. Restore any records in trash before reviewing its removal in source.")
            : checkbox("Allow moving records to trash", trash, (v) => (trash = v), true),
          note("People with archive access can move one record to trash. Restore access recovers it. List, Find, Archive and Restore must stay enabled."),
          ...(m.statuses?.length ? [note("Restoring from trash keeps the previous status. Restoring an ordinary archive returns to the initial status.")] : []),
        ] : []),
        ...(supportsAudit
          ? [
              committed
                ? note("Record history is enabled. Review its removal in the source spec.")
                : checkbox("Enable record history", audit, (v) => (audit = v), true),
              note("Enables history and export endpoints. Requires Find and separate audit permissions."),
            ]
          : []),
      ],
      (next, rules) => {
        const newPath = path.value.trim();
        if (b.basePath && !newPath) throw Error("Enter a base path.");
        if (newPath) rules.basePath = newPath;
        rules.actions = defaults.filter((op) => selected.has(op));
        if (!bulk) rules.bulk = false;
        else delete rules.bulk;
        if (audit) rules.auditTrail = true;
        else delete rules.auditTrail;
        if (replay) {
          const value = replay.value.trim();
          if (value && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 2592000))
            throw Error("Enter 1 to 2,592,000 seconds or leave the replay window blank.");
          if (installed?.idempotencySeconds && Number(value) < installed.idempotencySeconds)
            throw Error("Keep at least " + installed.idempotencySeconds + " seconds for pending retries.");
          if (value) rules.idempotencySeconds = Number(value);
          else delete rules.idempotencySeconds;
        }
        if (trash) rules.softDelete = true;
        else delete rules.softDelete;
        const removed = ops.filter((op) => !selected.has(op)),
          added = rules.actions.filter((op) => !ops.includes(op));
        return [
          heading(m.name + " · " + rules.actions.length + " enabled operations"),
          note("Bulk writes · " + (bulk ? "On" : "Off")),
          ...(replay ? [note("Create and update replay · " + (rules.idempotencySeconds ? rules.idempotencySeconds + " seconds" : "Off"))] : []),
          ...(eligible ? [note("Trash · " + (trash ? "Enabled" : "Off"))] : []),
          note("Path " + (b.basePath || "Generated plural") + " → " + (newPath || "Generated plural")),
          note("Disable " + removed.length + " · " + (removed.join(", ") || "None")),
          note("Enable " + added.length + " · " + (added.join(", ") || "None")),
          ...(supportsAudit
            ? [
                note(
                  "Record history · " +
                    (audit ? "Expose 2 protected endpoints for history and export" : "Off"),
                ),
              ]
            : []),
          note("Review dependent clients and role grants before deploying."),
        ];
      },
      { review: "Apply endpoints", wide: true },
    );
  };
  const rows = defaultOperations(m).map((op) => {
    const [verb, suffix] = route[op];
    return row(
      tag(verb, ops.includes(op) ? "active" : ""),
      heading(title(op), "/" + routePath(m) + suffix),
      mono(modulePerm(m, op)),
      tag(ops.includes(op) ? "Enabled" : "Off"),
    );
  });
  const custom = Object.entries(b.customActions || {})
    .filter(([, a]) => a.builtin !== "records")
    .map(([key, a]) =>
      row(
        tag(a.method, "active"),
        heading(key, "/" + routePath(m) + (a.builtin ? "/" : "/{id}/") + a.path),
        mono(a.permission),
        action("Inspect " + key + " endpoint", "url", () => {
          const fields = Object.entries(
            a.builtin === "transitions"
              ? { stage: { type: "enum · " + m.statuses.join(", ") } }
              : a.builtin === "publish"
                ? { reason: { type: "string · up to 180 characters" } }
                : a.input || {},
          );
          const d = reviewDrawer(
            key + " endpoint",
            el(
              "div",
              { class: "body" },
              mono(a.method + " /" + routePath(m) + (a.builtin ? "/" : "/{id}/") + a.path),
              heading("Required permission", a.permission),
              heading(
                (a.target === "query" ? "Query parameters · " : "Request body · ") +
                  fields.length +
                  (fields.length === 1 ? " required input" : " required inputs"),
              ),
              ...(fields.length
                ? fields.map(([k, f]) => mono(k + " · " + wireType(f)))
                : [note("No request fields.")]),
              ...(a.builtin === "transitions"
                ? transitionExample(m, a)
                : a.builtin === "workflow"
                  ? [
                      heading("Catalog", m.statuses.join(", ")),
                      heading("Initial status", m.behavior?.initialStatus || m.statuses[0]),
                    ]
                  : a.builtin === "publish"
                    ? [heading("Response", "accepted · boolean")]
                    : [
                        heading(
                          "Status",
                          (a.from.join(" or ") || "Any active status") + " → " + (a.to[0] || "Unchanged"),
                        ),
                      ]),
              ...(a.set ? [heading("Assignments"), ...assignmentSummary(a).map(mono)] : []),
              ...(a.event ? [heading("Event", a.event)] : []),
            ),
          );
          d.append(
            el(
              "footer",
              {},
              button("Business actions", "arrow", () => {
                d.close();
                ctx.go("actions", m.name);
              }),
            ),
          );
        }),
      ),
    );
  if (b.auditTrail)
    for (const [permission, path] of [
      ["audit", "audit"],
      ["auditExport", "audit/export"],
    ])
      rows.push(
        row(
          tag("GET", "active"),
          heading(title(permission), "/" + routePath(m) + "/{id}/" + path),
          mono(
            [
              modulePerm(m, "read"),
              modulePerm(m, "audit"),
              ...(permission === "auditExport" ? [modulePerm(m, "auditExport")] : []),
            ].join(" + "),
          ),
          tag("Enabled"),
        ),
      );
  return [
    panel(
      "Standard operations",
      "url",
      button("Edit endpoints", "pen", edit, "primary"),
      list(rows),
      ops.length + (b.auditTrail ? 2 : 0),
    ),
    ...(b.idempotencySeconds ? [note("Single-record creates and updates accept Idempotency-Key for " + b.idempotencySeconds + " seconds.")] : []),
    ...(b.softDelete ? [note("Trash is enabled. Open a record to move it to trash or restore it. Permanent deletion is separate.")] : []),
    ...(ops.length === 0
      ? [note("All standard endpoints are disabled.")]
      : b.bulk === false ? [note("Bulk writes are disabled.")] : []),
    ...documentRoutesPanel(ctx),
    ...(ctx.profile.runtime === "go" && !ctx.workspace?.deployment ? [...releasePanel(ctx),portalPanel(ctx)] : []),
    recordQueries(ctx),
    panel(
      "Custom operations",
      "cube",
      button("Business actions", "arrow", () => ctx.go("actions", m.name)),
      list(custom, "Add a business action to create a custom record endpoint."),
      custom.length,
    ),
    note(
      "Paths are relative to the project's API prefix and any parent module. {module} uses the generated plural.",
    ),
  ];
}

function recordScope(ctx) {
 const m=ctx.selected;
 const node=ctx.profile.runtime==="node";
 if((!node&&ctx.profile.runtime!=="go")||ctx.profile.enterprise||m.domain==="iam"||m.name.includes("/")||ctx.workspace?.deployment)return [];
 if (node && ctx.workspace?.staleRecordScopes?.includes(m.name))
   return [panel("Record access", "secret", null, list([row(heading(
     "Regeneration required", "The saved policy does not match this service. Upgrade the runtime and regenerate before starting."))]))];
 const persisted=ctx.workspace?.design?.modules?.find(item=>item.name===m.name&&item.service===m.service);
 if (!node && supportsRegister(m)) {
   const choices={"":"Route permissions and authored checks", register:"Shared register"};
   if(!Object.keys(m.behavior.customActions||{}).length)choices.creator="Creator only";
   const detail = {
     "":"Review grants before sharing records.",
     register:"Callers with read permission can inspect the register. Only the creator can change an entry, with the required command permission. Records without a creator stay inaccessible.",
     creator:"Only the creator can read or change a record. Route permissions still apply."
   };
   const current=m.behavior.recordScope||"";
   const edit=()=>{
     let value=current;
     const explanation=note(detail[value]);
     form(ctx,"Edit record access","Review access",()=>[
       label("Record access policy",picker("Record access policy",choices,value,next=>{
         value=next;
         explanation.textContent=detail[value];
       })),
       explanation,
     ],(_,rules)=>{
       if(value)rules.recordScope=value;
       else delete rules.recordScope;
       return [heading(m.name,choices[value]),note(detail[value])];
     },{review:"Apply access"});
   };
   return [panel("Record access","secret",persisted?.behavior?.recordScope?null:button("Edit record access","pen",edit),
     list([row(heading(choices[current],detail[current]))]))];
 }
 const shared=!!m.behavior?.workflowPolicy && (node || !!m.behavior?.auditTrail);
 const policy=shared?"assigned":"creator";
 const title=shared?"Creator and assigned staff":"Creator only";
 const scoped=m.behavior?.recordScope===policy;
 if (node) {
   try {
     validateRecordScope({...m, behavior:{...m.behavior,recordScope:policy}}, "node:");
   } catch (error) {
     return [panel("Record access", "secret", null, list([row(heading(
       "Route permissions and authored checks", error.message))]))];
   }
 }
 const edit=()=>{
   let limit=scoped;
   form(ctx,"Edit record access","Review access",()=>[
     el("div", {class:"domain-checks"},
       checkbox(shared?"Limit cases to their creator and assigned staff":"Limit records to their creator",limit,v=>limit=v,true)),
     note(shared?
       "Every caller needs workflow:human. Staff also need the exact grant "+m.name+":assigned:<record ID> for each case they can open. A wildcard cannot stand in for an assignment.":
       "After authentication and route permissions, compare the caller ID with the saved creator. Missing ownership denies access. Use this for private records without shared workflows, history or actions."),
     note(shared && node ?
       "For OpenID Connect, approve assigned records for this module in Environment and require multifactor sign-in. Assigning a workflow review does not grant record access." :
       "A linked module also needs read access to its target. Existing custom authorization hooks can further restrict access.")
   ],(next,rules)=>{
     if(limit)rules.recordScope=policy;
     else delete rules.recordScope;
     return [heading(m.name,limit?title:"Route permissions and authored checks"),
      ...(limit && node ? [note("This includes existing records. Missing creator IDs deny access. Check the saved IDs and issuer grants before applying changes.")] : []),
      note(limit&&shared?"The creator and assigned staff still need route permissions. Approval, release and download restrictions continue to apply.":limit?"Another caller with the same grants cannot list, open or change this record.":"The generator will not impose a creator check.")];
   },{review:"Apply access"});
 };
 return [panel("Record access","secret",persisted?.behavior?.recordScope?null:button("Edit record access","pen",edit),
  list([row(heading(scoped?title:"Route permissions and authored checks",
    scoped&&shared?"Requires workflow:human and ownership or "+m.name+":assigned:<record ID>.":scoped?"Applies to reads and changes. Existing grants still apply.":"Review grants before sharing records."))]))];
}
const subjects = {
  any: "Any authenticated principal",
  creator: "Record creator",
  assigned: "Assigned to record",
  independent: "Independent reviewer",
};
const contextLabel = (key) =>
  key === "find" ? "Find, list and lookup" : title(key.replace(/[A-Z]/g, (ch) => " " + ch.toLowerCase()));
function contextMatrix(ctx) {
  const m = ctx.selected;
  if (m.domain === "iam" || m.iam || ctx.workspace?.deployment ||
      (ctx.profile.runtime === "node" && (m.name.includes("/") || /^(iam|users?|sessions?|roles?|permissions?|auth)$/i.test(m.name)))) return [];
  const policy = m.behavior?.contextPolicy;
  const items = policy?.rules || [];
  const ops = contextActions(m);
  if (!ops.length) return [];
  function edit(index) {
    const old = items[index];
    const name = input(old?.name || "");
    const role = input(old?.role || "");
    const purpose = input(old?.purpose || "");
    const tenant = input(policy?.tenant || "");
    const organization = input(policy?.organization || "");
    const from = input(old?.from || "", { placeholder: "YYYY-MM-DDThh:mm:ssZ" });
    const until = input(old?.until || "", { placeholder: "YYYY-MM-DDThh:mm:ssZ" });
    let effect = old?.effect || "allow",
      subject = old?.subject || "any";
    const selected = new Set(old?.actions);
    form(
      ctx,
      old ? "Edit access rule" : "Add access rule",
      "Review rule",
      () => [
        label("Rule name", name),
        grid(
          label(
            "Effect",
            picker("Effect", { allow: "Allow", deny: "Deny" }, effect, (v) => (effect = v)),
          ),
          label(
            "Record condition",
            picker("Record condition", subjects, subject, (v) => (subject = v)),
          ),
        ),
        grid(label("Required role", role), label("Required purpose", purpose)),
        heading("Operations", "Reading a list or lookup checks Find on every row."),
        el(
          "div",
          { class: "domain-checks" },
          ...ops.map((k) =>
            checkbox(
              contextLabel(k),
              selected.has(k),
              (v) => (v ? selected.add(k) : selected.delete(k)),
              true,
            ),
          ),
        ),
        heading("Effective window", "Optional UTC instants. Access ends at the specified time."),
        grid(label("Effective from", from), label("Effective until", until)),
        heading(
          "Scope for all rules",
          "Enter exact codes from your identity provider. Blank fields add no restriction.",
        ),
        grid(label("Tenant code", tenant), label("Organization code", organization)),
        note(
          "A matching denial takes precedence. Operations without a matching allowance are denied. Existing permissions and record checks still apply.",
        ),
      ],
      (_, b) => {
        const rule = { name: name.value.trim(), effect, subject, actions: [...selected] };
        const rules = structuredClone(items);
        if (old) rules[index] = rule;
        else rules.push(rule);
        const next = {
          version: (policy?.version || 0) + 1,
          rules,
          ...(policy?.fields ? { fields: policy.fields } : {}),
        };
        for (const [key, control] of Object.entries({ role, purpose, from, until }))
          if (control.value.trim()) rule[key] = control.value.trim();
        for (const [key, control] of Object.entries({ tenant, organization }))
          if (control.value.trim()) next[key] = control.value.trim();
        b.contextPolicy = next;
        const peers = rules.filter(
          (other) =>
            other !== rule && other.effect !== effect && rule.actions.some((k) => other.actions.includes(k)),
        );
        const closed = ops.filter(
          (k) => !rules.some((other) => other.effect === "allow" && other.actions.includes(k)),
        );
        return [
          heading(m.name + " · policy v" + next.version, rule.name + " · " + title(effect)),
          heading("Record condition", subjects[subject]),
          heading("Operations", rule.actions.map(contextLabel).join(", ")),
          heading("Role and purpose", (rule.role || "Any role") + " · " + (rule.purpose || "Any purpose")),
          heading(
            "Effective window",
            (rule.from || "No start limit") + " → " + (rule.until || "No end limit"),
          ),
          heading(
            "Tenant and organization · all rules",
            (next.tenant || "Any tenant") + " · " + (next.organization || "Any organization"),
          ),
          ...(peers.length
            ? [
                note(
                  "Check overlapping operations with " +
                    peers.map((r) => r.name).join(", ") +
                    ". A matching denial wins.",
                ),
              ]
            : []),
          ...(closed.length ? [heading("Denied by default", closed.map(contextLabel).join(", "))] : []),
        ];
      },
      { review: "Apply rule", wide: true },
    );
  }
  function preview(event) {
    // Safari does not focus a clicked button before opening the modal.
    event.currentTarget.focus({ preventScroll: true });
    let operation = ops.includes("find") ? "find" : ops[0];
    const grants = input("", { maxlength: 1024 });
    const at = input(new Date().toISOString());
    const flags = { creator: false, assigned: false, independent: false };
    const result = el("p", { role: "status", class: "domain-note" });
    const clear = () => {
      result.textContent = "";
    };
    function check() {
      const instant = Date.parse(at.value);
      if (!validDeadlineInstant(at.value)) {
        result.textContent = "Enter the test time in UTC.";
        return;
      }
      if (flags.creator && flags.independent) {
        result.textContent = "Deny · A creator cannot be an independent reviewer";
        return;
      }
      const values = new Set(grants.value.trim().split(/\s+/));
      for (const ns of ["tenant", "organization"]) {
        if (!policy[ns]) continue;
        const codes = [...values].filter((g) => g.startsWith(ns + ":"));
        if (codes.length !== 1 || codes[0] !== ns + ":" + policy[ns]) {
          result.textContent = "Deny · Missing or conflicting scope";
          return;
        }
      }
      const hits = items.filter(
        (r) =>
          r.actions.includes(operation) &&
          (!r.role || values.has("role:" + r.role)) &&
          (!r.purpose || values.has("purpose:" + r.purpose)) &&
          (!r.from || Date.parse(r.from) <= instant) &&
          (!r.until || instant < Date.parse(r.until)) &&
          (r.subject === "any" || flags[r.subject]),
      );
      const refused = hits.filter((r) => r.effect === "deny");
      result.textContent = refused.length
        ? "Deny · " + refused.map((r) => r.name).join(", ")
        : hits.length
          ? "Allow · " + hits.map((r) => r.name).join(", ")
          : "Deny · No matching rule";
    }
    const body = el(
      "div",
      { class: "body", oninput: clear, onchange: clear },
      note(
        "Simulation only. This checks the context policy for an authenticated identity. Route permissions, workflow and evidence checks run separately.",
      ),
      label(
        "Operation",
        picker("Operation", Object.fromEntries(ops.map((k) => [k, contextLabel(k)])), operation, (v) => {
          operation = v;
          clear();
        }),
      ),
      label("Synthetic grants", grants),
      note(
        "Separate grants with spaces. Use role, purpose, tenant and organization prefixes followed by a colon and a code. Never enter credentials.",
      ),
      label("Test time in UTC", at),
      el(
        "div",
        { class: "domain-checks" },
        ...Object.entries({
          creator: "Created this record",
          assigned: "Assigned to this record",
          independent: "Independent human reviewer",
        }).map(([key, text]) =>
          checkbox(
            text,
            false,
            (value) => {
              flags[key] = value;
              clear();
            },
            true,
          ),
        ),
      ),
      result,
    );
    const dialog = modal("Preview access", body);
    dialog.classList.add("domain-form", "domain-task");
    dialog.append(
      el(
        "footer",
        {},
        button("Done", null, () => dialog.close()),
        button(
          "Check access",
          "check",
          () => {
            check();
            result.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
          },
          "primary",
        ),
      ),
    );
    grants.focus();
  }
  const candidates = fieldAccessCandidates(m).map((f) => f.name);
  function protect() {
    let field = candidates[0],
      mask = "redact";
    const read = input("", { maxlength: 128 }),
      write = input("", { maxlength: 128 });
    form(
      ctx,
      "Restrict field",
      "Review field access",
      () => [
        label(
          "Field",
          picker("Field", choices(candidates), field, (key) => (field = key)),
        ),
        grid(label("Field read permission", read), label("Field write permission", write)),
        label(
          "Without read permission",
          picker(
            "Without read permission",
            { redact: "Mask all characters", last4: "Show last four on longer values", omit: "Omit field" },
            mask,
            (v) => (mask = v),
          ),
        ),
        note(
          "Use exact grants such as " +
            entity(m) +
            ":readPrivate. A route wildcard cannot grant access. Existing data stays in storage.",
        ),
        note("Once applied to generated source, review future permission changes in the source policy."),
      ],
      (_, b) => {
        const grant = {
          read: read.value.trim(),
          write: write.value.trim(),
          ...(mask !== "omit" ? { mask } : {}),
        };
        b.contextPolicy.version++;
        b.contextPolicy.fields ??= {};
        b.contextPolicy.fields[field] = grant;
        return [
          heading(m.name + " · " + field, "Restricted"),
          heading("Read", grant.read),
          heading("Write", grant.write),
          heading(
            "Without read permission",
            mask === "omit"
              ? "Omit field"
              : mask === "last4"
                ? "Show last four on longer values"
                : "Mask all characters",
          ),
        ];
      },
      { review: "Apply field access" },
    );
  }
  const protectedFields = Object.entries(policy?.fields || {});
  const labels = items.map((r, i) =>
    row(
      heading(r.name, r.actions.map(contextLabel).join(", ")),
      group(tag(title(r.effect)), tag(subjects[r.subject])),
      heading(r.role || "Any role", r.purpose || "Any purpose"),
      action("Edit access rule " + r.name, "pen", () => edit(i)),
    ),
  );
  return [
    panel(
      "Context policy",
      "secret",
      group(
        ...(policy ? [button("Preview access", "search", preview)] : []),
        button("Add access rule", "plus", () => edit(-1)),
      ),
      stackContext(policy, labels),
      items.length,
    ),
    ...(policy
      ? [
          panel(
            "Field visibility",
            "secret",
            candidates.length ? button("Restrict field", "secret", protect) : null,
            list(
              protectedFields.map(([name, grant]) =>
                row(
                  heading(name, grant.mask === "last4" ? "Last four" : grant.mask ? "Masked" : "Omitted"),
                  heading("Read", grant.read),
                  heading("Write", grant.write),
                ),
              ),
              "Choose an optional string, email or phone field without defaults, assignments or indexes.",
            ),
            protectedFields.length,
          ),
        ]
      : []),
  ];
}
function stackContext(policy, labels) {
  const content = el("div", {});
  if (policy)
    content.append(
      note(
        "Version " +
          policy.version +
          " · " +
          (policy.tenant || "Any tenant") +
          " · " +
          (policy.organization || "Any organization") +
          ". Matching denials take precedence.",
      ),
    );
  content.append(
    list(
      labels,
      "Add rules to narrow access by role, assignment, purpose or time. Existing route and record checks still apply.",
    ),
  );
  return content;
}

function permissions(ctx) {
  const m = ctx.selected,
    b = m.behavior || {},
    ops = b.actions || defaultOperations(m);
  const edit = (key) => {
    const previous = modulePerm(m, key);
    const code = input(previous, { maxlength: 128, required: "" });
    const targets = ops.filter((op) => permissionOf(op) === key);
    for (const { name } of documentOperations(m)) {
      if (permissionOf(name) === key || (key === "read" && needsRecordRead(name)))
        targets.push(name);
    }
    form(
      ctx,
      "Edit " + key + " permission",
      "Review permission",
      () => [
        heading(m.name + " · " + targets.join(", ")),
        label("Permission code", code),
        note("Use a scoped code such as inventory:read. Check which roles already have this permission."),
      ],
      (next, rules) => {
        const permission = code.value.trim();
        rules.permissions ??= {};
        rules.permissions[key] = permission;
        return [
          heading(m.name + " · " + targets.length + " affected operations"),
          note(targets.join(", ")),
          mono(previous + " → " + permission),
          note("This changes the required permission. Role grants remain unchanged."),
        ];
      },
      { review: "Apply permission" },
    );
  };
  const keys = uniq(ops.map(permissionOf));
  function shortcut(control, destination, label) {
    control.dataset.returnKey = "permission-" + destination;
    if (label) control.setAttribute("aria-label", label);
    // WebKit does not focus a button clicked with a pointer.
    control.addEventListener("click", () => control.focus({ preventScroll: true }), { capture: true });
    return control;
  }
  const documents = documentOperations(m).map(({name}) =>
    row(heading(documentTitles[name], "Document route"), mono(documentAccess(m, name)), tag("Generated"),
      shortcut(action("View " + documentTitles[name] + " route", "arrow",
        () => ctx.go("endpoints", m.name, { focusOperation: name })), "route-" + name)));
  const rows = keys.map((key) =>
    row(
      heading(title(key), ops.filter((op) => permissionOf(op) === key).join(", ")),
      mono(modulePerm(m, key)),
      tag(b.permissions?.[key] ? "Override" : "Default"),
      action("Edit " + key + " permission", "pen", () => edit(key)),
    ),
  );
  const custom = Object.entries(b.customActions || {}).map(([key, a]) =>
    row(
      heading(key, a.projection ? "Record query" : "Custom action"),
      mono(a.projection ? a.permission + " + " + modulePerm(m, "read") : a.permission),
      shortcut(button("View action", "arrow", () => ctx.go("actions", m.name, { focusOperation: key })),
        "action-" + key, "View action " + key),
    ),
  );
  return [
    ...recordScope(ctx),
    ...contextMatrix(ctx),
    panel(
      "Required permissions",
      "secret",
      group(
        shortcut(button("Roles & permissions", "actor", () => ctx.go("roles")), "roles"),
        shortcut(button("API endpoints", "url", () => ctx.go("endpoints", m.name)), "endpoints"),
      ),
      list([...rows, ...documents, ...custom], "No operations available."),
      rows.length + documents.length + custom.length,
    ),
    note(
      "Find and list share the read permission. Changing a permission can grant access to existing role holders. Actor and tenant policies still apply.",
    ),
  ];
}

function handlerContracts(ctx) {
  const m = ctx.selected;
  const entries = Object.entries(m.handlerResponses);
  function edit(name, contract) {
    const fields = Object.entries(contract.output).map(([name, decl]) => ({ name, ...decl }));
    const empty = () => ({ name: "", type: "string", required: false });
    if (!fields.length) fields.push(empty());
    const route = contract.method + " /" + routePath(m) + "/" + contract.path;
    form(
      ctx,
      "Response for " + name,
      "Review response",
      (changed) => {
        const rows = el("div", { class: "domain-columns" });
        const add = button("Add response field", "plus", () => {
          fields.push(empty());
          changed();
          draw(fields.length - 1);
        });
        function draw(focus) {
          add.disabled = fields.length >= 16;
          rows.replaceChildren(
            ...fields.map((f, index) => {
              const n = index + 1;
              const key = input(f.name, { required: "", maxlength: 63 });
              key.oninput = () => (f.name = key.value);
              const type = picker("Field type " + n, choices(responseTypes), f.type, (type) => {
                f.type = type;
                changed();
              });
              const required = checkbox("Required " + n, !!f.required, (value) => (f.required = value), true);
              const remove = action(
                "Remove field " + n,
                "trash",
                () => {
                  fields.splice(index, 1);
                  changed();
                  draw(Math.min(index, fields.length - 1));
                },
                "remove",
              );
              return el(
                "div",
                { class: "domain-column response-field" },
                label("Field name " + n, key),
                label("Field type " + n, type),
                group(required, fields.length > 1 ? remove : null),
              );
            }),
          );
          if (focus !== undefined) rows.children[focus].querySelector("input").focus();
        }
        draw();
        return [
          heading(route, "Permission · " + contract.permission),
          note(
            "Only declared fields can appear in the response data. Missing required fields, invalid types and extra keys cause a server error. The handler stays unchanged.",
          ),
          el("div", { class: "domain-assignment query-section" }, group(heading("Public fields"), add), rows),
        ];
      },
      (next) => {
        const shape = Object.fromEntries(fields.map(({ name, ...decl }) => [name.trim(), decl]));
        if (Object.keys(shape).length !== fields.length) throw Error("Use unique response field names.");
        const output = responseShape(shape, entity(m), m.lockedIndexes);
        next.handlerResponses[name].output = output;
        const removed = Object.keys(contract.output).filter((key) => !Object.hasOwn(output, key));
        return [
          heading(route, "Permission · " + contract.permission),
          note(
            "Enforce " +
              fields.length +
              " response field" +
              (fields.length === 1 ? "" : "s") +
              " on " +
              name +
              ". Verify callers and the handler before deployment.",
          ),
          ...Object.entries(output).map(([name, f]) =>
            group(mono(name), tag(f.type), tag(f.required ? "Required" : "Optional")),
          ),
          ...(removed.length
            ? [note("Remove " + removed.length + " from this contract · " + removed.join(", "))]
            : []),
        ];
      },
      { review: "Apply response", wide: true },
    );
  }
  return panel(
    "Handler responses",
    "url",
    null,
    list(
      entries.map(([name, contract]) =>
        row(
          heading(name, contract.method + " /" + contract.path + " · " + contract.permission),
          group(
            ...(Object.keys(contract.output).length
              ? Object.entries(contract.output).map(([key, f]) =>
                  tag(key + " · " + f.type + (f.required ? " · required" : "")),
                )
              : [tag("No response contract")]),
          ),
          group(button("Edit response for " + name, "pen", () => edit(name, contract))),
        ),
      ),
      "No authored handlers.",
    ),
    entries.length,
  );
}
const pages = { workflow, indexes, actions, formulas, endpoints, permissions };
// Failed ES module imports can remain cached for this document. Retry the
// editor in place so a saved source review and any local edits stay intact.
let loadedPolicyEditor;
async function showPolicyEditor(ctx) {
  const { root, selected, signal } = ctx;
  const waiting = el("p", { role: "status", class: "domain-note" }, "Loading business rules…");
  root.append(waiting);
  async function load(retry = false) {
    let editor;
    try {
      editor = loadedPolicyEditor ?? await import(retry
        ? "./workflow-editor.js?retry=" + Date.now()
        : "./workflow-editor.js");
      loadedPolicyEditor = editor;
    } catch {
      if (signal.aborted) return;
      const message = retry
        ? "Rules are still unavailable. Save your design and reload the page. If that fails, restart the local builder."
        : "Business rules could not load. Your design is unchanged.";
      const retryButton = button("Retry loading rules", "refresh", () => {
        retryButton.disabled = true;
        failure.replaceWith(waiting);
        load(true);
      });
      const failure = panel("Business rules unavailable", "workflow", retryButton,
        el("p", { role: "alert", class: "domain-note" }, message));
      waiting.replaceWith(failure);
      if (retry) retryButton.focus();
      return;
    }
    if (signal.aborted) return;
    const sections = editor.workflowTools({ ...ctx, profile: serviceDesign(ctx.design, selected) },
      { form, remove, heading, note, group, list, row, tag });
    waiting.replaceWith(...sections);
    if (retry && sections[0]) {
      sections[0].tabIndex = -1;
      sections[0].focus();
    }
  }
  await load();
}

export async function renderDomain(ctx) {
  const { root, selected: m, view } = ctx;
  const deployment = ctx.workspace?.deployment;
  if (deployment && view !== "indexes")
    return root.append(note("Use the main project for shared source settings."));
  root.classList.add("domain-workbench", "domain-" + view);
  if (!m)
    return root.append(
      panel(
        "Choose a module",
        "cube",
        deployment ? null : button("Open fields", "table", () => ctx.go("fields")),
        el("p", { class: "empty" }, "Create a module before configuring its behavior."),
      ),
    );
  const modules = ctx.moduleChoices();
  const selector = picker("Module", choices(modules.map(item => item.title)),
    modules.find(item => item.m === m)?.title, title => {
      const owner = modules.find(item => item.title === title);
      if (owner && !ctx.signal.aborted) ctx.chooseModule(owner.m.name, owner.params);
    });
  const fields = button("Fields", "table", () => ctx.go("fields", m.name));
  const history = ["indexes", "workflow"].includes(view) && !deployment &&
    !m.lockedViews?.includes(view) && ctx.editHistoryControls?.();
  root.append(
    el(
      "div",
      { class: "domain-toolbar" },
      group(icon("cube"), bold("Module"), selector),
      deployment
        ? note("Shared declarations · read only")
        : history ? group(history, fields) : fields,
    ),
  );
  if (m.lockedViews?.includes(view === "rules" ? "workflow" : view)) {
    root.append(
      panel(
        "Authored configuration",
        "secret",
        null,
        el(
          "p",
          { class: "empty" },
          view === "endpoints" && m.behavior?.actions?.length === 0
            ? "A new build keeps standard endpoints and bulk writes disabled. Open the original service to work with its authored routes."
            : "This module includes protected settings or extended rules. Edit the source spec to preserve them.",
        ),
      ),
    );
  } else if (view === "workflow" || view === "rules") {
    // A previously started host can serve the updated page before it
    // exposes the new assets. Preserve the original editor and Save design.
    if (view === "workflow") {
      let files;
      if (["go", "node"].includes(ctx.workspace?.design.runtime)) {
        try {
          const { workflowFiles } = await import("./workflow-files.js");
          if (ctx.signal.aborted) return;
          files = workflowFiles(ctx);
        } catch {
          if (ctx.signal.aborted) return;
          root.append(note("Workflow file tools could not load. Reopen the updated console to use them."));
        }
      }
      const mapTools = await import("./architecture.js").then(
        (module) => module.mapTools,
        () => null,
      );
      if (ctx.signal.aborted) return;
      if (!mapTools) root.append(note("Layout controls could not load. You can still edit transitions."));
      root.append(...workflow(ctx, files, mapTools));
    }
    await showPolicyEditor(ctx);
    if (ctx.signal.aborted) return;
  } else root.append(...pages[view]({ ...ctx, profile: serviceDesign(ctx.design, m) }));
  if (
    ctx.workspace &&
    ["actions", "endpoints"].includes(view) &&
    Object.keys(m.handlerResponses || {}).length
  )
    root.append(handlerContracts(ctx));
  if (["actions", "endpoints"].includes(view)) {
    const pending = ctx.workspace?.unimplemented?.filter(item => item.module === m.name) || [];
    if (pending.length) root.prepend(panel("Go action hooks", "url", null, list(pending.map(({name}) =>
      row(heading("Implementation required · " + name, "Check the hook before using this route."),
        mono("internal/modules/" + m.name + "/action_" + name + ".go"),
        note("Implement the action in source, regenerate and run doctor --strict."))
    )), pending.length));
  }
  for (const title of root.querySelectorAll("h2")) title.tabIndex = -1;
  if (["actions", "endpoints"].includes(view)) {
    const query = new URLSearchParams(location.search);
    const keys = query.getAll("focusOperation");
    if (!keys.length) return;
    const names = query.getAll("module");
    const matches = Array.from(root.querySelectorAll("[data-operation]"))
      .filter((item) => item.dataset.operation === keys[0]);
    if (keys.length !== 1 || names.length !== 1 || names[0] !== m.name || matches.length !== 1) {
      root.prepend(el("p", { role: "status" }, "This operation is unavailable. Check the module and operation link."));
      return;
    }
    const item = matches[0];
    if (ctx.signal.aborted || !item.isConnected || document.querySelector("dialog[open]")) return;
    const target = item.querySelector("button.operation-edit:enabled") || item;
    target.focus({ preventScroll: true });
    item.scrollIntoView({ block: "center", behavior: "instant" });
  }
}
