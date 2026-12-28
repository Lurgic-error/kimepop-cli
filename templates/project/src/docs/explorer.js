// The reference and its search index are built from the running Swagger
// instance. The schema, auth store, parameter drafts and transport stay native.
(() => {
  "use strict";
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  function el(name, attrs, ...children) {
    const node = document.createElement(name);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
      else if (value !== undefined) node.setAttribute(key, String(value));
    }
    node.append(...children.filter((child) => child != null));
    return node;
  }
  const paths = {
    layers: "m2 7 10-5 10 5-10 5z M2 12l10 5 10-5M2 17l10 5 10-5",
    panel: "M4 3h16q2 0 2 2v14q0 2-2 2H4q-2 0-2-2V5q0-2 2-2ZM9 3v18",
    menu: "M3 6h18M3 12h18M3 18h18",
    search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
    book: "M12 5q-5-3-10-1v15q5-2 10 1 5-3 10-1V4q-5-2-10 1v15",
    grid: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
    box: "m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10",
    braces: "M8 3H6q-1 0-1 2v4q0 3-3 3 3 0 3 3v4q0 2 1 2h2M16 3h2q1 0 1 2v4q0 3 3 3-3 0-3 3v4q0 2-1 2h-2",
    down: "m6 9 6 6 6-6",
    copy: "M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2zM15 5V4q0-1-2-1H5q-2 0-2 2v8q0 2 1 2h1",
    check: "M4 12l5 5L20 6",
    close: "M6 6l12 12M18 6 6 18",
    shield: "M12 2q5 3 9 3v6q0 6-9 11-9-5-9-11V5q4 0 9-3zm-4 10 3 3 5-6",
    people: "M11 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M1 21v-2q0-5 6-5t6 5v2M16 3a4 4 0 0 1 0 8m1 3q5 0 5 5v2",
    file: "M13 2H5v20h14V8zm0 0v6h6m-10 5h6m-6 4h6",
    clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2",
    linked: "M8 5h8M5 8v8m14-8v8M8 19h8M2 2h6v6H2zM16 2h6v6h-6zM2 16h6v6H2zM16 16h6v6h-6z",
    business: "M5 21V3h12v18M17 9h4v12M3 21h20M9 7h1m3 0h1m-5 4h1m3 0h1m-5 4h1m3 0h1m-3 6v-3",
    graph: "M3 3v18h18M8 16v-4m5 4V5m5 11V8",
    chat: "M21 6q0-3-3-3H6Q3 3 3 6v15l4-4h11q3 0 3-3zM7 8h10M7 12h6",
    server: "M5 3h14q2 0 2 2v4q0 2-2 2H5q-2 0-2-2V5q0-2 2-2zM5 14h14q2 0 2 2v3q0 2-2 2H5q-2 0-2-2v-3q0-2 2-2zM7 7h.1M7 17.5h.1",
    download: "M12 3v12m-5-5 5 5 5-5M4 15v4q0 2 2 2h12q2 0 2-2v-4",
    route: "m7 7-5 5 5 5m10-10 5 5-5 5m-3-14-4 18",
    wallet: "M20 7H4q-2 0-2-2t2-2h13v4M2 5v14q0 2 2 2h16zm0 5h-6v4h6",
    pin: "M12 22q-8-8-8-13a8 8 0 1 1 16 0q0 5-8 13zM15 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
    bell: "M19 11q0-8-7-8t-7 8l-2 6h18zM9 20q3 3 6 0",
    help: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9a3 3 0 1 1 5 2l-2 2v1m0 3h.01",
    moon: "M20.8 13.2A9 9 0 0 1 10.8 3 9 9 0 1 0 20.8 13.2Z",
    sun: "M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1",
  };
  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const path = document.createElementNS(svg.namespaceURI, "path");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "kp-icon");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("focusable", "false");
    path.setAttribute("d", Object.hasOwn(paths, name) ? paths[name] : paths.box);
    svg.append(path);
    return svg;
  }
  const btn = (label, attrs, ...content) =>
    el("button", { type: "button", "aria-label": label, title: label, ...attrs }, ...content);
  const text = (v) => typeof v === "string" ? v : "";
  const title = (s) => s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ")
    .replace(/^\w/, (c) => c.toUpperCase());
  function showDialog(label, body, action, commit) {
    const previous = document.activeElement;
    const dialog = el("dialog", { class: "kp-dialog", "aria-label": label });
    const close = () => dialog.close();
    const dismiss = btn(action ? "Cancel" : "Close", { onclick: close }, action ? "Cancel" : "Close");
    const go = action && btn(action, { class: "kp-primary", onclick: () => { close(); commit(); } }, action);
    dialog.append(el("div", { class: "kp-dialog-title" }, el("h2", {}, label),
      btn("Close dialog", { onclick: close, class: "kp-plain" }, icon("close"))),
      el("div", { class: "kp-dialog-content" }, ...body),
      el("div", { class: "kp-dialog-actions" }, dismiss, go));
    document.body.append(dialog);
    dialog.addEventListener("close", () => dialog.remove(), { once: true });
    dialog.showModal();
    dismiss.focus();
    return { dialog, previous };
  }
  const keyOf = (method, path) => method.toLowerCase() + " " + path;
  function index(ui, spec) {
    const tags = new Map((spec.tags || []).map((item) => [item.name, item]));
    const methods = new Set();
    const groups = new Map();
    const lookup = new Map();
    const services = new Set();
    const readonly = ui.getConfigs().supportedSubmitMethods;
    const visible = Array.isArray(readonly) ? new Set(readonly.map((value) => value.toLowerCase())) : null;
    // Use Swagger's own tag grouping and operation identifiers so even
    // untagged and multiply tagged operations keep their real deep links.
    ui.specSelectors.taggedOperations().forEach((group, tag) => {
      const meta = tags.get(tag);
      const label = text(meta?.["x-displayName"]) || title(tag);
      const item = { tag, label, icon: text(meta?.["x-icon"]) || "box", rows: [] };
      group.get("operations").forEach((op) => {
        const method = op.get("method").toLowerCase();
        const path = op.get("path");
        const data = op.get("operation");
        const id = data.get("__originalOperationId") || data.get("operationId") || op.get("id");
        const key = keyOf(method, path);
        const service = data.get("x-group");
        if (service != null) services.add(service);
        const summary = data.get("summary") || title(text(id).replace(new RegExp("^" + escapeRegex(tag) + "[-_]", "i"), ""));
        const words = [tag, label, method, path, id, summary].join(" ").toLowerCase();
        const row = { item, method, path, id, key, words, summary, runnable: !visible || visible.has(method) };
        item.rows.push(row);
        lookup.set(key, row);
        methods.add(method);
      });
      if (item.rows.length) groups.set(tag, item);
    });
    const ordered = Array.from(groups.values());
    const order = Array.from(tags.keys());
    if (order.length) {
      const rank = (t) => tags.has(t) ? order.indexOf(t) : order.length;
      ordered.sort((a, b) => rank(a.tag) - rank(b.tag));
    }
    return { ordered, groups, lookup, methods, services, visible };
  }
  function escapeRegex(s) {
    return s.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&");
  }
  // Preserve intact domains where possible. Both small specs and large
  // generated specs use the same native Swagger controls on every page.
  function pagesFor(rows) {
    const pages = [];
    let page = new Map(), total = 0;
    for (const group of rows) {
      if (total && total + group.length > 48) { pages.push(page); page = new Map(); total = 0; }
      for (const row of group) {
        if (total === 48) { pages.push(page); page = new Map(); total = 0; }
        if (!page.has(row.item.tag)) page.set(row.item.tag, new Set());
        page.get(row.item.tag).add(row.key);
        total++;
      }
    }
    if (total) pages.push(page);
    return pages;
  }
  function mount(ui, spec, root) {
    const data = index(ui, spec);
    const info = spec.info || {};
    const name = text(info.title) || "API reference";
    const schemas = Object.keys(spec.components?.schemas || spec.definitions || {});
    const compact = matchMedia("(max-width: 920px)");
    const dark = matchMedia("(prefers-color-scheme: dark)");
    const getOnly = data.visible?.size === 1 && data.visible.has("get");
    const noun = data.services.size ? "Domains" : "Groups";
    let active = { tag: "", method: "", q: "", page: 0, models: false };
    let visible = new Map(), previousToken = "", serial = 0, applying = false;
    const viewHistory = new Map();
    const originalFilter = ui.fn.opsFilter;
    const doc = document.documentElement;
    const main = el("div", { id: "kp-main", tabindex: -1, role: "region", "aria-label": "API explorer" });
    const navigation = el("nav", { id: "kp-navigation", "aria-label": "API navigation" });
    const drawer = el("dialog", { id: "kp-drawer", "aria-label": "API navigation" });
    const search = el("input", { type: "search", autocomplete: "off", spellcheck: "false",
      id: "kp-search", placeholder: "Search endpoints", "aria-label": "Search endpoints" });
    const clear = btn("Clear search", { class: "kp-plain", onclick: () => {
      search.focus(); request({ q: "" }, false);
    } }, icon("close"));
    const count = el("span", { id: "kp-count", "aria-live": "polite", "aria-atomic": "true" });
    const navToggle = btn("Toggle navigation", { id: "kp-menu", class: "kp-plain", "aria-controls": navigation.id });
    const theme = btn("Change theme", { id: "kp-theme", class: "kp-plain" });
    const status = el("div", { class: "kp-toast", role: "status" });
    let notice;
    function announce(message) {
      status.textContent = message;
      clearTimeout(notice);
      notice = setTimeout(() => { status.textContent = ""; }, 2500);
    }
    async function copy(value, label) {
      try { await navigator.clipboard.writeText(value); announce(label + " copied"); }
      catch {
        const input = el("textarea", { readonly: "", "aria-label": label, spellcheck: "false" }, value);
        showDialog("Copy " + label.toLowerCase(), [input]);
        input.select();
      }
    }
    function styleTheme(mode) {
      doc.dataset.kpTheme = mode;
      const next = mode === "dark" ? "light" : "dark";
      const title = "Switch to " + next + " theme";
      theme.title = title;
      theme.setAttribute("aria-label", title);
      theme.replaceChildren(icon(mode === "dark" ? "sun" : "moon"));
    }
    function followSystem() { styleTheme(dark.matches ? "dark" : "light"); }
    dark.addEventListener("change", followSystem);
    followSystem();
    theme.onclick = () => styleTheme(doc.dataset.kpTheme === "dark" ? "light" : "dark");

    const isMac = /Mac|iPhone|iPad/.test(navigator.platform);
    const modifier = isMac ? "⌘ K" : "Ctrl K";
    function help() {
      const shortcuts = [[modifier, "Search endpoints"], ["Esc", "Clear search or close a panel"], ["?", "Show shortcuts"]];
      const about = $$(".information-container .info > :not(hgroup)", root)
        .filter((node) => node.textContent.trim()).map((node) => node.cloneNode(true));
      for (const node of about) for (const part of [node, ...$$("[id]", node)]) part.removeAttribute("id");
      const { dialog, previous } = showDialog("Using the explorer", [
        el("p", {}, "Select an endpoint, choose Try it out and fill in the required values. Choose Execute to send a real request."),
        el("p", {}, getOnly ? "Only GET requests can run here. Other methods show documentation."
          : "Writes affect the connected service. Use a test database and check the result before repeating a write."),
        ...shortcuts.map(([key, label]) => el("div", { class: "kp-shortcut" }, label, el("kbd", {}, key))),
        about.length ? el("details", {}, el("summary", {}, "About this API", icon("down")), ...about) : null,
      ]);
      dialog.addEventListener("close", () => {
        // Navigation can move into the closed drawer while help is open.
        if (navigation.contains(previous) && !previous.getClientRects().length) navToggle.focus();
      }, { once: true });
    }
    const openAPI = el("a", { class: "kp-download", href: "/docs.json", download: "openapi.json",
      "aria-label": "Download OpenAPI JSON", title: "Download OpenAPI JSON" }, icon("download"), el("span", {}, "OpenAPI"));
    const header = el("header", { id: "kp-header" },
      el("div", { class: "kp-id" }, navToggle, el("span", { class: "kp-brand" }, icon("layers"), "Kimepop"),
        el("span", { class: "kp-slash", "aria-hidden": "true" }, "/"), el("span", { class: "kp-product" }, "API explorer")),
      el("div", { class: "kp-actions" }, theme, openAPI));
    const skip = el("a", { href: "#kp-main", class: "kp-skip", onclick: (event) => {
      event.preventDefault(); main.focus();
    } }, "Skip to endpoints");
    const all = btn("All endpoints", { onclick: () => choose("") }, icon("grid"), el("span", {}, "All endpoints"),
      el("small", {}, String(data.lookup.size)));
    const model = schemas.length && $("section.models", root)
      ? btn("Schemas", { onclick: () => choose("", true) }, icon("braces"), el("span", {}, "Schemas"),
        el("small", {}, String(schemas.length))) : null;
    const sideList = el("div", { class: "kp-domains" });
    const navItems = new Map();
    for (const item of data.ordered) {
      const link = btn(item.label, { "data-tag": item.tag, onclick: () => choose(item.tag) },
        icon(item.icon), el("span", {}, item.label), el("small", {}, String(item.rows.length)));
      sideList.append(link);
      navItems.set(item.tag, link);
    }
    navigation.append(
      el("div", { class: "kp-drawer-heading" }, "API explorer", btn("Close navigation", { class: "kp-plain",
        onclick: () => drawer.close() }, icon("close"))),
      el("div", { class: "kp-nav-groups" }, all, model,
        data.ordered.length ? el("div", { class: "kp-caption" }, noun, el("span", {}, String(data.ordered.length))) : null,
        sideList),
      btn("Keyboard shortcuts", { onclick: help, class: "kp-help" }, icon("help"), el("span", {}, "Keyboard shortcuts"), el("kbd", {}, "?")),
    );
    function setNav() {
      const expanded = compact.matches ? drawer.open : !doc.classList.contains("kp-folded");
      navToggle.setAttribute("aria-expanded", String(expanded));
      navToggle.replaceChildren(icon(compact.matches ? "menu" : "panel"));
      navToggle.title = expanded ? "Hide navigation" : "Show navigation";
    }
    function placeNavigation() {
      if (drawer.open) drawer.close();
      if (compact.matches) drawer.append(navigation);
      else main.before(navigation);
      setNav();
    }
    compact.addEventListener("change", placeNavigation);
    drawer.addEventListener("close", setNav);
    navToggle.onclick = () => {
      if (compact.matches) {
        drawer.showModal();
        ($("[aria-current]", navigation) || all).focus();
      } else doc.classList.toggle("kp-folded");
      setNav();
    };
    const normalServer = spec.servers?.[0]?.url || "/";
    const standard = (spec.servers?.length || 0) <= 1
      && ["/", location.origin, location.origin + "/"].includes(normalServer);
    if (standard) root.classList.add("kp-same-host");
    const copyURL = standard ? btn("Copy service address", { class: "kp-base", onclick: () => copy(location.origin, "Service address") },
      icon("server"), el("code", {}, location.host), icon("copy")) : null;
    const host = el("div", { class: "kp-meta" }, copyURL, count,
      data.services.size ? el("span", {}, data.services.size + (data.services.size === 1 ? " service" : " services")) : null);
    const pageTitle = el("h1", { id: "kp-heading", tabindex: "-1" }, name);
    const heading = el("div", { class: "kp-heading-row" }, pageTitle,
      info.version ? el("span", { class: "kp-version" }, "v" + String(info.version).replace(/^v/i, "")) : null);
    const readOnly = getOnly ? btn("Only GET requests can be run here", { class: "kp-mode", onclick: help },
      icon("shield"), "GET only") : null;
    const intro = el("div", { class: "kp-intro" }, el("div", { class: "kp-identity" }, heading, host), readOnly);
    const input = el("div", { class: "kp-query" }, icon("search"), search, el("kbd", {}, modifier), clear);
    const filters = el("div", { id: "kp-filters", role: "group", "aria-label": "Filter by HTTP method" });
    const select = el("select", { "aria-label": "HTTP method", id: "kp-method" });
    const methodOptions = ["", ...["get","post","put","patch","delete","head","options","trace"].filter((key) => data.methods.has(key))];
    for (const method of methodOptions) {
      const label = method ? method.toUpperCase() : "All";
      filters.append(btn(label, { "data-method": method, onclick: () => request({ method }) }, label));
      select.append(el("option", { value: method }, method ? label : "All methods"));
    }
    select.onchange = () => request({ method: select.value });
    const methodWrap = el("div", { class: "kp-method-picker" }, select, icon("down"));
    const tools = el("div", { id: "kp-toolbar" }, input, filters, methodWrap);
    const emptyTitle = el("h2"), emptyText = el("p");
    const noResults = el("div", { id: "kp-no-results", role: "status" }, icon("search"), emptyTitle, emptyText,
      btn("Clear filters", { onclick: () => choose("") }, "Clear filters"));
    const pagination = el("nav", { id: "kp-pages", "aria-label": "Endpoint pages" });
    const shell = el("div", { id: "kp-shell" }, skip, header, main, drawer, status);
    const slot = el("div", { class: "kp-top" }, intro, tools, noResults);
    root.before(shell);
    main.append(slot, root, pagination);
    doc.classList.add("kp-active");
    root.setAttribute("role", "presentation");
    document.title = name + " · Kimepop API explorer";
    placeNavigation();
    const auth = $(".auth-wrapper", root);
    let layoutFrame;
    const applyLayout = () => {
      layoutFrame = 0;
      const width = auth ? $(".authorize", auth)?.getBoundingClientRect().width || 0 : 0;
      const available = tools.clientWidth;
      const space = width ? (Math.ceil(width) + 12) + "px" : "0px";
      if (doc.style.getPropertyValue("--kp-authorization") !== space)
        doc.style.setProperty("--kp-authorization", space);
      if (available > 0) {
        const rem = parseFloat(getComputedStyle(doc).fontSize);
        const min = methodOptions.length * Math.max(72, rem * 4.55) + 8;
        tools.classList.toggle("kp-multiline", available < min + 330);
        const small = innerWidth <= 480 || available < min || methodOptions.length > 6;
        if (tools.classList.contains("kp-small") !== small) {
          const focused = filters.contains(document.activeElement) || document.activeElement === select;
          tools.classList.toggle("kp-small", small);
          if (focused) (small ? select : $('[aria-pressed=true]', filters))?.focus({ preventScroll: true });
        }
      }
    };
    const observer = new ResizeObserver(() => {
      if (!layoutFrame) layoutFrame = requestAnimationFrame(applyLayout);
    });
    applyLayout();
    observer.observe(header);
    observer.observe(tools);
    if (auth) observer.observe($(".authorize", auth) || auth);
    search.addEventListener("input", () => request({ q: search.value }, false));
    document.addEventListener("keydown", (event) => {
      if (event.defaultPrevented || $(".modal-ux", root) || $("dialog[open]")) return;
      const editing = event.target.closest("input,textarea,select,[contenteditable=true]");
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && !active.models) {
        event.preventDefault(); search.focus(); search.select();
      } else if (event.key === "Escape" && event.target === search && search.value) {
        event.preventDefault(); request({ q: "" }, false);
      } else if (event.key === "?" && !editing && !event.metaKey && !event.ctrlKey) {
        event.preventDefault(); help();
      }
    });
    // Feed only matching operations to Swagger's own list renderer. No
    // change to the OpenAPI document, method, server or auth credentials.
    ui.fn.opsFilter = (groups, token) => {
      if (token !== previousToken) return originalFilter(groups, token);
      const selected = groups.filter((_group, tag) => visible.has(tag)).map((group, tag) =>
        group.update("operations", (ops) => {
          const rows = ops.filter((op) => visible.get(tag).has(keyOf(op.get("method"), op.get("path"))));
          return getOnly ? rows.sortBy((op) => op.get("method") === "get" ? 0 : 1) : rows;
        }));
      const order = Array.from(visible.keys());
      return selected.sortBy((_v, tag) => order.indexOf(tag));
    };
    const dirty = new Set();
    function rowAt(block) {
      const path = $(".opblock-summary-path", block)?.dataset.path || $(".opblock-summary-path", block)?.textContent;
      const method = $(".opblock-summary-method", block)?.textContent;
      return method && path && data.lookup.get(keyOf(method, path.replace(/[\u200b\u200d]/g, "").trim()));
    }
    root.addEventListener("input", (event) => {
      if (event.target.matches(".kp-example-view")) return;
      const block = event.target.closest(".opblock.is-open");
      if (block && event.target.closest(".parameters-container,.body-param,.request-body,.opblock-section-request-body"))
        dirty.add(block);
    });
    window.addEventListener("beforeunload", (event) => {
      if (Array.from(dirty).some((block) => block.isConnected)) { event.preventDefault(); event.returnValue = ""; }
    });
    const hash = () => active.models ? "#/schemas" : "#/" + encodeURIComponent(active.tag);
    const url = () => location.pathname + location.search + hash();
    function remember(push, route = location.href) {
      const id = push ? ++serial : history.state?.kpView || ++serial;
      viewHistory.set(id, { view: { ...active }, top: main.scrollTop, focus: document.activeElement?.id });
      if (viewHistory.size > 100) viewHistory.delete(viewHistory.keys().next().value);
      history[push ? "pushState" : "replaceState"]({ kpView: id }, "", route);
    }
    function choose(tag, models = false) {
      if (drawer.open) drawer.close();
      request({ tag, models, q: "", method: "" });
    }
    function syncControls() {
      if (search.value !== active.q) search.value = active.q;
      clear.hidden = !active.q;
      $("kbd", input).hidden = !!active.q;
      select.value = active.method;
      for (const button of $$("button", filters))
        button.setAttribute("aria-pressed", String(button.dataset.method === active.method));
      const current = active.models ? model : navItems.get(active.tag) || all;
      for (const item of [all, model, ...navItems.values()]) {
        if (item === current) item.setAttribute("aria-current", "page");
        else item?.removeAttribute("aria-current");
      }
    }
    function resultSet(state) {
      const words = state.q.toLowerCase().trim().split(/\s+/);
      const scoped = state.tag ? [data.groups.get(state.tag)].filter(Boolean) : data.ordered;
      const rows = state.models ? [] : scoped.map((g) => g.rows.filter((row) =>
        (!state.method || row.method === state.method) && words.every((term) => row.words.includes(term)),
      )).filter((list) => list.length);
      const total = new Set(rows.flat().map((row) => row.key)).size;
      const pages = pagesFor(rows);
      const index = Math.max(0, Math.min(state.page, pages.length - 1));
      return { page: pages[index] || new Map(), index, pages: pages.length, total };
    }
    function request(change, push = true, state = null, address = null) {
      const next = { ...active, page: 0, ...change };
      const result = resultSet(next);
      next.page = result.index;
      const commit = () => {
        if (push) remember(false);
        if (state && address) history.replaceState(state, "", address);
        active = next;
        render(result);
        main.scrollTop = 0;
        if (!state) remember(push, url());
        if (change.page !== undefined || change.tag !== undefined) pageTitle.focus({ preventScroll: true });
      };
      const lost = [...dirty].filter((block) => {
        const row = rowAt(block);
        return block.isConnected && row && !Array.from(result.page.values()).some((list) => list.has(row.key));
      });
      if (!lost.length) return commit();
      syncControls();
      showDialog("Discard unsent edits?", [
        el("p", {}, "Changing this view will remove input from " + lost.length +
          (lost.length === 1 ? " endpoint." : " endpoints.")),
        ...lost.map((block) => el("code", {}, rowAt(block).key)),
      ], "Discard edits", () => { lost.forEach((block) => dirty.delete(block)); commit(); });
    }
    function render(result) {
      applying = true;
      syncControls();
      visible = result.page;
      main.classList.toggle("kp-models", active.models);
      pageTitle.textContent = active.models ? "Schemas" : data.groups.get(active.tag)?.label || name;
      heading.querySelector(".kp-version")?.toggleAttribute("hidden", !!active.tag || active.models);
      count.textContent = active.models ? schemas.length + (schemas.length === 1 ? " schema" : " schemas") :
        result.total + (result.total === 1 ? " endpoint" : " endpoints");
      tools.hidden = active.models;
      noResults.hidden = !!result.total || active.models;
      if (!result.total) {
        const none = data.lookup.size === 0;
        emptyTitle.textContent = none ? "No endpoints yet" : "No matching endpoints";
        emptyText.textContent = none ? "Add a module to the service and refresh its API reference."
          : "Try a different path, operation or HTTP method.";
        $("button", noResults).hidden = none;
      }
      pagination.hidden = result.pages <= 1;
      pagination.replaceChildren();
      if (!pagination.hidden) {
        const previous = btn("Previous", { onclick: () => request({ page: active.page - 1 }) }, "Previous");
        const next = btn("Next", { onclick: () => request({ page: active.page + 1 }) }, "Next");
        previous.disabled = result.index === 0;
        next.disabled = result.index === result.pages - 1;
        pagination.append(previous, el("span", {}, "Page " + (result.index + 1) + " of " + result.pages), next);
      }
      previousToken = "kp-view-" + (++serial);
      ui.layoutActions.updateFilter(previousToken);
      // A collapsed tag must not hide the only search hit.
      if (active.q || active.tag || active.method) for (const tag of visible.keys())
        if (ui.layoutSelectors.isShown(["operations-tag", tag], true) === false)
          ui.layoutActions.show(["operations-tag", tag], true);
      applying = false;
    }

    function adapt() {
      // The explorer owns the page heading. Keep Swagger's version and spec
      // information, including in builds that emit a second h1 here.
      const duplicate = $(".information-container h1.title", root);
      if (duplicate) {
        const title = el("h2", {}, ...duplicate.childNodes);
        for (const attr of duplicate.attributes) title.setAttribute(attr.name, attr.value);
        duplicate.replaceWith(title);
      }
      for (const block of dirty)
        if (!block.isConnected || !(block.classList.contains("is-open") && $(".try-out__btn.cancel", block)) ||
          $(".live-responses-table .response-col_status", block)?.textContent.trim().match(/^2\d\d/))
          dirty.delete(block);
      for (const tag of $$(".opblock-tag", root)) {
        const info = data.groups.get(tag.dataset.tag);
        if (!info) continue;
        const n = visible.get(info.tag)?.size;
        if (!n || tag.dataset.kpTotal === String(n)) continue;
        tag.dataset.kpTotal = n;
        const link = $("a", tag);
        if (link) {
          link.setAttribute("aria-label", info.label);
          link.title = info.tag;
          if (!link.querySelector(".kp-group-name"))
            link.append(el("span", { class: "kp-group-name" }, icon(info.icon), info.label));
          link.dataset.count = n;
        }
        const toggle = $("button", tag);
        if (toggle) toggle.setAttribute("aria-label", "Toggle " + info.label);
      }
      for (const block of $$(".opblock", root)) {
        const row = rowAt(block);
        if (!row) continue;
        const description = $(".opblock-summary-description", block);
        if (description && !description.textContent.trim() && !description.dataset.summary)
          description.dataset.summary = row.summary;
        const element = $(".opblock-summary-control", block);
        if (element && !element.hasAttribute("aria-label"))
          element.setAttribute("aria-label", row.method.toUpperCase() + " " + row.path);
        const link = $(".opblock-summary-path a", block);
        if (link) link.tabIndex = -1;
        const wrapper = $(".opblock-body", block);
        if (!row.runnable && wrapper && !$(".kp-read-hint", wrapper))
          wrapper.prepend(el("p", { class: "kp-read-hint" }, "Reference only. This explorer allows live GET requests."));
      }
    }
    let frame;
    const decorate = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; adapt(); });
    };
    new MutationObserver(decorate).observe(root, { childList: true, subtree: true });
    function fromHash() {
      const parts = location.hash.slice(1).replace(/^\//, "").split("/");
      try {
        const tag = decodeURIComponent(parts[0] || "");
        const operation = parts[1] && decodeURIComponent(parts[1]);
        if (!tag && !operation) return { tag: "", models: false };
        if (model && !data.groups.has(tag) && ["schemas", "models"].includes(tag))
          return { models: true, tag: "" };
        const group = data.groups.get(tag) || data.ordered.find((g) => g.tag.replaceAll(" ", "_") === tag);
        if (!group || parts.length > 2) return null;
        const match = operation ? group.rows.findIndex((r) => r.id === operation) : 0;
        if (match < 0) return null;
        return { tag: group.tag, models: false, page: Math.floor(match / 48) };
      } catch { return null; }
    }
    const initial = fromHash();
    if (initial) Object.assign(active, initial);
    else if (location.hash) announce("This API link is unavailable. Showing the endpoint list.");
    render(resultSet(active));
    adapt();
    remember(false);
    if (active.tag) navItems.get(active.tag)?.scrollIntoView({ block: "nearest" });
    window.addEventListener("popstate", (event) => {
      if (applying) return;
      const prior = viewHistory.get(event.state?.kpView);
      const target = prior?.view || fromHash();
      if (!target) return;
      if (!prior && active.tag === target.tag && !active.models) return;
      const change = prior ? target : { q: "", method: "", ...target };
      request(change, false, event.state || {}, location.href);
      if (prior) requestAnimationFrame(() => {
        main.scrollTop = prior.top;
        if (prior.focus) document.getElementById(prior.focus)?.focus({ preventScroll: true });
      });
    });
    window.addEventListener("hashchange", () => {
      if (applying) return;
      const target = fromHash();
      if (!target || !target.tag || visible.has(target.tag)) return;
      request({ ...target, q: "", method: "" }, false, {}, location.href);
    });
  }

  function ready() {
    const root = document.getElementById("swagger-ui");
    if (!root) return;
    const start = () => {
      const ui = window.ui;
      if (!ui?.specSelectors?.specJson || !$(".information-container", root)) return;
      const spec = ui.specSelectors.specJson().toJS();
      if (!spec.info) return;
      pending.disconnect();
      mount(ui, spec, root);
    };
    const pending = new MutationObserver(start);
    pending.observe(root, { childList: true, subtree: true });
    start();
  }
  if (document.readyState === "complete") ready();
  else window.addEventListener("load", ready, { once: true });
})();

