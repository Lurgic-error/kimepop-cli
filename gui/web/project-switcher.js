import {draftSummary, unpackDraft} from "./drafts.js";
import { action, button, el, icon, input, modal, panel, notify, actionContext, describeControl } from "./ui.js";
import { readDesign, starter } from "./design.mjs";

const drafts = "kimepop.service.";
const main = "kimepop.design.1";
const recentKey = "kimepop.recent-projects.1";
const draftReturnKey = "kimepop.project-drafts.1";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const folderLimit = 24;

// Keep the disambiguator on the tab's folder entry. Display order changes
// after every switch, including a visit from the full projects directory.
function folderNumber(entries, name) {
  const used = new Set(entries.filter((r) => r.name === name).map((r) => r.number));
  let n = 1;
  while (used.has(n)) n++;
  return n;
}

function folders() {
  try {
    const records = JSON.parse(sessionStorage.getItem(recentKey) || "[]");
    const entries = records
      .filter((r) => uuid.test(r?.id) && typeof r.name === "string" && r.name.length <= 128)
      .slice(0, folderLimit);
    // Adopt earlier tab histories before their order changes. An existing
    // number must never come from a path or the text of a capability.
    let migrated = false;
    for (const row of entries) {
      // DOM and history keys must never contain the folder capability.
      if (
        !uuid.test(row.anchor) ||
        entries.some((r) => r.id === row.anchor || (r !== row && r.anchor === row.anchor))
      ) {
        row.anchor = crypto.randomUUID();
        migrated = true;
      }
      const n = row.number;
      if (
        !Number.isInteger(n) ||
        n < 1 ||
        n > folderLimit ||
        entries.some((other) => other !== row && other.name === row.name && other.number === n)
      )
        row.number = folderNumber(entries, row.name);
    }
    if (migrated) {
      try {
        sessionStorage.setItem(recentKey, JSON.stringify(entries));
      } catch {
        // A tab with no remaining space can still open its older folders.
      }
    }
    return entries;
  } catch {
    return [];
  }
}

// Remember which design launched the folder picker, independently in each
// tab. A folder may have the same name as several unrelated browser drafts.
export function rememberSource(id, serviceKey) {
  if (!uuid.test(id) || (serviceKey && !uuid.test(serviceKey))) return;
  try {
    const recent = JSON.parse(sessionStorage.getItem(draftReturnKey) || "[]");
    const entries = recent.filter(([key]) => key !== id);
    entries.unshift([id, serviceKey || "original"]);
    sessionStorage.setItem(draftReturnKey, JSON.stringify(entries.slice(0, 24)));
  } catch {
    // The projects directory works even without a return shortcut.
  }
}

export function sourceDesign(id) {
  try {
    const entries = JSON.parse(sessionStorage.getItem(draftReturnKey) || "[]");
    const key = entries.find(([key]) => key === id)?.[1];
    if (key === "original" && localStorage.getItem(main)) return "/?view=overview";
    if (uuid.test(key) && localStorage.getItem(drafts + key)) return "/?view=overview&service=" + key;
  } catch {
    // Use the project directory when the original design is unavailable.
  }
}

// Like other editor capabilities, open folders last only for this tab. Never
// save an absolute path, project capability or authenticated session in a design.
export function rememberFolder(id, name, group = false) {
  if (!uuid.test(id) || !name) return;
  const previous = folders();
  const saved = previous.find((r) => r.id === id && r.name === name);
  const list = previous.filter((r) => r.id !== id).slice(0, folderLimit - 1);
  list.unshift({
    id,
    name,
    group,
    number: saved?.number ?? folderNumber(list, name),
    anchor: saved?.anchor || crypto.randomUUID(),
  });
  try {
    sessionStorage.setItem(recentKey, JSON.stringify(list));
  } catch {
    /* private browsing */
  }
}

export function forgetFolder(id) {
  try {
    sessionStorage.setItem(recentKey, JSON.stringify(folders().filter((r) => r.id !== id)));
    const entries = JSON.parse(sessionStorage.getItem(draftReturnKey) || "[]");
    sessionStorage.setItem(draftReturnKey, JSON.stringify(entries.filter(([key]) => key !== id)));
  } catch {
    /* the folder picker remains available */
  }
}

export function newDraft(draft, prepared) {
  const data = JSON.stringify(draft);
  readDesign(data);
  const id = crypto.randomUUID();
  try {
    localStorage.setItem(drafts + id, prepared ?? data);
  } catch {
    throw Error(
      "This project needs browser storage. Free some space or allow local storage, then try again.",
    );
  }
  return "/?service=" + id + "&view=overview";
}

function directory(state) {
  const entries = [];
  const names = new Map();
  function add(item) {
    names.set(item.name, (names.get(item.name) || 0) + 1);
    entries.push(item);
  }
  const { session, serviceKey } = state;
  const target = serviceKey ? drafts + serviceKey : main;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key !== main && !(key?.startsWith(drafts) && uuid.test(key.slice(drafts.length)))) continue;
      const url = new URL("/?view=overview", location.href);
      if (key !== main) url.searchParams.set("service", key.slice(drafts.length));
      const current = !session && key === target;
      try {
        const raw = localStorage.getItem(key);
        const data = draftSummary(raw);
        const example = key === main && JSON.stringify(data.draft) === JSON.stringify(starter());
        add({
          name: data.name,
          anchor: "draft-" + key,
          kind: example ? "Example" : "Draft",
          note:
            (data.runtime === "go" ? "Go" : "Node.js") +
            " · " +
            data.count +
            (data.count === 1 ? " module" : " modules"),
          current,
          url,
          draft: key !== main && !current ? { key, raw } : undefined,
          ref: key === main ? "Original" : key.slice(-8),
        });
      } catch {
        add({
          name: "Unreadable draft",
          anchor: "draft-" + key,
          kind: "Recovery",
          note: "Open to recover a copy",
          current,
          url,
          ref: key === main ? "Original" : key.slice(-8),
        });
      }
    }
  } catch {
    /* private browsing */
  }
  for (const f of folders()) {
    const url = new URL(f.group ? "/?view=workspace" : "/?view=overview", location.href);
    url.hash = "project=" + f.id;
    add({
      name: f.name,
      anchor: "folder-" + f.anchor,
      current: session === f.id,
      kind: f.group ? "Workspace" : "Project folder",
      ref: "Session " + f.number,
      note: "Open in this tab",
      url,
    });
  }
  if (!entries.some((r) => r.current) && state.name) {
    add({
      name: state.name,
      anchor: "current",
      current: true,
      kind: session ? "Project folder" : "Current design",
      note: session ? "Open in this tab" : "Unsaved",
      url: new URL(location.href),
    });
  }
  for (const row of entries) {
    if (names.get(row.name) > 1 && row.ref) row.kind += " · " + row.ref;
  }
  return entries.sort((a, b) => Number(b.current) - Number(a.current) || a.name.localeCompare(b.name));
}

function choose(row, ctx) {
  if (row.current) return ctx.home();
  ctx.leave(() => {
    const url = new URL(row.url);
    // Changing only a private fragment would leave the old request handler
    // active. Always create a fresh document when switching projects.
    if (url.pathname === location.pathname && url.search === location.search)
      url.searchParams.set("edit", "");
    location.assign(url);
  });
}

export function projectSwitcher(trigger, ctx) {
  const menu = el("div", { class: "project-picker", popover: "auto", id: "project-options" });
  const list = el("div", { role: "listbox", "aria-label": "Projects" });
  trigger.setAttribute("aria-controls", menu.id);
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  document.body.append(menu);
  let options = [];
  const search = input("", {
    "aria-label": "Search projects",
    placeholder: "Search projects",
    maxlength: 128,
  });
  const empty = el("p", { class: "empty", role: "status" }, "No matching projects.");
  const actions = el("div", { class: "project-commands" });
  const close = () => {
    if (menu.matches(":popover-open")) menu.hidePopover();
  };
  const activate = (fn) => {
    close();
    trigger.focus({ preventScroll: true });
    fn();
  };
  const command = (name, glyph, fn) => button(name, glyph, () => activate(fn), "plain");
  actions.append(
    command("All projects", "layers", ctx.projects),
    command("New project", "plus", ctx.create),
    command("Open project", "folder", ctx.open),
  );
  function highlight(option) {
    for (const o of options) o.tabIndex = o === option ? 0 : -1;
    option?.focus({ preventScroll: true });
    option?.scrollIntoView({ block: "nearest" });
  }
  function match() {
    const q = search.value.trim().toLowerCase();
    for (const o of options) o.hidden = !o.textContent.toLowerCase().includes(q);
    const first = options.find((o) => !o.hidden);
    empty.hidden = !!first;
    for (const o of options) o.tabIndex = o === first ? 0 : -1;
    list.scrollTop = 0;
  }
  search.oninput = match;
  function place() {
    if (!menu.matches(":popover-open")) return;
    const { left, bottom } = trigger.getBoundingClientRect();
    const width = Math.min(innerWidth - 16, 360);
    Object.assign(menu.style, {
      width: width + "px",
      left: Math.max(8, Math.min(innerWidth - width - 8, left)) + "px",
      top: bottom + 6 + "px",
      maxHeight: Math.max(60, innerHeight - bottom - 14) + "px",
    });
  }
  function open(last = false) {
    if (menu.matches(":popover-open")) return;
    options = directory(ctx.state()).map((row, i) => {
      const option = button(row.name, null, () => activate(() => choose(row, ctx)), "plain");
      option.setAttribute("role", "option");
      option.setAttribute("aria-label", row.name + " · " + row.kind);
      option.setAttribute("aria-selected", String(row.current));
      option.tabIndex = i === 0 ? 0 : -1;
      option.prepend(
        icon(row.kind.startsWith("Project") || row.kind.startsWith("Workspace") ? "folder" : "file"),
      );
      option.querySelector("span").append(" ", el("small", {}, row.kind));
      option.append(el("b", {}, row.current ? icon("check") : null));
      return option;
    });
    search.value = "";
    list.replaceChildren(...options);
    empty.hidden = true;
    menu.replaceChildren(
      ...(options.length > 5 ? [el("div", { class: "project-filter" }, search)] : []),
      list,
      empty,
      actions,
    );
    trigger.setAttribute("aria-expanded", "true");
    menu.showPopover({ source: trigger });
    place();
    if (search.isConnected && !last) search.focus();
    else highlight(last ? options.at(-1) : options[0]);
  }
  trigger.onclick = () => (menu.matches(":popover-open") ? close() : open());
  trigger.onkeydown = (e) => {
    if (["ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      open(e.key === "ArrowUp");
    }
  };
  menu.onbeforetoggle = (e) => {
    if (e.newState === "closed") trigger.setAttribute("aria-expanded", "false");
  };
  menu.onkeydown = (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
      trigger.focus();
      return;
    }
    const visible = options.filter((o) => !o.hidden);
    if (e.target === search && e.key === "Enter") {
      e.preventDefault();
      visible[0]?.click();
      return;
    }
    if (!visible.length || actions.contains(e.target)) return;
    const i = visible.indexOf(e.target);
    if (i < 0 && !["ArrowDown", "ArrowUp"].includes(e.key)) return;
    const next = {
      ArrowDown: (i + 1) % visible.length,
      ArrowUp: i <= 0 ? visible.length - 1 : i - 1,
      Home: 0,
      End: visible.length - 1,
    }[e.key];
    if (next !== undefined) {
      e.preventDefault();
      highlight(visible[next]);
    }
  };
  menu.addEventListener("focusout", (e) => {
    if (e.relatedTarget && !menu.contains(e.relatedTarget) && e.relatedTarget !== trigger) close();
  });
  window.addEventListener("resize", place);
}

async function manageDraft(row, ctx, refresh) {
  const { key, raw } = row.draft;
  const displayName = row.name + " · " + row.kind;
  const body = el("div", { class: "body" });
  const dialog = modal(displayName, body);
  const error = el("p", { role: "alert", tabindex: -1 });
  const cancel = button("Cancel", null, () => dialog.close());
  const footer = el("footer", {}, cancel);
  dialog.append(footer);
  let saved;
  body.append(el("p", {role:"status"}, "Opening saved design…"));
  try {
    saved = await unpackDraft(raw);
    if (!dialog.open) return;
    if (localStorage.getItem(key) !== raw) throw Error();
  } catch {
    error.textContent = "This draft changed or could not be read. Close this window and open the draft to review it.";
    body.replaceChildren(error);
    return;
  }
  body.replaceChildren();
  function remove() {
    try {
      if (localStorage.getItem(key) !== raw) {
        error.textContent = "This draft changed in another tab. Cancel to see the latest version.";
        error.focus();
        return;
      }
      localStorage.removeItem(key);
    } catch {
      error.textContent = "Browser storage is unavailable. Check the saved draft before trying again.";
      error.focus();
      return;
    }
    // The native close event runs later. Remove the row before returning
    // control to the list so a second click cannot open a deleted draft.
    dialog.removeEventListener("close", reconcile);
    dialog.close();
    if (ctx.root.isConnected) refresh();
    notify("Deleted the browser draft for " + row.name + ".");
  }
  function confirm() {
    const names = saved.modules.map((m) => m.name);
    const count = names.length + (names.length === 1 ? " module" : " modules");
    body.replaceChildren(
      el("p", {}, "Delete 1 browser draft for " + displayName + "? This cannot be undone."),
      el("p", {}, count + (names.length ? " · " + names.join(", ") : "")),
      el("p", {}, "Project folders, databases and downloaded designs will stay unchanged."),
      error,
    );
    footer.replaceChildren(cancel, button("Delete browser draft", "trash", remove, "danger"));
    cancel.focus();
  }
  body.append(
    el("p", {}, row.note + " · Saved in this browser"),
    button("Download design", "download", () => ctx.saveCopy(saved)),
    button("Delete draft", "trash", confirm, "danger"),
  );
  function reconcile() {
    try {
      if (localStorage.getItem(key) !== raw && ctx.root.isConnected) refresh();
    } catch {
      // Reloading the register should never prevent the dialog from closing.
    }
  }
  dialog.addEventListener("close", reconcile);
}

export function projectsPage(ctx) {
  let entries = directory(ctx.state());
  const editor = document.querySelector("#editor");
  const list = el("div", { class: "wb-list" });
  const filter = input(history.state?.projectQuery || "", {
    "aria-label": "Search projects",
    "data-return-key": "projects-search",
    placeholder: "Search projects",
    maxlength: 128,
  });
  const empty = el("p", { role: "status", class: "empty" }, "No projects match this search.");
  function reload() {
    entries = directory(ctx.state());
    refresh();
    filter.focus({ preventScroll: true });
  }
  function refresh() {
    const term = filter.value.trim().toLowerCase();
    list.replaceChildren();
    for (const row of entries) {
      if (![row.name, row.kind, row.note].join(" ").toLowerCase().includes(term)) continue;
      const title = row.name + " · " + row.kind;
      const key = "projects-" + row.anchor;
      const link = button(
        title,
        null,
        () => {
          // A different project opens in its own document, outside openView.
          history.replaceState({ ...history.state, top: editor.scrollTop, returnKey: key }, "");
          link.focus({ preventScroll: true });
          choose(row, ctx);
        },
        "plain wb-row",
      );
      link.dataset.returnKey = key;
      link.replaceChildren(
        el("span", { class: "wb-symbol" }, icon("folder")),
        el("span", { class: "wb-row-name" }, el("strong", {}, row.name), el("small", {}, row.note)),
        actionContext(" · "),
        el("span", { class: "wb-tag" }, row.kind),
        row.current ? icon("check") : icon("forward"),
      );
      describeControl(link, link.querySelector("small"));
      if (row.current) link.setAttribute("aria-current", "true");
      if (row.draft) {
        list.append(
          el(
            "div",
            { class: "project-entry" },
            link,
            action("Manage " + row.name, "sliders", () => manageDraft(row, ctx, reload)),
          ),
        );
      } else list.append(link);
    }
    if (!list.childElementCount) list.append(empty);
  }
  function changeQuery() {
    history.replaceState(
      {
        ...history.state,
        projectQuery: filter.value,
        returnKey: filter.dataset.returnKey,
        top: editor.scrollTop,
      },
      "",
    );
    refresh();
  }
  filter.oninput = changeQuery;
  filter.onkeydown = (e) => {
    if (e.key === "Escape") {
      filter.value = "";
      changeQuery();
    }
    if (e.key === "Enter") list.querySelector("button")?.click();
  };
  const tools = el(
    "div",
    { class: "wb-actions" },
    button("Import design", "document", ctx.importDesign),
    button("Combine designs", "layers", ctx.combineDesigns),
    button("Choose folder", "folder", ctx.open),
    button("Create project", "plus", ctx.create, "primary"),
  );
  ctx.root.append(
    panel(
      "Available projects",
      "folder",
      tools,
      el("div", {}, el("div", { class: "wb-filter" }, icon("search"), filter), list),
    ),
    el(
      "p",
      { class: "wb-hint" },
      "Import a Kimepop design or combine several into one browser draft. Choose JSON files up to 16 MiB in total. Open folders stay available in this tab while the local builder runs.",
    ),
  );
  refresh();
  function restore() {
    const { returnKey: key, top } = history.state || {};
    if (!key?.startsWith("projects-")) return;
    const initial = document.activeElement;
    requestAnimationFrame(() => {
      if (
        ctx.signal.aborted ||
        !list.isConnected ||
        document.querySelector("dialog[open]") ||
        (document.activeElement !== initial && document.activeElement !== document.body)
      )
        return;
      const row = Array.from(list.querySelectorAll("[data-return-key]")).find(
        (el) => el.dataset.returnKey === key,
      );
      if (!row && key !== filter.dataset.returnKey) {
        notify(
          entries.some((r) => "projects-" + r.anchor === key)
            ? "This project no longer matches your search."
            : "This project is no longer available in this tab.",
        );
      }
      const target = row || filter;
      editor.scrollTop = top || 0;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest" });
    });
  }
  restore();
  window.addEventListener(
    "pageshow",
    (event) => {
      if (!event.persisted) return;
      entries = directory(ctx.state());
      refresh();
      restore();
    },
    { signal: ctx.signal },
  );
}
