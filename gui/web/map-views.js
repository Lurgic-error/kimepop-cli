import { action, button, el, icon, input, picker } from "./ui.js";
import { databases } from "./design.mjs";
import { impactIndexes } from "./domain.mjs";
import { collectTraffic, domainDirectory, inactiveDeliveries, inView, mapViews, summarizeMap } from "./map-views.mjs";
export { mapViews };

const note = (text) => el("p", { class: "arch-note" }, text);
const label = (n, noun) => n + " " + noun + (n === 1 ? "" : "s");
const privateViews = new Set(["database", "access", "modules", "workflow"]);
const byEndpoint = new Set(["events", "api", "external"]);
const showExternal = new Set(["project", "api", "events", "external"]);

// Keep schema navigation separate from evidence about service calls. Build
// the local reference index only after a developer requests a domain.
export function domainInspector(ctx, panel) {
  let directory;
  return (domain, owners, pages, persist) => {
    panel.replaceChildren();
    panel.hidden = !domain;
    if (!domain) return;
    if (!directory) directory = domainDirectory(ctx.a, ctx.modules);
    const services = new Map(owners.map(s => [s.name, s]));
    const modules = (directory.get(domain) || []).filter(m => services.has(m.resource.service));
    const name = "Modules in " + domain;
    panel.setAttribute("aria-label", name);
    panel.append(el("h3", {}, name));
    if (!modules.length) {
      panel.append(note(ctx.readOnly ? "No modules assigned." :
        "No modules assigned. Inspect a service in Project catalogue to set a module’s domain."));
    } else {
      const total = modules.reduce((n, m) => n + m.references.length, 0);
      panel.append(note(label(modules.length, "module") + " · " + label(total, "local reference")));
      const entries = el("div", { class: "arch-list" });
      panel.append(entries);
      const rows = [];
      for (const { resource, references } of modules) {
        const owner = services.get(resource.service);
        const title = owner.name + " / " + resource.name;
        rows.push({ owner, resource, caption: title + (resource.archived ? " · Archived" : "") });
        for (const ref of references) {
          const suffix = ref.unresolved ? " · Unresolved" : ref.domain && ref.domain !== domain ? " · " + ref.domain : "";
          rows.push({ owner, resource, field: ref.field,
            caption: title + "." + ref.field + " → " + ref.target + suffix });
        }
      }
      function reveal(start, limit) {
        const end = Math.min(rows.length, limit);
        for (let i = start; i < end; i++) {
          const { owner, resource, field, caption } = rows[i];
          const entry = button(caption, null, () => {
            entry.focus({preventScroll:true});
            ctx.open(owner, resource.name, "schema", field, entry.dataset.returnKey);
          }, "plain arch-row");
          entry.dataset.returnKey = "domain-" + resource.id + "-" + i;
          entries.append(entry);
        }
        if (end < rows.length) {
          const more = button("Show more in this domain", "down", () => {
            more.remove();
            pages.domain = domain;
            pages.domainLimit = end + 40;
            reveal(end, pages.domainLimit);
            entries.children[end]?.focus();
            persist();
          }, "plain arch-row");
          entries.append(more);
        }
      }
      reveal(0, pages.domain === domain && Number.isSafeInteger(pages.domainLimit) ? Math.max(40, pages.domainLimit) : 40);
    }
    panel.append(el("h3", {}, "Service relationships"));
  };
}

// Selecting a service reconstructs the inspector. Retain only the last completed
// read for this exact, authorized source snapshot. Never serialize counters.
const observed = new WeakMap();

function traffic(ctx, panel, onRead, inspect, workflowOwner) {
  const links = ctx.a.integrations.filter((link) =>
    link.enabled && (!workflowOwner || (link.source === workflowOwner && link.trigger === "changeStatus")),
  );
  panel.classList.add("arch-traffic");
  const title = el("h3", {}, workflowOwner ? "Delivery activity" : "Observed traffic");
  const header = el("div", { class: "traffic-heading" }, title);
  panel.append(header);
  if (!ctx.operate) {
    panel.append(note("Open the saved workspace with its managed services to read delivery attempts."));
    return;
  }
  if (!links.length) {
    panel.append(
      note(
        workflowOwner
          ? "No active transition deliveries for this service."
          : "No active delivery contracts in this project. An API declaration alone has no delivery counters.",
      ),
    );
    return;
  }
  const state = el(
    "p",
    { role: "status", class: "arch-note" },
    workflowOwner
      ? "Check deliveries after a status change. Each contract counts attempts, including retries."
      : "Read sender counters to see attempts. Unreachable services remain unknown.",
  );
  const list = el("div", { class: "arch-traffic-results" });
  function render({ data, checked }) {
    const idle = new Set(inactiveDeliveries(links, data).map(link => link.id));
    const unavailable = links.filter((link) => !data.get(link.id)).length;
    state.textContent =
      "Checked " +
      checked.toLocaleTimeString() +
      " · " +
      (links.length - unavailable) +
      " of " +
      links.length +
      (links.length === 1 ? " contract reported. " : " contracts reported. ") +
      (idle.size ? label(idle.size, "contract") + " with no recorded use. " : "") +
      "Failure rates use completed attempts.";
    let index = 0;
    function more() {
      const end = Math.min(index + 40, links.length);
      const first = index;
      while (index < end) {
        const link = links[index++];
        const entry = el(
          "div",
          { class: "traffic-reading", role: "group", "aria-label": link.id + " · v" + link.version },
          el("strong", {}, workflowOwner
            ? link.sourceModule + " · " + (link.transition?.join(" → ") || "Any completed transition")
            : link.source + " → " + link.target),
          ...(workflowOwner ? [el("span", {}, "To " + link.target + " / " + link.targetModule)] : []),
          el("span", {}, link.id + " · v" + link.version),
        );
        const metrics = data.get(link.id);
        if (!metrics) entry.append(el("span", {}, "Unavailable · Check the sender and its saved version."));
        else
          entry.append(
            el("strong", {}, label(metrics.attempts, "attempt")),
            el(
              "span",
              {},
              metrics.errorRate === null
                ? "No completed attempts"
                : Number(metrics.errorRate.toFixed(1)) + "% failed",
            ),
            el(
              "span",
              {},
              "Last latency · " + (metrics.latencyMs === null ? "—" : metrics.latencyMs + " ms"),
            ),
            el(
              "span",
              {},
              metrics.retries +
                (metrics.retries === 1 ? " retry" : " retries") +
                " · " +
                metrics.pending +
                " pending · " +
                metrics.dead +
                " dead",
            ),
            el("span", {}, "Circuit · " + (metrics.breaker || "—")),
          );
        if (idle.has(link.id)) entry.append(
          el("strong", {}, "No recorded use"),
          el("span", {}, "This version has no attempts, pending deliveries or failed messages. Check with the owner before retiring it."),
        );
        entry.append(button("Inspect " + link.id, null, () => inspect("activity", link), "plain"));
        list.append(entry);
      }
      if (first) list.children[first].querySelector("button").focus();
      if (index < links.length) {
        const next = button("More readings", null, () => {
          next.remove();
          more();
        });
        list.append(next);
      }
    }
    more();
  }
  // A single sender's readings must never replace the whole project's
  // observations or surface when a different service is selected.
  if (!observed.has(ctx.a)) observed.set(ctx.a, new Map());
  const snapshots = observed.get(ctx.a);
  const scope = workflowOwner ? "workflow:" + workflowOwner : "traffic";
  const prior = snapshots.get(scope);
  if (prior) render(prior);
  const refresh = action(workflowOwner ? "Refresh deliveries" : "Refresh traffic", "refresh", async () => {
    if (refresh.disabled) return;
    refresh.disabled = true;
    state.textContent = "Reading managed senders…";
    list.replaceChildren();
    snapshots.delete(scope);
    onRead?.(new Map());
    try {
      const data = await collectTraffic(links, ctx.operate, ctx.signal);
      if (!data || ctx.signal.aborted) return;
      const snapshot = { data, checked: new Date() };
      snapshots.set(scope, snapshot);
      render(snapshot);
      onRead?.(data);
    } catch {
      if (!ctx.signal.aborted)
        state.textContent = "Could not verify the counters. Check the managed services and refresh.";
    } finally {
      if (!ctx.signal.aborted) refresh.disabled = false;
    }
  });
  header.append(refresh);
  panel.append(state, list);
  return prior?.data;
}

// These views are local projections, never persisted as services, relationships or permissions.
export function mapPerspective({ ctx, lens, nodes, selected, folded, choose, filter, inspect, pick }) {
  const current = nodes.find((s) => s.id === selected && !s.external);
  const facts = privateViews.has(lens) ? summarizeMap(ctx.services, ctx.modules) : null;
  const panel = el("div", { class: "arch-perspective" });
  const selector = picker("Map view", mapViews, lens, choose);
  selector.classList.add("map-view-picker");
  selector.dataset.returnKey = "map-view-picker";
  selector.title = mapViews[lens];
  const units = new Map();
  const excluded = new Set();
  const buttons = new Map();
  const hidden = el("p", { role: "status", class: "arch-note" });
  let readings = new Map();
  let caption = "";
  function refreshGroups() {
    let total = 0;
    excluded.clear();
    for (const [key, group] of units) {
      buttons.get(key).setAttribute("aria-expanded", String(!folded.has(key)));
      if (folded.has(key)) {
        total += group.length;
        for (const n of group) excluded.add(n.id);
      }
    }
    hidden.textContent = label(total, "service") + " hidden by deployment unit";
  }
  if (lens === "deployment") {
    for (const n of nodes) {
      if (n.external) continue;
      if (!units.has(n.unit)) units.set(n.unit, []);
      units.get(n.unit).push(n);
    }
    panel.append(el("h3", {}, "Deployment units"), hidden);
    for (const [key, group] of units) {
      const toggle = button(
        key + " · " + label(group.length, "service"),
        null,
        () => {
          if (folded.has(key)) folded.delete(key);
          else folded.add(key);
          refreshGroups();
          filter();
        },
        "plain arch-row deployment-toggle",
      );
      toggle.append(icon("down"));
      buttons.set(key, toggle);
      panel.append(toggle);
    }
    refreshGroups();
    caption = "Units group service definitions. Suggested ports do not indicate a running server.";
  } else if (lens === "traffic") {
    readings =
      traffic(
        ctx,
        panel,
        (data) => {
          readings = data;
          filter();
        },
        inspect,
      ) || new Map();
    caption =
      "Lines represent attempts reported by a managed sender. Delivery activity contains the individual traces.";
  } else if (facts) {
    const description = {
      modules:
        "References stay within the owning service. The map shows cross-service identifiers and mapped contracts.",
      database:
        "Each service owns its store. Matching engines do not imply a shared database. Lines show explicit data-access declarations.",
      access: "Shows IAM owners and explicit permission settings. A dependency does not grant access.",
      workflow:
        "Arrows inside a module describe allowed transitions. Lines on the map show integration triggers.",
    };
    caption = description[lens];
    panel.append(el("h3", {}, mapViews[lens]));
    if (current) {
      const f = facts.get(current.name);
      const database = databases[current.database] || current.database;
      if (lens === "database")
        panel.append(
          note(database + " · " + label(f.modules.length, "module") + " owned by " + current.label),
        );
      if (lens === "access")
        panel.append(
          note(
            current.identity
              ? "This service owns IAM."
              : "No local identity provider declared for this service.",
          ),
        );
      const values = {
        access: f.grants,
        modules: f.references,
        workflow: f.flows,
        database: f.modules.map((m) => ({ module: m.name, text: label(m.fields.length, "field") })),
      }[lens];
      if (!values.length)
        panel.append(
          note(
            {
              modules: "No local references.",
              access: "No explicit grant overrides.",
              workflow: "No status transitions.",
              database: "No business modules.",
            }[lens],
          ),
        );
      // Back needs the opened row mounted before the shell restores focus.
      // Retain only the page size for this project, owner and map view.
      const key = JSON.stringify([ctx.a.project.id, current.id, lens]);
      const prior = history.state?.mapPerspective;
      let offset = 0;
      const more = (limit = offset + 40) => {
        const first = offset;
        for (const value of values.slice(offset, limit)) {
          const name = current.label + " / " + value.module + (value.field ? "." : " · ") + value.text;
          const row = button(
            name,
            null,
            () => {
              row.focus({ preventScroll: true });
              ctx.open(current, value.module, lens === "workflow" ? "workflow" : "schema",
                value.field, row.dataset.returnKey);
            },
            "plain arch-row",
          );
          row.dataset.returnKey = "perspective-" + current.id + "-" + offset;
          panel.append(row);
          if (first && first === offset) row.focus();
          offset++;
        }
        if (offset < values.length) {
          const next = button("Show more", null, () => {
            next.remove();
            more();
            history.replaceState({ ...history.state, mapPerspective: { key, limit: offset } }, "");
          });
          panel.append(next);
        }
      };
      more(prior?.key === key && Number.isSafeInteger(prior.limit) && prior.limit > 40 ? prior.limit : 40);
      if (lens === "workflow") {
        const activity = el("div");
        panel.append(activity);
        traffic(ctx, activity, null, inspect, current.name);
      }
    } else panel.append(note("Select a service on the map to see its details."));
  } else if (lens === "events")
    caption = "Event direction runs from publisher through the named topic to each subscriber.";
  else if (lens === "api")
    caption =
      "API direction runs from caller to provider. Dashed lines indicate unconfirmed or disabled relationships.";
  else if (lens === "external")
    caption = "Only documented external dependencies appear here. No network requests are sent.";
  return {
    selector,
    panel,
    caption,
    selectedOnly: byEndpoint.has(lens),
    accepts(e) {
      if (!inView(lens, e, readings)) return false;
      if (e.to.startsWith("external:") && !showExternal.has(lens)) return false;
      if (lens !== "deployment") return true;
      return !excluded.has(e.from) && !excluded.has(e.to);
    },
    hidden(n) {
      return (n.external && !showExternal.has(lens)) || (lens === "deployment" && folded.has(n.unit));
    },
    reopen(n) {
      if (lens === "deployment" && n && folded.delete(n.unit)) {
        refreshGroups();
        filter();
      }
    },
    title(n) {
      if (n.external) return "External provider";
      const summary = facts?.get(n.name);
      switch (lens) {
        case "deployment":
          return n.unit + (n.port ? " · suggested port " + n.port : "");
        case "modules":
          return (
            label(summary.references.length, "reference") + " · " + label(summary.modules.length, "module")
          );
        case "database":
          return (databases[n.database] || n.database) + " · " + label(n.owns.length, "module");
        case "access":
          return (n.identity ? "IAM owner · " : "") + label(summary.grants.length, "explicit grant");
        case "workflow":
          return label(summary.modules.filter((m) => m.statuses?.length).length, "status workflow");
        default:
          return "";
      }
    },
    get reading() {
      return readings;
    },
  };
}

// The evidence comes only from the current architecture. Neither a match on a
// name nor opening a path contacts another service or grants access to it.
export function impactInspector({
  a, node, edge, exactEdge, resource, field, byId, route, open, desc, find, signal,
  trace, mapControls, modules: definitions, rootService,
}) {
  const panel = el("div", { class: "impact-inspector" });
  if (!node) {
    panel.append(
      el("h3", {}, "Choose a service"),
      note("Select a provider to see which services could be affected by a change."),
      button("Find a service", "search", find, "plain arch-row"),
    );
    return panel;
  }
  const owner = byId.get(node);
  const selected = a.resources.find((m) => m.id === resource);
  const property = selected && Object.keys(selected.fields).find((path) => selected.fields[path] === field);
  const contract = edge?.to === node ? edge : undefined;
  const result = trace;
  const title = exactEdge ? contract.contract || "Unresolved contract"
    : selected ? owner.label + " / " + selected.name + (property ? "." + property : "")
      : owner.label + " · Impact";
  const key = JSON.stringify([a.project.id, node, edge?.id, resource, field]);
  const saved = history.state?.impact;
  const initial = saved?.key === key ? saved : {};
  const pages = new Map();
  let query = typeof initial.query === "string" ? initial.query.slice(0, 180) : "";
  function remember(action) {
    const impact = { key, query, action, pages: Object.fromEntries(pages) };
    history.replaceState({ ...history.state, impact }, "");
  }
  function link(label, id, visit) {
    const row = button(label, null, () => {
      remember(id);
      visit();
    }, "plain arch-row");
    row.dataset.returnKey = "impact-" + id;
    return row;
  }
  function operation(e, key = "operation-" + e.id) {
    return link(desc(e), key, () => route("architecture", e.to, e.id));
  }
  const name = id => byId.get(id)?.label || "Unknown service";
  function consumers(item) {
    const { items, limited } = result.paths(item.id);
    const contracts = [...new Set(items.map(path => path[0].contract || "Unnamed"))];
    const preview = contracts.slice(0, 2).join(" or ") +
      (contracts.length > 2 || limited ? " …" : "");
    const summary = el("summary", {},
      el("span", {}, el("strong", {}, name(item.id)), " · ", el("small", {}, preview)),
      icon("down"));
    const details = el("details", { class: "impact-consumer" }, summary);
    const id = "caller-" + item.id;
    const prefix = "step-" + item.id + "/";
    let expanded = false;
    const fill = () => {
      if (expanded) return;
      expanded = true;
      const service = byId.get(item.id);
      details.append(link("Open " + service.label, id, () => route("architecture", item.id)));
      if (item.depth > 1) details.append(note("A service depends on this provider through other services. Check each step for a breaking change."));
      items.forEach((path, i) => {
        if (items.length > 1) details.append(el("h4", {}, "Path " + (i + 1)));
        for (const e of path) {
          details.append(operation(e, prefix + i + "/" + e.id));
        }
      });
      if (limited) details.append(note("Showing the first " + items.length + " shortest paths. More paths exist."));
    };
    details.addEventListener("toggle", () => { if (details.open) fill(); });
    if (initial.action === id || (typeof initial.action === "string" && initial.action.startsWith(prefix))) {
      fill();
      details.open = true;
    }
    return details;
  }
  function pageList(target, id, rows, make, title, pageSize = 12) {
    const limit = id === "fields" && query !== initial.query ? 0 : initial.pages?.[id];
    let end = 0;
    function reveal(max, before = null) {
      const start = end;
      end = Math.min(rows.length, max);
      pages.set(id, end);
      // Several sections share this panel. Keep new rows at the disclosure,
      // ahead of later headings, filters and actions.
      for (let i = start; i < end; i++) target.insertBefore(make(rows[i]), before);
      if (end < rows.length) {
        const next = button("Show more " + title, "down", () => {
          const first = next.previousElementSibling;
          reveal(end + pageSize, next);
          next.remove();
          remember();
          const entry = first?.nextElementSibling;
          const focus = entry?.querySelector("summary, button") || entry;
          // Static index descriptions need focus without an extra tab stop.
          if (focus && focus.tabIndex < 0) focus.tabIndex = -1;
          focus?.focus();
        }, "plain arch-row");
        next.setAttribute("aria-description", end + " of " + rows.length + " shown");
        target.insertBefore(next, before);
      }
    }
    reveal(Number.isSafeInteger(limit) && limit > 0 ? limit : pageSize);
  }
  const back = button("Return to architecture", "layers", () =>
    route("architecture", node, contract?.id), "plain arch-row");
  const evidence = el("div", { class: "impact-evidence" });
  panel.append(
    el("h3", {}, title),
    note(exactEdge ? "Only this contract starts the trace."
      : property ? "Only explicit mappings to this field start the trace."
        : selected ? "Only contracts naming this module start the trace."
          : "These services depend on this provider. Review each path for breaking changes."),
    mapControls,
    evidence,
  );
  for (const [group, rows] of [
    ["Direct", result.changes.filter(item => item.depth === 1)],
    ["Transitive", result.changes.filter(item => item.depth > 1)],
  ]) {
    evidence.append(el("h4", {}, group + " · " + rows.length));
    if (rows.length) pageList(evidence, group, rows, consumers, "consumers");
    else evidence.append(note("No evidenced consumers."));
  }
  for (const [id, rows, title, explanation] of [
    ["boundary", result.boundary, "Unverified links", "The trace stops at missing, proposed or disabled contracts."],
    ["unmapped", result.unmapped, "Missing mappings", "These contracts do not identify the selected resource. Check the mapping before counting the caller."],
  ]) {
    if (!rows.length) continue;
    evidence.append(el("h4", {}, title + " · " + rows.length), note(explanation));
    pageList(evidence, id, rows, operation, "links", 4);
  }
  if (contract && field && !exactEdge) panel.append(link("Trace only this contract", "exact", () => route("impact", node, contract.id)));
  if (selected) {
    const spec = definitions.find(m => m.name === selected.name && (m.service || rootService) === owner.name);
    const indexes = (spec?.impactIndexes || impactIndexes(spec))
      .filter(index => !property || Object.hasOwn(index.fields, property));
    if (indexes.length) {
      panel.append(
        el("h4", {}, "Local indexes · " + indexes.length),
        note("Changing an index alone does not change an API contract. Review the migration for write costs and possible duplicates."),
      );
      pageList(panel, "indexes", indexes, index => {
        const fields = Object.entries(index.fields)
          .map(([name, order]) => name + (order === 1 ? " ascending" : " descending")).join(" → ");
        return note((index.unique ? "Unique index" : "Index") + " · " + fields);
      }, "indexes", 4);
    }
    panel.append(link("Open " + selected.name + (property ? "." + property : ""), "schema", () =>
      open(owner, selected.name, "schema", property)));
  }
  if (contract || selected) panel.append(link("Trace whole service", "service", () => route("impact", node)));
  panel.append(back);

  const owned = a.resources.filter(m => m.service === owner.name);
  if (!owned.length) return panel;
  const fields = owned.flatMap(m => Object.entries(m.fields).map(([path, id]) => ({ m, path, id, title:m.name + "." + path })));
  const modules = el("div", {});
  const choices = el("div", {});
  const filter = input(query, { type:"search", maxlength:180, "aria-label":"Search impact fields", placeholder:"Module or field" });
  const count = el("p", { role:"status", class:"arch-note" });
  const search = () => {
    const value = query.trim().toLowerCase();
    const matches = value ? fields.filter(f => f.title.toLowerCase().includes(value)) : fields;
    count.textContent = matches.length ? matches.length + " of " + fields.length + " fields" :
      fields.length ? "No matching fields. Try a different name." : "No fields in this service.";
    choices.replaceChildren();
    modules.hidden = !!value;
    pageList(choices, "fields", matches, f =>
      link("Trace " + f.title, "field-" + f.m.id + "-" + f.id, () => route("impact", node, "", f.m.id, f.id)),
      "fields", 20);
  };
  filter.addEventListener("input", () => {
    query = filter.value;
    search();
    remember();
  });
  panel.append(el("h3", {}, "Trace a module or field"));
  if (fields.length) panel.append(el("div", {class:"arch-actions"}, filter), count);
  pageList(modules, "modules", owned, m =>
    link("Trace module " + m.name, "module-" + m.id, () => route("impact", node, "", m.id)), "modules", 6);
  panel.append(modules, choices);
  search();
  if (initial.action) requestAnimationFrame(() => {
    if (signal.aborted || !panel.isConnected || document.querySelector("dialog[open]")) return;
    const target = Array.from(panel.querySelectorAll("[data-return-key]")).find(row =>
      row.dataset.returnKey === "impact-" + initial.action);
    if (target && (document.activeElement === document.body || document.activeElement.matches("h1"))) target.focus({preventScroll:true});
  });
  return panel;
}
