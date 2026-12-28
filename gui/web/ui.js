export function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "class") node.className = value;
    else if (value !== undefined) node.setAttribute(key, value);
  }
  node.append(...children.filter((child) => child != null));
  return node;
}

// Reads can be retried. Write failures and unresolved receipts must supply
// their own safe actions instead of inheriting a generic retry button.
export function workflowState(kind, title, detail, actions = [], heading = "h3") {
  const pending = kind === "loading";
  const warning = ["error","unknown"].includes(kind);
  const marker = pending ? "layers" : warning ? "attention" : kind==="success" ? "check" : "search";
  return el("section", { class:"workflow-state state-"+kind, "aria-busy":String(pending) },
    el("div", { class:"state-summary", role:warning?"alert":"status" },
      el(heading,{},icon(marker),el("span",{},title)),
      detail ? el("p",{},detail) : null),
    actions.length ? el("div",{class:"state-actions"},...actions) : null);
}

const paths = {
  fit: "M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5M8 9h8v6H8z",
  fullscreen: "M9 3H3v6M15 3h6v6M9 21H3v-6M15 21h6v-6",
  restore: "M3 9h6V3M15 3v6h6M9 21v-6H3M21 15h-6v6",
  attention:"M12 2 2 21h20L12 2z M12 9v5m0 3v.2",
  home: "M3 10l9-7 9 7v10H3z M9 20v-7h6v7",
  server:
    "M5 3h14q2 0 2 2v4q0 2-2 2H5q-2 0-2-2V5q0-2 2-2z M5 13h14q2 0 2 2v4q0 2-2 2H5q-2 0-2-2v-4q0-2 2-2z M7 7h.1M7 17h.1",
  forward: "m9 5 7 7-7 7",
  checklist: "M9 6h12M9 12h12M9 18h12M2 5l1.5 1.5L6 4M2 11l1.5 1.5L6 10M2 17l1.5 1.5L6 16",
  grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
  refresh: "M20 11a8 8 0 0 0-14-5L3 9m0-6v6h6m-5 4a8 8 0 0 0 14 5l3-3m0 6v-6h-6",
  undo: "M9 5 4 10l5 5M4 10h10a6 6 0 0 1 6 6v2",
  redo: "M15 5l5 5-5 5m5-5H10a6 6 0 0 0-6 6v2",
  integer: "M14 3H6l7 9-7 9h14M6 3h14M21 10l-5 5m0-5 5 5",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  sidebar: "M4 3h16q2 0 2 2v14q0 2-2 2H4q-2 0-2-2V5q0-2 2-2ZM9 3v18",

  gopher:
    "M5 5C1 1-1 8 3 9Q1 21 12 21T21 9C25 8 23 1 19 5Q12 0 5 5Z M4.5 9a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0M12.5 9a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0M8.5 9h.3m6.4 0h.3M10 14h4l-2 1zM10.5 16v2h3v-2",
  objectId: "M3 5h18v14H3z M7 10a2 2 0 1 0 4 0 2 2 0 1 0-4 0M6 16q3-5 6 0M15 10h3m-3 4h3",
  uuid: "M3 9V4h5m8 0h5v5m0 6v5h-5m-8 0H3v-5M8 8v8m4-8v8m4-8v8",
  ulid: "M3 6h10M3 12h7M3 18h4M17 20V4m-4 4 4-4 4 4",
  dateOnly: "M5 5h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V7q0-2 2-2zM7 3v4m10-4v4M3 10h18M8 15h2",
  timeOnly: "M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0M12 6v6l4 2",
  timestamp: "M9 20H3V5h17v4M7 3v4m9-4v4M3 10h9M11 17a5.5 5.5 0 1 0 11 0 5.5 5.5 0 1 0-11 0M16.5 14v3l2 1",
  duration: "M4 14a8 8 0 1 0 16 0 8 8 0 1 0-16 0M9 2h6M12 2v4m6 2 2-2M12 14l3-4",
  dateRange: "M3 5h18v16H3z M7 3v4m10-4v4M3 10h18M7 15h10m-2-2 2 2-2 2",
  phone: "M4 3h5l2 5-3 2q2 4 6 6l2-3 5 2v5q0 2-3 1C10 20 4 14 3 6q-1-3 1-3z",
  url: "M10 14l4-4M8 11l-3 3a4 4 0 0 0 6 6l3-3M10 7l3-3a4 4 0 0 1 6 6l-3 3",
  country: "M2 12a10 10 0 1 0 20 0 10 10 0 1 0-20 0M2 12h20M12 2q-8 10 0 20 8-10 0-20",
  address: "M12 22Q4 14 4 10a8 8 0 0 1 16 0q0 4-8 12zM9 10a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  coordinates: "M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0M12 1v6m0 10v6M1 12h6m10 0h6M12 12h.1",
  localizedText: "M2 6h12M8 3v3m3 0q-1 9-8 12M5 10q2 4 6 6M12 21l5-12 5 12m-8-4h6",
  geometry: "M12 3 3 10l4 11h10l4-11z M3 10l14 11M12 3 7 21",
  file: "M5 2h9l5 5v15H5z M14 2v6h5",
  image: "M3 3h18v18H3z M3 18l5-5 3 3 5-6 5 5M7 8a1.5 1.5 0 1 0 3 0 1.5 1.5 0 1 0-3 0",
  document: "M5 2h9l5 5v15H5z M14 2v6h5M9 12h6m-6 5h5",
  secret: "M3 9a6 6 0 1 0 12 0A6 6 0 1 0 3 9M13 13l8 8m-3-3 3-3m-6 0 2-2M8 8h.1",
  encrypted: "M5 10h14v11H5z M8 10V7a4 4 0 1 1 8 0v3M12 14v3",
  sequence: "M3 4h2v5M3 14q4-2 3 1l-3 5h4M11 6h10m-10 6h10m-10 6h10",
  actor: "M8 8a4 4 0 1 0 8 0 4 4 0 1 0-8 0M4 21a8 7 0 0 1 16 0",
  attachment: "m20 10-9 9a5.5 5.5 0 0 1-8-8l8-8a4 4 0 0 1 6 6l-8 8a2 2 0 0 1-3-3l8-8",
  quantity: "M4 9h16l2 12H2z M9 6a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  richText: "M6 3h7a4.5 4.5 0 0 1 0 9H6zm0 9h8a4.5 4.5 0 1 1 0 9H6z",
  layers: "m2 7 10-5 10 5-10 5z M2 12l10 5 10-5M2 17l10 5 10-5",
  folder: "M3 5h6l2 2h9q2 0 2 2v9q0 2-2 2H4q-2 0-2-2V7q0-2 1-2z",
  save: "M5 3h11l5 5v11q0 2-2 2H5q-2 0-2-2V5q0-2 2-2zM7 3v6h9V3M7 21v-7h10v7",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  external: "M14 4h6v6M20 4 10 14m9-1v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h5",
  sliders:
    "M2 6h4m5 0h11M2 18h11m5 0h4M6 6a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M13 18a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0",
  minus: "M5 12h14",
  plus: "M5 12h14M12 5v14",
  recordKey: "M14 13a6 6 0 1 0-3-3l-8 8v3h4v-3h3v-2z M17 7h.01",
  cube: "m12 2 9 5v10l-9 5-9-5V7z M3 7l9 5 9-5M12 12v10",
  book: "M12 6Q8 3 2 5v15q6-2 10 1 4-3 10-1V5Q16 3 12 6v15",
  pen: "m4 16 13-13q1-1 2 0l2 2q1 1 0 2L8 20l-6 2zM14 6l4 4",
  db: "M3 6a9 3.5 0 1 1 18 0 9 3.5 0 1 1-18 0v12a9 3.5 0 0 0 18 0V6M3 12a9 3.5 0 0 0 18 0",
  table: "M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2z M3 9h18M3 15h18M9 9v12",
  workflow:
    "M9 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0M2 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0M16 19a3 3 0 1 0 6 0 3 3 0 1 0-6 0M12 8v4M5 16v-2q0-2 2-2h10q2 0 2 2v2",
  terminal: "m4 5 7 7-7 7m9 0h8",
  copy: "M8 9q0-1 1-1h11q1 0 1 1v12H8zM4 16H3V3h13v1",
  trash: "M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7",
  down: "m5 9 7 7 7-7",
  x: "M6 6l12 12M6 18 18 6",
  check: "m4 12 5 5L20 6",
  boolean: "M8 5h8a7 7 0 0 1 0 14H8A7 7 0 0 1 8 5Zm8 4a3 3 0 1 0 0 6a3 3 0 1 0 0-6Z",
  menu: "M3 6h18M3 12h18M3 18h18",
  grip: "M9 5h.1m6 0h.1M9 12h.1m6 0h.1M9 19h.1m6 0h.1",
  pin: "M8 3h8m-7 0v7l-4 4v2h14v-2l-4-4V3M12 16v5",
  hand: "M8 12V5a1.5 1.5 0 0 1 3 0v6-8a1.5 1.5 0 0 1 3 0v8-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v7a7 7 0 0 1-7 7c-4 0-5-2-7-5l-3-5a1.6 1.6 0 0 1 2.5-2L8 12Z",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
};
export function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  return svg;
}
export const button = (title, glyph, onclick, cls = "", hidden = false) =>
  el(
    "button",
    { type: "button", class: cls, onclick, "aria-label": title, title: hidden ? title : undefined },
    glyph && icon(glyph),
    hidden ? null : el("span", {}, title),
  );
export const action = (title, glyph, fn, cls = "") => button(title, glyph, fn, "icon " + cls, true);

// Composite controls take their name from the visible action. Counts, help
// and shortcut hints stay in the accessible description, even when updated.
let captionID = 0;
export function describeControl(control, ...captions) {
  control.removeAttribute("aria-label");
  for (const caption of captions) {
    caption.id ||= "control-hint-" + ++captionID;
    caption.setAttribute("aria-hidden", "true");
  }
  if (captions.length) control.setAttribute("aria-describedby", captions.map((c) => c.id).join(" "));
}

export const actionContext = (text) => el("span", { class: "action-context" }, text);

export function swaggerLink(origin, available) {
  const port = /^https?:\/\/127\.0\.0\.1:(\d{4,5})$/.exec(origin)?.[1];
  if (available !== true || !port || +port < 1024 || +port > 65535) return null;
  const href = origin + "/docs";
  return el(
    "a",
    {
      class: "swagger-link",
      href,
      target: "_blank",
      rel: "noopener noreferrer",
      "aria-label": "Swagger UI",
      "aria-description": "Opens the running service’s API reference in a new tab.",
      title: "Open " + href + " in a new tab",
    },
    el("span", {}, "Swagger UI"),
    icon("external"),
  );
}
export const label = (name, control) => el("label", { class: "control" }, name, control);
export const input = (value, attrs = {}) =>
  el("input", { value, type: "text", maxlength: 63, autocomplete: "off", spellcheck: "false", ...attrs });

export function checkbox(name, checked, update, visible = false) {
  const box = el("input", {
    type: "checkbox",
    "aria-label": name,
    onchange: (e) => update(e.target.checked),
  });
  box.checked = checked;
  return el("label", { class: "box" }, box, icon("check"), visible ? name : null);
}

// The checked target and the only available submit button always agree.
// A separate request route protects older hosts from applying a copy in place.
export function sourceDestination(review, apply, publish, workspace = false) {
  const detail = el("div", { class: "source-copy-detail", hidden: "" },
    el("p", {}, workspace
      ? "Choose a private folder for the manifests and declared services. The original workspace stays unchanged."
      : "Choose a private folder for the reviewed source. The original project stays unchanged."),
    el("code", {}, "Kimepop-" + review.id + "/source"),
    el("p", {}, "Excludes Git history, installed dependencies, local .env files, database files and backups. Check authored files for private data."),
  );
  const alternative = button("Publish copy", "folder", publish, "primary");
  const target = checkbox("Publish a separate copy", false, (copy) => {
    detail.hidden = !copy;
    const panel = target.closest(".source-review, .workspace-review");
    for (const item of panel.querySelectorAll(".source-in-place")) item.hidden = copy;
    if (copy) apply.replaceWith(alternative);
    else alternative.replaceWith(apply);
  }, true);
  return el("div", { class: "source-destination" }, target, detail);
}

export function sourceCopyResult(receipt) {
  return el("div", { class: "source-copy-detail", role: "status" },
    el("p", {}, receipt.files + (receipt.files === 1 ? " file" : " files") + " in the folder you chose."),
    el("code", {}, receipt.folder),
    el("p", {}, "Your original files and draft are unchanged. Use Open project to select the new source folder."),
  );
}

export function copyPending(key, id) {
  try {
    return typeof id === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id) &&
      sessionStorage.getItem(key + ".copy") === id;
  } catch {
    return false;
  }
}

export function copyLocation(id) {
  return "Look for Kimepop-" + id + "/source in the folder you chose. Never open or run .incomplete.";
}

// This is a browser preference. It must never follow a project into a design or generated app.
const helpPreference = "kimepop.help-shortcut";
let pageHelp;
function questionHelp() {
  if (pageHelp !== undefined) return pageHelp;
  try {
    return localStorage.getItem(helpPreference) !== "off";
  } catch {
    return true;
  }
}

globalThis.addEventListener?.("storage", ({ key }) => {
  if (pageHelp !== undefined || (key !== null && key !== helpPreference)) return;
  for (const help of document.querySelectorAll("dialog[open] .key-help")) {
    help.querySelector("input").checked = questionHelp();
    help.querySelector("[role=status]").textContent = "Shortcut preference updated in another tab.";
  }
});

export function isHelpShortcut(event) {
  if (
    event.isComposing ||
    event.repeat ||
    event.altKey ||
    event.target.closest?.(
      "input,textarea,select,[contenteditable],[role=textbox],[role=searchbox],[role=combobox]",
    )
  )
    return false;
  if (event.ctrlKey || event.metaKey) return event.key === "/";
  return event.key === "?" && questionHelp();
}

export function keyboardHelp(workspace = false) {
  const status = el("small", { role: "status" }, "Applies to projects and workspaces in this browser.");
  const toggle = checkbox(
    "Use ? for help",
    questionHelp(),
    (enabled) => {
      try {
        localStorage.setItem(helpPreference, enabled ? "on" : "off");
        pageHelp = undefined;
        status.textContent = "Saved in this browser.";
      } catch {
        pageHelp = enabled;
        status.textContent = "Storage unavailable. This choice lasts until you leave this page.";
      }
    },
    true,
  );
  const row = (action, keys) => el("div", { class: "shortcut" }, action, el("kbd", {}, keys));
  const schema = document.querySelector(".schema-panel");
  const map = document.querySelector(".map-frame");
  const shortcuts = [];
  if (map) {
    shortcuts.push(
      row("Pan over a card", "Space + drag"),
      row("Pan on the minimap", "Drag or arrow keys"),
      row("Zoom at the pointer", "Alt + scroll"),
      row("Add or remove a card from the selection", "Shift + Space"),
      row("Clear a group", "Esc"),
      row(schema ? "Move a module 16 px" : "Move a card 16 px", "Shift + arrows"),
      row("Move 1 px", "Alt + Shift + arrows"),
      row("Resize a card", "Drag the bottom-right corner"),
      row("Resize selected cards together", "Shift + drag a corner"),
      row("Set exact size", "Click the corner"),
      row("Resize on the corner", "Arrows or Alt + arrows"),
    );
    if (map.querySelector(".arch-connect")) shortcuts.push(row("Connect services", "Drag the link icon"));
    if (schema) shortcuts.push(row("Reorder in automatic columns", "Alt + arrows"));
  } else if (schema) shortcuts.push(row("Move a module by its title", "Alt + arrows"));
  if (schema) {
    shortcuts.push(
      row("Choose a link target", "Arrows, Enter"),
      row("Cancel a move, field edit or link", "Esc"),
      row("Undo schema edit or move", "Ctrl+Z or ⌘Z"),
      row("Redo schema edit or move", "Ctrl+Shift+Z or ⇧⌘Z"),
    );
  } else if (map) {
    shortcuts.push(
      row("Cancel a drag", "Esc"),
      row("Undo layout", "Ctrl+Z or ⌘Z"),
      row("Redo layout", "Ctrl+Shift+Z or ⇧⌘Z"),
    );
  }
  return el(
    "div",
    { class: "key-help" },
    row(workspace ? "Find a service" : "Find a tool", "Ctrl+K or ⌘K"),
    workspace ? row("Open first match", "Enter") : row("Select a result", "↑ ↓ Enter"),
    row(workspace ? "Clear search or close" : "Close a dialog", "Esc"),
    row("Show help", "Ctrl+/ or ⌘/"),
    ...shortcuts,
    el("div", {}, toggle, status),
  );
}

export function panel(title, glyph, tool, body, count) {
  return el(
    "section",
    {},
    el("header", {}, el("h2", {}, icon(glyph), title, count == null ? null : el("small", {}, count)), tool),
    body,
  );
}

export function downloadFile(filename, type, content) {
  const url = URL.createObjectURL(new Blob([content], { type: type + ";charset=utf-8" }));
  const link = el("a", { href: url, download: filename });
  try {
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}

export function modal(title, ...children) {
  const dialog = el("dialog", { "aria-label": title, onclose: () => dialog.remove() });
  dialog.append(
    el(
      "header",
      {},
      el("h2", {}, title),
      action("Close", "x", () => dialog.close()),
    ),
    ...children,
  );
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

// A pointer click on Close or another record moves focus before the
// confirmation opens. Remember the last control within this editor only.
export function editorReturn(root) {
  let field;
  root.addEventListener("focusin", ({ target }) => {
    if (target.matches("input:not([type=hidden]),textarea,select,[role=combobox]")) field = target;
  });
  return () => {
    if (!field?.isConnected || !root.contains(field) || field.disabled || field.closest("[hidden]")) return;
    const { selectionStart, selectionEnd, selectionDirection } = field;
    field.focus({ preventScroll: true });
    if (selectionStart != null) field.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
  };
}

// Compare the rendered controls so undoing a change also clears the guard.
// Search text in an open listbox is not a saved field.
export function guardEditor(dialog, identity, editing = () => true, routed) {
  const form = dialog.querySelector("form");
  const current = () =>
    JSON.stringify(
      Array.from(form.querySelectorAll("input,textarea,.picker:not(.choice-select),button[aria-pressed]"))
        .filter((node) => !node.closest("[hidden]"))
        .map((node) =>
          node.matches("[aria-pressed]")
            ? node.getAttribute("aria-pressed")
            : node.matches(".picker")
              ? node.getAttribute("aria-label")
              : node.type === "checkbox"
                ? node.checked
                : node.value,
        ),
    );
  const original = current();
  const dirty = () => editing() && current() !== original;
  const leave = guardDialog(dialog, identity, dirty, undefined, routed);
  const error = form.querySelector('[role="alert"]');
  error.tabIndex = -1;
  form.addEventListener("submit", () => {
    if (dialog.open && error.textContent) error.focus();
  });
  return (next) => {
    if (!dialog.open) return;
    if (dirty()) return leave(next);
    dialog.close();
    next();
  };
}

// A multi-step review can replace all controls while retaining its draft.
// Its dynamic dismiss buttons call the returned leave function.
export function guardDialog(dialog, identity, changed, locked = () => false, routed) {
  const dirty = () => dialog.open && changed();
  const resume = editorReturn(dialog);
  function leave(next) {
    if (locked()) return;
    if (!dirty()) {
      dialog.close();
      return;
    }
    if ([...document.querySelectorAll("dialog[open]")].at(-1) !== dialog) return;
    const ask = modal(
      "Discard changes?",
      el("div", { class: "body" }, el("p", {}, "Unsaved changes to " + identity() + " will be lost.")),
    );
    ask.classList.add("domain-form");
    ask.append(
      el(
        "footer",
        {},
        button("Keep editing", null, () => {
          ask.close();
          resume();
        }),
        button(
          "Discard changes",
          null,
          () => {
            ask.close();
            dialog.close();
            next?.();
          },
          "danger",
        ),
      ),
    );
  }
  for (const close of [
    dialog.querySelector("header button"),
    dialog.querySelector('footer button[aria-label="Cancel"]'),
  ]) {
    close?.addEventListener(
      "click",
      (e) => {
        e.stopImmediatePropagation();
        leave();
      },
      true,
    );
  }
  dialog.oncancel = (e) => {
    e.preventDefault();
    leave();
  };
  const events = new AbortController();
  window.addEventListener(
    "beforeunload",
    (e) => {
      if (dirty()) {
        e.preventDefault();
        e.returnValue = "";
      }
    },
    { signal: events.signal },
  );
  window.navigation?.addEventListener(
    "navigate",
    (e) => {
      if (!dialog.open || !e.destination.sameDocument || e.navigationType !== "traverse") return;
      if (routed?.()) return;
      if (locked() || [...document.querySelectorAll("dialog[open]")].at(-1) !== dialog) {
        if (e.cancelable) e.preventDefault();
        return;
      }
      if (!dirty()) return dialog.close();
      if (!e.cancelable) return;
      e.preventDefault();
      leave(() => window.navigation.traverseTo(e.destination.key));
    },
    { signal: events.signal },
  );
  dialog.addEventListener("close", () => events.abort(), { once: true });
  return leave;
}

let dismiss;
export function notify(message) {
  const notice = document.querySelector("#notice");
  notice.textContent = message;
  clearTimeout(dismiss);
  dismiss = setTimeout(() => (notice.textContent = ""), 3500);
}

const descriptions = {
  string: "Short text",
  text: "Long text",
  email: "Email address",
  number: "Numeric value",
  integer: "Whole number",
  boolean: "True or false",
  date: "Date and time",
  enum: "Fixed choices",
  object: "Nested properties",
  json: "Flexible data",
  ref: "Related module",
  objectId: "External ID",
  attachment: "File metadata",
  actor: "User snapshot",
  decimal: "Exact number",
  money: "Amount + currency",
  quantity: "Value + unit",
  percentage: "0 to 100",
  currency: "ISO currency code",
  bigInteger: "Large integer",
  uuid: "Universal ID",
  ulid: "Sortable ID",
  dateOnly: "Calendar date",
  timeOnly: "Clock time",
  timestamp: "Time with zone",
  duration: "Time interval",
  dateRange: "Start and end",
  phone: "International phone",
  url: "Web address",
  country: "ISO country code",
  address: "Postal address",
  coordinates: "Latitude + longitude",
  localizedText: "Translations",
  geometry: "GeoJSON shape",
  file: "Managed file",
  image: "Managed image",
  document: "File ID + checksum",
  polymorphicRef: "Multiple modules",
  richText: "Restricted HTML",
  secret: "One-way hash",
  encrypted: "Protected text",
  sequence: "Automatic number",
};
const glyphs = {
  string: "Aa",
  number: "#",
  integer: "Z",
  text: "¶",
  email: "@",
  json: "{}",
  object: "{ }",
  decimal: ".0",
  money: "$",
  percentage: "%",
  ref: "↗",
  enum: "≡",
  currency: "¤",
  bigInteger: "10ⁿ",
};
const typeIcons = { date: "dateOnly", polymorphicRef: "workflow" };
export function typeSymbol(value) {
  if (!Object.hasOwn(descriptions, value)) return null;
  return el(
    "b",
    { class: "symbol " + value, "aria-hidden": true, "data-glyph": glyphs[value] },
    glyphs[value] ? null : icon(typeIcons[value] || value),
  );
}
export function item(value, text, types) {
  return el("span", { class: "choice" }, types ? typeSymbol(value) : null, text);
}

// A single listbox handles field types, relationships and database choices, including inside dialogs.
export function issuerPicker(selected, update) {
  return label(
    "IAM runtime",
    picker("IAM runtime", { node: "Node.js", go: "Go" }, selected || "node", update),
  );
}

const openPickers = new WeakMap();
let pickerSequence = 0;

export function closePicker(trigger) {
  const open = openPickers.get(trigger);
  const focused = open?.list.contains(document.activeElement);
  open?.close(false);
  return !!focused;
}

export function picker(
  name,
  options,
  value,
  update,
  { command = false, disabled = new Set(), delegated = false } = {},
) {
  const types = !delegated && name.startsWith("Type ");
  // A command opens a separate review. Choosing it never commits a value.
  const selected = command
    ? name
    : options[value] || (delegated ? name : value ? value + " (unavailable)" : "Choose");
  const trigger = el(
    "button",
    {
      type: "button",
      class: "picker",
      "aria-label": command ? name : name + " · " + selected,
      "aria-haspopup": "listbox",
      "aria-expanded": "false",
    },
    item(value, selected, types),
    icon("down"),
  );
  trigger.disabled = Object.keys(options).every((key) => disabled.has(key));
  function open(keyboard) {
    if (trigger.disabled || trigger.getAttribute("aria-expanded") === "true") return;
    // Scrolling can leave keyboard focus on an offscreen trigger. Reveal it
    // in its scroll container before measuring the anchored list.
    if (keyboard) trigger.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    const container = trigger.closest("dialog") || document.body;
    const list = el("div", { class: types ? "options catalog" : "options" });
    const results = el("div", { class: "results", role: "listbox", "aria-label": name, id: "picker-list-" + ++pickerSequence });
    trigger.setAttribute("aria-controls", results.id);
    const events = new AbortController();
    const anchor = new ResizeObserver(position);
    function close(restore = true) {
      if (events.signal.aborted) return;
      openPickers.delete(trigger);
      anchor.disconnect();
      events.abort();
      list.remove();
      trigger.removeAttribute("aria-controls");
      trigger.setAttribute("aria-expanded", "false");
      if (restore) trigger.focus({ preventScroll: true });
    }
    openPickers.set(trigger, { close, list });
    const keys = Object.keys(options);
    const rows = Object.entries(options).map(([key, text]) =>
      el(
        "button",
        {
          type: "button",
          role: "option",
          disabled: disabled.has(key) ? true : undefined,
          value: key,
          "aria-label": types ? undefined : text,
          "aria-description": types ? descriptions[key] : undefined,
          tabindex: -1,
          "aria-selected": key === value,
          onclick: () => {
            if (events.signal.aborted) return;
            if (!trigger.isConnected || trigger.matches(":disabled") || !trigger.getClientRects().length) return close(false);
            close();
            if (command || delegated) return update(key);
            trigger.firstChild.replaceWith(item(key, text, types));
            trigger.setAttribute("aria-label", name + " · " + text);
            value = key;
            update(key);
          },
        },
        item(key, text, types),
        types ? el("small", { "aria-hidden": true }, descriptions[key]) : null,
        el("span", { class: "tick" }, key === value ? icon("check") : null),
      ),
    );
    // Roving tabindex keeps exactly one visible option in the tab order.
    // Keyboard focus may move independently of the checked value.
    function tabStop(row) {
      for (const node of rows) node.tabIndex = node === row ? 0 : -1;
    }
    let search;
    if (rows.length > 10) {
      search = input("", {
        "aria-label": "Search " + name,
        "aria-controls": results.id,
        placeholder: types ? "Search " + rows.length + " types" : "Search…",
      });
      const empty = el("p", { role: "status" }, "No matches");
      empty.hidden = true;
      search.oninput = () => {
        const query = search.value.trim().toLowerCase();
        rows.forEach((row, i) => {
          const key = keys[i];
          const description = types ? descriptions[key] : options[key];
          row.hidden = ![key, description].some((text) => text?.toLowerCase().includes(query));
        });
        tabStop(
          rows.find((row) => !row.hidden && !row.disabled && row.getAttribute("aria-selected") === "true") ||
            rows.find((row) => !row.hidden && !row.disabled),
        );
        results.scrollTop = 0;
        empty.hidden = rows.some((row) => !row.hidden);
        position();
      };
      list.append(search, empty);
    }
    results.append(...rows);
    list.append(results);
    container.append(list);
    trigger.setAttribute("aria-expanded", "true");
    function position() {
      const b = trigger.getBoundingClientRect();
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop || 0;
      const bottom = top + (viewport?.height || innerHeight);
      const left = (viewport?.offsetLeft || 0) + 8;
      const right = left + (viewport?.width || innerWidth) - 16;
      if (!trigger.isConnected || !b.width || b.bottom <= top || b.top >= bottom || b.right <= left || b.left >= right) {
        return close(false);
      }
      // Keep one edge anchored, even when the catalogue is wider than the field.
      const room = Math.max(right - b.left, b.right - left);
      const width = Math.min(Math.max(b.width, types ? 342 : 180), room, right - left);
      const start = b.left + width <= right ? b.left : b.right - width;
      const below = bottom - b.bottom - 12;
      const above = b.top - top - 12;
      const height = types ? 358 : 300;
      const flip =
        below < Math.min(results.scrollHeight + (search?.offsetHeight || 0), height) && above > below;
      Object.assign(list.style, {
        width: width + "px",
        left: Math.max(left, Math.min(start, right - width)) + "px",
        top: flip ? "auto" : b.bottom + 4 + "px",
        bottom: flip ? document.documentElement.clientHeight - b.top + 4 + "px" : "auto",
        maxHeight: Math.min(height, Math.max(48, flip ? above : below)) + "px",
      });
    }
    position();
    if (events.signal.aborted) return;
    anchor.observe(trigger);
    const focus = (row) => {
      tabStop(row);
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: "nearest" });
    };
    focus(
      rows.find((row) => !row.disabled && row.getAttribute("aria-selected") === "true") ||
        rows.find((row) => !row.disabled),
    );
    const opts = { signal: events.signal, capture: true };
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!list.contains(e.target) && !trigger.contains(e.target)) close(false);
      },
      opts,
    );
    trigger.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        close();
      },
      opts,
    );
    trigger.addEventListener(
      "click",
      (e) => {
        e.stopImmediatePropagation();
        close();
      },
      opts,
    );
    window.addEventListener("resize", position, opts);
    window.visualViewport?.addEventListener("resize", position, opts);
    window.visualViewport?.addEventListener("scroll", position, opts);
    document.addEventListener(
      "scroll",
      (e) => {
        if (list.contains(e.target)) return;
        position();
      },
      opts,
    );
    if (container instanceof HTMLDialogElement) container.addEventListener("close", () => close(false), opts);
    list.onkeydown = (e) => {
      if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.activeElement === search && ["Home", "End"].includes(e.key)) return;
      const visible = rows.filter((row) => !row.hidden && !row.disabled);
      const index = visible.indexOf(document.activeElement);
      if (search && document.activeElement !== search && e.key.length === 1 && /[a-z0-9]/i.test(e.key)) {
        search.focus();
        search.value = e.key;
        search.dispatchEvent(new Event("input"));
        e.preventDefault();
        return;
      }
      if (document.activeElement === search && e.key === "Enter") {
        e.preventDefault();
        const query = search.value.trim().toLowerCase();
        const exact = visible.find((row) => String(options[row.value]).toLowerCase() === query);
        (exact || visible[0])?.click();
        return;
      }
      if (e.key === "Tab") {
        if (search && e.shiftKey && index !== -1) {
          e.preventDefault();
          return search.focus({ preventScroll: true });
        }
        if (search && !e.shiftKey && document.activeElement === search && visible.length) {
          e.preventDefault();
          return focus(visible.find((row) => row.tabIndex === 0) || visible[0]);
        }
        return close();
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        return close();
      }
      if (!visible.length) return;
      const dest = {
        ArrowDown: (index + 1) % visible.length,
        ArrowUp: index <= 0 ? visible.length - 1 : index - 1,
        Home: 0,
        End: visible.length - 1,
      }[e.key];
      if (dest !== undefined) {
        e.preventDefault();
        focus(visible[dest]);
      }
    };
  }
  trigger.onclick = (e) => {
    if (trigger.ariaExpanded !== "true") open(e.detail === 0);
  };
  trigger.onkeydown = (e) => {
    if (["ArrowUp", "ArrowDown"].includes(e.key)) {
      e.preventDefault();
      open(true);
    }
  };
  return trigger;
}

// The original buttons own the value, permissions, confirmation and routing.
// Only a committed change to those buttons updates the compact presentation.
const choiceLayouts = new WeakMap();
function choiceText(button) {
  if (button.dataset.choiceLabel) return button.dataset.choiceLabel;
  if (button.ariaLabel) return button.ariaLabel;
  const copy = button.cloneNode(true);
  copy.querySelectorAll('svg,[hidden],[aria-hidden="true"]').forEach((n) => n.remove());
  return copy.textContent.trim();
}

export function focusChoice(group) {
  if (!group) return;
  choiceLayouts.get(group)?.();
  focusSelected(group);
}

function focusSelected(group) {
  const target =
    group.querySelector(":scope > .choice-select:enabled") ||
    group.querySelector(":scope > [aria-pressed=true]:enabled:not([hidden])") ||
    group.querySelector(":scope > button:enabled:not([hidden])");
  target?.focus({ preventScroll: true });
}

export function responsiveChoices(group, label) {
  if (choiceLayouts.has(group)) return group;
  group.classList.add("choice-group");
  if (label) group.setAttribute("aria-label", label);
  let trigger,
    previous,
    sources = [];
  function sync() {
    const open = openPickers.get(trigger);
    const focused = group.contains(document.activeElement) || open?.list.contains(document.activeElement);
    if (!group.isConnected || !group.offsetWidth) {
      open?.close(false);
      return;
    }
    const buttons = Array.from(group.children).filter((n) =>
      n.matches("button:not(.choice-select):not([hidden])"),
    );
    const count = buttons.length;
    group.style.setProperty("--choice-count", String(count || 1));
    const compact = count > 0 && (innerWidth <= 480 || cramped(group, buttons));
    if (!compact) {
      if (trigger) {
        open?.close(false);
        trigger.remove();
        trigger = null;
        group.classList.remove("choice-compact");
        if (focused) focusSelected(group);
      }
      return;
    }
    const name = group.getAttribute("aria-label") || "View";
    const labels = buttons.map(choiceText);
    const selected = buttons.findIndex((b) => b.getAttribute("aria-pressed") === "true");
    const disabled = new Set(
      buttons.flatMap((b, i) => (b.matches(':disabled,[aria-disabled="true"]') ? [String(i)] : [])),
    );
    const signature = JSON.stringify([name, labels, selected, ...disabled]);
    if (trigger?.parentNode === group && previous === signature && buttons.every((b, i) => b === sources[i]))
      return;
    previous = signature;
    sources = buttons;
    open?.close(false);
    trigger?.remove();
    const options = Object.fromEntries(labels.map((text, i) => [i, text]));
    trigger = picker(
      name,
      options,
      String(selected),
      (key) => {
        const source = buttons[key];
        if (
          !source.isConnected ||
          source.parentElement !== group ||
          source.hidden ||
          source.matches(':disabled,[aria-disabled="true"]')
        )
          return;
        source.click();
        sync();
      },
      { delegated: true, disabled },
    );
    trigger.classList.add("choice-select");
    group.classList.add("choice-compact");
    group.append(trigger);
    if (focused) trigger.focus({ preventScroll: true });
  }
  choiceLayouts.set(group, sync);
  const resize = new ResizeObserver(sync);
  resize.observe(group);
  const changes = new MutationObserver(sync);
  changes.observe(group, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      "aria-pressed",
      "aria-label",
      "aria-disabled",
      "disabled",
      "hidden",
      "data-choice-label",
    ],
  });
  queueMicrotask(sync);
  return group;
}

// Measure real labels, icons and padding against the shared column width,
// including when columns are hidden behind the select in a narrow drawer.
function cramped(group, buttons) {
  // An intrinsic toolbar shrinks around its current dropdown label. Read
  // the actual grid width before deciding whether there is room to expand.
  const wasCompact = group.classList.contains("choice-compact");
  if (wasCompact) group.classList.remove("choice-compact");
  const available = group.clientWidth - 6;
  group.classList.add("choice-sizing");
  const width = Math.max(...buttons.map((b) => b.offsetWidth));
  group.classList.remove("choice-sizing");
  if (wasCompact) group.classList.add("choice-compact");
  return width * buttons.length > available + 1;
}

// A fixed-width control may not resize when its viewport crosses 480px.
globalThis.matchMedia?.("(max-width: 480px)").addEventListener("change", () => {
  for (const group of document.querySelectorAll(".choice-group")) choiceLayouts.get(group)?.();
});
