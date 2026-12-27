import { responsiveChoices, workflowState, el, button, action, input, icon, modal, checkbox, picker, label, notify } from "./ui.js";
import { databases } from "./design.mjs";
import { separateOverlaps } from "./map-views.mjs";

const svg = (tag, attrs) => {
  const n = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
};

// A tab may move its camera independently. Only card geometry and pins
// require a decision if two tabs have edited the same personal layout.
const layoutStamp = value => JSON.stringify([value?.layoutKey, value?.boxes ?? {}, value?.pins ?? []]);
function readCamera(raw) {
  try {
    const item = JSON.parse(raw);
    if (item?.zoom >= 0.08 && item.zoom <= 3 && Array.isArray(item.pins) &&
        Array.isArray(item.selection) && item.boxes && typeof item.boxes === "object" &&
        !Array.isArray(item.boxes) && Object.values(item.boxes).every(b => b &&
          [b.x, b.y, b.w].every(Number.isFinite) && b.w > 0 && (b.height == null || Number.isFinite(b.height)))) {
      return item;
    }
  } catch { /* A malformed camera must not prevent the project from opening. */ }
  return null;
}

// A personal camera. The caller supplies the card identities and domain actions.
// All geometry is in unscaled CSS pixels. Only the viewport changes while panning.
export function mapTools({ board, nodes, key, searchLabel, searchHint = searchLabel, results, choose, draw, signal, initial, sharedLayout, overviewOnOpen, startFullScreen, onLayoutHistory, onPinChange }) {
  const schema = board.classList.contains("diagram");
  const flow = board.classList.contains("flow-board");
  const minWidth = flow ? 200 : schema ? 216 : 232;
  const minHeight = flow ? 144 : schema ? 104 : 96;
  const maxSize = 4096;
  const storage = "kimepop.camera.1." + key;
  const recovery = "kimepop.layout-recovery.1." + key;
  let recoveryBase, volatileLayout = false;
  const state = { zoom: 1, boxes: {}, pins: [], selection: [], left: 0, top: 0 };
  let remembered = false;
  let restoreSearchFocus = false;
  let confirmed;
  try {
    confirmed = localStorage.getItem(storage);
    const saved = readCamera(confirmed);
    if (saved) {
      Object.assign(state, saved);
      remembered = true;
    }
  } catch { /* Save will report unavailable storage when the diagram opens. */ }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  if (sharedLayout) {
    if (state.layoutKey !== sharedLayout.key) {
      // Adding an owner is not a request to rearrange the others. A project
      // layout change owns the coordinates only, never a user's card sizes.
      let prior;
      try {
        prior = new Map(JSON.parse(state.layoutKey).map(([id, x, y]) => [id, {x, y}]));
      } catch { /* No previously opened project layout. */ }
      const current = JSON.parse(sharedLayout.key);
      const changed = prior && current.some(([id, x, y]) => {
        const old = prior.get(id);
        return old && (x !== old.x || y !== old.y);
      });
      if (changed || !prior && sharedLayout.custom) {
        const previous = state.boxes;
        state.boxes = structuredClone(sharedLayout.boxes);
        for (const [id, box] of Object.entries(state.boxes)) {
          const saved = previous[id];
          if (!saved) continue;
          if (byId.get(id)?.external) state.boxes[id] = saved;
          else state.boxes[id] = { ...saved, x: box.x, y: box.y };
        }
      }
    }
    state.layoutKey = sharedLayout.key;
    // The URL owns the inspected service. Browser Back also needs the camera
    // from before the user chose a search result or a distant card.
    const prior = history.state?.mapReturn;
    if (prior?.key === key && prior.layoutKey === state.layoutKey) {
      Object.assign(state, { zoom: prior.zoom, left: prior.left, top: prior.top, selection: prior.selection });
      remembered = true;
      restoreSearchFocus = prior.fromSearch === true;
      startFullScreen = prior.fullScreen === true;
      history.replaceState({ ...history.state, mapReturn: null }, "");
    }
  }
  const onOpen = layoutStamp(state);
  // An unresolved resize belongs to this tab, including after a reload.
  // Restore it only for the same project, diagram and set of cards. Keep the
  // previous baseline so a later write in another tab still requires review.
  try {
    const entry = JSON.parse(sessionStorage.getItem(recovery));
    if (entry) {
      const pending = readCamera(entry.layout);
      if (typeof entry.base === "string" && compatible(pending) &&
          entry.ids === JSON.stringify([...byId.keys()].sort()) &&
          layoutStamp(pending) !== layoutStamp(state)) {
        Object.assign(state, pending);
        recoveryBase = entry.base;
        remembered = true;
      } else sessionStorage.removeItem(recovery);
    }
  } catch { /* Session storage is optional when the main save succeeds. */ }
  // Removed cards must not continue to enlarge the canvas or minimap.
  for (const id of Object.keys(state.boxes)) if (!byId.has(id)) delete state.boxes[id];
  const selected = new Set(state.selection.filter((id) => byId.has(id)));
  const revealSelection = sharedLayout && initial && history.state?.revealMapNode === initial;
  if (revealSelection) {
    history.replaceState({ ...history.state, revealMapNode: null }, "");
    if (state.boxes[initial]) state.boxes[initial].collapsed = false;
  }
  const locateInitial = sharedLayout && initial && (revealSelection || !selected.has(initial));
  if (initial && byId.has(initial) && (locateInitial || (!selected.size && !remembered))) {
    selected.clear();
    selected.add(initial);
  }
  const pins = new Set(state.pins.filter(id => byId.has(id)));
  let previewing = false;
  let storageError;
  const snapshot = () => ({ ...state, pins: [...pins], selection: [...selected] });
  function clearPending() {
    if (!recoveryBase) return;
    recoveryBase = undefined;
    volatileLayout = false;
    try { sessionStorage.removeItem(recovery); } catch { /* The main layout is authoritative. */ }
  }
  function keepPending() {
    const latest = snapshot(), stamp = layoutStamp(latest);
    const base = recoveryBase ?? layoutStamp(readCamera(confirmed));
    // Panning and zooming alone do not put a card arrangement at risk.
    if (stamp === base || (!confirmed && !recoveryBase && stamp === onOpen)) return clearPending();
    recoveryBase = base;
    try {
      sessionStorage.setItem(recovery, JSON.stringify({
        base, layout: JSON.stringify(latest), ids: JSON.stringify([...byId.keys()].sort()),
      }));
      volatileLayout = false;
    } catch {
      volatileLayout = true;
    }
  }
  window.addEventListener("beforeunload", event => {
    if (volatileLayout && board.isConnected) event.preventDefault();
  }, { signal });
  function problem(kind, title, text, actions) {
    if (storageError?.dataset.kind === kind) return;
    const focused = storageError?.contains(document.activeElement);
    storageError?.remove();
    storageError = workflowState("error", title, text, actions);
    storageError.classList.add("map-storage-error");
    storageError.dataset.kind = kind;
    frame.before(storageError);
    if (focused) actions[0].focus();
  }
  function storageFailure(retry) {
    if (retry && storageError?.dataset.kind === "storage") notify("This browser still cannot save the layout.");
    problem("storage", "Layout not saved",
      "Allow site storage or free space in this browser. Retry before leaving to keep this layout.",
      [button("Retry layout save", "refresh", () => save(true))]);
  }
  function changedElsewhere(raw) {
    if (raw === confirmed && !recoveryBase) return false;
    const next = layoutStamp(readCamera(raw));
    return next !== (recoveryBase ?? layoutStamp(readCamera(confirmed))) && next !== layoutStamp(snapshot());
  }
  const save = (retry = false) => {
    if (previewing || signal?.aborted || !board.isConnected) return;
    try {
      const current = localStorage.getItem(storage);
      if (changedElsewhere(current)) {
        keepPending();
        problem("conflict", "Layout changed in another tab",
          "Your changes are still here. Compare the two layouts before leaving.",
          [button("Compare layouts", "layers", compareLayouts)]);
        return;
      }
      // A reload, a pan or another edit is not consent to retry an
      // interrupted write. Loading the current layout needs no retry.
      if (recoveryBase && !retry && layoutStamp(readCamera(current)) !== layoutStamp(snapshot())) {
        keepPending();
        storageFailure(false);
        return;
      }
      const raw = JSON.stringify(snapshot());
      if (raw !== current) localStorage.setItem(storage, raw);
      confirmed = raw;
    } catch {
      keepPending();
      storageFailure(retry);
      return;
    }
    clearPending();
    if (storageError) {
      if (retry || storageError.contains(document.activeElement)) view.focus({ preventScroll: true });
      storageError.remove();
      storageError = null;
      // Keep recovery feedback inside its diagram. A page-level notice
      // would cover the toolbar just as focus returns from full screen.
      clearTimeout(clearReceipt);
      receipt.textContent = "Layout saved in this browser.";
      clearReceipt = setTimeout(() => { receipt.textContent = ""; }, 3500);
    }
  };
  const tools = el("div", { class: "map-tools" });
  const bar = el("div", { class: "map-bar" });
  const frame = el("div", { class: "map-frame" });
  const view = el("div", { class: "map-viewport", role: "region", tabindex: 0, "aria-label": "Diagram viewport" });
  const overview = el("canvas", {
    width: 174,
    height: 106,
    class: "map-mini",
    tabindex: 0,
    "aria-label": "Minimap · drag or use arrow keys to pan",
    title: "Drag the viewport or click to centre the diagram",
  });
  board.before(tools, frame);
  const receipt = el("span", { class: "map-receipt", role: "status" });
  let clearReceipt;
  frame.append(view, overview, receipt);
  // Keep service coordinates in project pixels. A fractional CSS zoom can
  // round offsetTop and offsetLeft in WebKit and change untouched positions
  // when the user saves a layout. Only scale what is drawn in the viewport.
  const plane = sharedLayout ? el("div", { class: "arch-plane" }, board) : board;
  view.append(plane);
  // Native scrolling starts at zero. Keep the diagram's logical coordinates
  // independent from the room added around it as a user drags past an edge.
  let originX = 0, originY = 0;
  const scrollX = () => view.scrollLeft - originX;
  const scrollY = () => view.scrollTop - originY;
  function panTo(left, top, extend = false) {
    if (extend) {
      let x = Math.min(0, left), y = Math.min(0, top);
      for (const { id } of nodes) {
        const b = state.boxes[id];
        if (!b) continue;
        x = Math.min(x, (b.x - 16) * state.zoom);
        y = Math.min(y, (b.y - 16) * state.zoom);
      }
      originX = Math.ceil(-x);
      originY = Math.ceil(-y);
      const width = view.clientWidth, height = view.clientHeight;
      // Transformed planes offset in screen pixels. CSS zoom scales the
      // offset itself. Neither changes the positions saved in the project.
      const scale = sharedLayout ? 1 : state.zoom;
      board.style.left = originX ? originX / scale + "px" : "";
      board.style.top = originY ? originY / scale + "px" : "";
      view.style.setProperty("--map-right", Math.ceil(width + left + originX) + "px");
      view.style.setProperty("--map-bottom", Math.ceil(height + top + originY) + "px");
    }
    view.scrollTo(left + originX, top + originY);
  }
  function sizePlane() {
    if (!sharedLayout) return;
    const z = state.zoom;
    board.style.setProperty("--map-width", view.clientWidth + "px");
    const w = board.offsetWidth, h = board.offsetHeight;
    plane.style.width = Math.ceil(w * z + originX) + "px";
    plane.style.height = Math.ceil(h * z + originY) + "px";
  }
  const zoomText = el("output", { class: "map-scale" });
  let bounds, raf;
  // Restore card positions, the previous camera and the initial fit before
  // drawing any service routes. Intermediate views cannot be interacted with.
  let arranging = !!sharedLayout;
  const trail = [];
  const coords = (n) => {
    const r = n.card.getBoundingClientRect(),
      b = board.getBoundingClientRect(),
      z = state.zoom;
    return { x: (r.left - b.left) / z, y: (r.top - b.top) / z, w: r.width / z, h: r.height / z };
  };
  const visible = () => nodes.filter((n) => !n.card.hidden && n.card.offsetWidth);
  const mark = () => {
    for (const n of nodes) {
      n.card.classList.toggle("map-selected", selected.has(n.id));
      const pinned = pins.has(n.id);
      if (n.card.classList.contains("map-pin") === pinned) continue;
      n.card.classList.toggle("map-pin", pinned);
      const resize = n.card.querySelector(".map-resize");
      if (resize) resize.disabled = pinned;
      const grip = n.card.querySelector(".map-grab, .schema-grip");
      if (!grip) continue;
      if (pinned) {
        const marker = icon("pin");
        marker.classList.add("map-pin-icon");
        grip.append(marker);
        grip.title = "Pinned · unpin in Layout tools to move";
      } else {
        grip.querySelector(".map-pin-icon")?.remove();
        grip.title = grip.getAttribute("aria-label") || "Drag to move";
      }
      onPinChange?.(n.card, pinned ? grip.title : "");
    }
    updateSelection();
  };
  // Keep the complete outline inside the drawing area. Drawing and
  // dragging share this transform, including letterboxing on long diagrams.
  function miniBounds() {
    const w = view.scrollWidth, h = view.scrollHeight;
    const scale = Math.min((overview.width - 6) / w, (overview.height - 6) / h);
    return { scale, x: (overview.width - w * scale) / 2, y: (overview.height - h * scale) / 2 };
  }
  function mini() {
    raf = 0;
    if (overview.hidden) return;
    const { scale, x, y } = miniBounds();
    if (!Number.isFinite(scale)) return;
    const c = overview.getContext("2d");
    c.clearRect(0, 0, overview.width, overview.height);
    c.save();
    c.translate(x, y);
    c.scale(scale, scale);
    for (const { id, x, y, width, height } of bounds || []) {
      c.fillStyle = selected.has(id) ? "#7546df" : "#8994b6";
      c.fillRect(x + originX, y + originY, width, height);
    }
    c.strokeStyle = "#9873f3";
    c.lineWidth = 3 / scale;
    c.strokeRect(view.scrollLeft, view.scrollTop, view.clientWidth, view.clientHeight);
    c.restore();
  }
  function refresh() {
    if (!board.isConnected || arranging || signal?.aborted) return;
    updateSelection();
    sizePlane();
    const b = board.getBoundingClientRect();
    bounds = visible().map((n) => {
      const r = n.card.getBoundingClientRect();
      return { id: n.id, x: r.left - b.left, y: r.top - b.top, width: r.width, height: r.height };
    });
    if (sharedLayout) {
      // A summary without links still needs a keyboard stop when it scrolls.
      // Read all heights first. Keep short summaries out of the tab order.
      const summaries = bounds.map(({ id }) => byId.get(id).summary).filter(Boolean);
      const scrollers = new Set(summaries.filter(el => el.clientHeight && el.scrollHeight > el.clientHeight));
      for (const el of summaries) {
        if (scrollers.has(el)) {
          if (el.tabIndex !== 0) el.tabIndex = 0;
        } else if (el.hasAttribute("tabindex")) el.removeAttribute("tabindex");
      }
    }
    if (schema && state.zoom < 0.55) {
      for (const { id, width, height } of bounds) {
        const classes = byId.get(id).card.classList;
        classes.toggle("map-title-only", width < 185 && height < 62);
        classes.toggle("map-stacked", width < 185 && height >= 62);
      }
    }
    draw?.(b, bounds);
    mini();
  }
  // Applying a new viewport size can itself resize the service plane. Batch
  // those writes outside the observer's current notification cycle.
  let resizeFrame, lastViewWidth;
  const observer = new ResizeObserver(() => {
    if (previewing) return;
    if (!sharedLayout) return refresh();
    resizeFrame ??= requestAnimationFrame(() => {
      resizeFrame = undefined;
      if (!view.isConnected || previewing) return;
      const width = view.clientWidth;
      const narrower = lastViewWidth && width < lastViewWidth;
      lastViewWidth = width;
      refresh();
      if (narrower && !drag) keepServiceInReach();
    });
  });
  observer.observe(board);
  observer.observe(view);
  for (const n of nodes) observer.observe(n.card);
  signal?.addEventListener(
    "abort",
    () => {
      observer.disconnect();
      cancelAnimationFrame(raf);
      cancelAnimationFrame(resizeFrame);
      clearTimeout(clearReceipt);
    },
    { once: true },
  );
  view.onscroll = () => {
    if (signal?.aborted || !view.isConnected) return;
    state.left = scrollX();
    state.top = scrollY();
    if (!raf)
      raf = requestAnimationFrame(() => {
        mini();
        save();
      });
  };
  function zoom(value, x = view.clientWidth / 2, y = view.clientHeight / 2, atPointer = false) {
    const z = Math.min(3, Math.max(0.08, value)),
      factor = z / state.zoom;
    const left = (scrollX() + x) * factor - x,
      top = (scrollY() + y) * factor - y;
    state.zoom = z;
    if (sharedLayout) board.style.transform = "scale(" + z + ")";
    else board.style.zoom = z;
    board.classList.toggle("map-distant", z < 0.55);
    board.style.setProperty("--map-inverse", String(1 / z));
    zoomText.textContent = Math.round(z * 100) + "%";
    sizePlane();
    panTo(left, top, !!(atPointer || originX || originY));
    state.left = scrollX();
    state.top = scrollY();
    refresh();
    save();
  }
  function camera() {
    return {
      zoom: state.zoom, left: scrollX(), top: scrollY(),
      selection: [...selected], hidden: nodes.filter(n=>n.card.hidden).map(n=>n.id),
    };
  }
  // One camera owns the return trail. The active inspector can replace its
  // controls when a different relationship is selected without losing it.
  let backButton, afterBack;
  function bindBack(control, fallback) {
    backButton = control;
    afterBack = fallback;
    control.disabled = !trail.length;
  }
  function sameView(a, b) {
    // Measuring an already scaled plane can introduce subpixel rounding.
    // A second Fit both must not consume a Back for the same visible view.
    return b && Math.abs(a.zoom - b.zoom) < 1e-6 &&
      a.left === b.left && a.top === b.top &&
      JSON.stringify(a.selection) === JSON.stringify(b.selection) &&
      JSON.stringify(a.hidden) === JSON.stringify(b.hidden);
  }
  function rememberView(point = camera()) {
    if (!sameView(point, trail.at(-1))) trail.push(point);
    if (trail.length > 20) trail.shift();
    if (backButton) backButton.disabled = false;
  }
  function rememberReturn(fromSearch = false) {
    if (!sharedLayout) return;
    const mapReturn = {
      key, layoutKey: state.layoutKey, zoom: state.zoom, fromSearch,
      fullScreen: stage.classList.contains("map-full"),
      left: scrollX(), top: scrollY(), selection: [...selected],
    };
    history.replaceState({ ...history.state, mapReturn }, "");
  }
  function restore(point) {
    if (point.hidden) {
      const hidden = new Set(point.hidden);
      for (const n of nodes) n.card.hidden = hidden.has(n.id);
    }
    selected.clear();
    point.selection.forEach((id) => selected.add(id));
    mark();
    zoom(point.zoom);
    panTo(point.left, point.top, true);
    rememberPosition();
  }
  function rememberPosition() {
    state.left = scrollX();
    state.top = scrollY();
    save();
    refresh();
  }
  // Scroll the diagram inside the editor. Native scrollIntoView on a field
  // also pans its ancestors, which can move the trace toolbar out of reach.
  function showFrame() {
    const jumps = frame.parentElement.querySelector(".trace-jumps:not(:empty)");
    const main = frame.closest(".map-full, dialog > .body, dialog, #editor");
    if (!main) return;
    const bounds = main.getBoundingClientRect();
    const rect = frame.getBoundingClientRect();
    const top = rect.top - (jumps?.offsetHeight || 0) - bounds.top;
    const bottom = rect.bottom - bounds.bottom;
    if (top < 0 || bottom > 0) main.scrollTop += Math.min(top - 8, bottom > 0 ? bottom + 8 : 0);
  }
  function fit(items = visible(), center = false) {
    items = items.filter((n) => !n.card.hidden && n.card.offsetWidth);
    if (!items.length) return;
    function measure() {
      const boxes = items.map(coords);
      return {
        l: Math.min(...boxes.map((b) => b.x)),
        r: Math.max(...boxes.map((b) => b.x + b.w)),
        t: Math.min(...boxes.map((b) => b.y)),
        b: Math.max(...boxes.map((b) => b.y + b.h)),
      };
    }
    let {l, r, t, b} = measure();
    if (!center) {
      // A fitted board can be shorter than the viewport it just filled.
      // Re-measuring that height would subtract the same margin on every click.
      const height = schema || sharedLayout
        ? parseFloat(getComputedStyle(view).maxHeight) || view.clientHeight : view.clientHeight;
      const scale = () => Math.min(1, (view.clientWidth - 32) / (r - l), (height - 32) / (b - t));
      if (sharedLayout) {
        // At overview scale a service is a single draggable heading. Measure
        // that geometry before zooming so the first Fit also fits the last row.
        board.classList.remove("map-distant");
        ({l, r, t, b} = measure());
        if (scale() < 0.55) {
          board.classList.add("map-distant");
          ({l, r, t, b} = measure());
          zoom(Math.min(0.54, scale()));
        } else zoom(scale());
      } else zoom(scale());
      // Responsive lanes can change width or wrap differently at the new zoom.
      ({l, r, t, b} = measure());
      // Subpixel borders round up on dense diagrams. Compensate once for
      // their measured height rather than making a second Fit change scale.
      if (schema && board.style.width && state.zoom < 0.55 && state.zoom > 0.08 &&
          Math.abs(state.zoom - scale()) * Math.max(r - l, b - t) > 2) {
        zoom(scale());
        ({l, r, t, b} = measure());
      }
    }
    // Choose the same pixel for the origin and the saved scroll position.
    // Otherwise rounding a negative fraction can shift scrollTop on Back.
    panTo(
      Math.round(((l + r) * state.zoom - view.clientWidth) / 2),
      Math.round(((t + b) * state.zoom - view.clientHeight) / 2),
      !!(originX || originY || (sharedLayout || board.style.width) && state.zoom < 0.55),
    );
    rememberPosition();
    showFrame();
  }
  function select(id, add = false) {
    if (!byId.has(id)) return;
    if (!add) selected.clear();
    if (selected.has(id) && add) selected.delete(id);
    else selected.add(id);
    mark();
    mini();
    save();
  }
  const chosen = () => nodes.filter((n) => selected.has(n.id) && !n.card.hidden);
  const search = input("", {
    type: "search",
    placeholder: searchHint,
    "aria-label": searchLabel,
    maxlength: 256,
  });
  const matches = el("div", { class: "map-results", hidden: "" });
  const find = el("div", { class: "map-find" }, search, matches);
  // WebKit can blur the search before firing the result's click. Keep the
  // input focused until the choice is committed. Tab and arrows still move it.
  matches.onmousedown = (event) => {
    if (event.button === 0 && event.target.closest("button")) event.preventDefault();
  };
  const priorSearch = history.state?.mapSearch;
  if (priorSearch?.key === key && typeof priorSearch.query === "string")
    search.value = priorSearch.query.slice(0, 256);
  function rememberQuery() {
    history.replaceState({ ...history.state, mapSearch: { key, query: search.value } }, "");
  }
  function hit(item) {
    rememberQuery();
    rememberReturn(true);
    matches.hidden = true;
    // A service search commits its URL before changing the camera. Schema
    // searches use local selection history instead.
    if (!sharedLayout) {
      rememberView();
      select(item.id);
    }
    if (choose(item) === true && sharedLayout) search.value = "";
  }
  function showMatches() {
    const q = search.value.trim().toLowerCase();
    matches.hidden = !q;
    if (!q) return rememberQuery();
    const found = results(q);
    matches.replaceChildren();
    let offset = 0;
    const more = () => {
      for (const item of found.slice(offset, offset + 40))
        matches.append(button(item.label, null, () => hit(item), "plain"));
      offset += 40;
      if (found.length > offset) {
        const next = button("More results · " + (found.length - offset), null, () => {
          next.remove();
          more();
        });
        matches.append(next);
      }
    };
    more();
    if (!found.length)
      matches.append(
        workflowState("empty", "No matches", "Try a shorter name or clear your search.", [
          button("Clear search", "x", () => {
            search.value = "";
            rememberQuery();
            matches.hidden = true;
            search.focus();
          }),
        ]),
      );
  }
  search.oninput = showMatches;
  find.onkeydown = (e) => {
    if (e.isComposing || e.defaultPrevented) return;
    if (e.key === "Escape") {
      if (matches.hidden && !search.value) return;
      // Keep the query when closing its results, even inside the saved graph
      // dialog. An empty search gives Escape back to the surrounding view.
      e.preventDefault();
      e.stopPropagation();
      if (matches.hidden) {
        search.value = "";
        rememberQuery();
      }
      matches.hidden = true;
      search.focus();
      return;
    }
    if (matches.hidden && (e.key === "ArrowDown" || e.key === "Enter") && search.value.trim())
      showMatches();
    if (matches.hidden) return;
    if (e.key === "Enter" && e.target === search) {
      e.preventDefault();
      matches.querySelector("button")?.click();
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      (e.target === search
        ? matches.firstElementChild
        : e.key === "ArrowDown"
          ? e.target.nextElementSibling
          : e.target.previousElementSibling || search
      )?.focus();
    }
  };
  find.onfocusout = (e) => {
    if (!find.contains(e.relatedTarget)) matches.hidden = true;
  };
  const extra = el("div", { class: "map-layout", hidden: "" });
  const toggle = button("Layout tools", "sliders", () => {
    extra.hidden = !extra.hidden;
    toggle.setAttribute("aria-expanded", String(!extra.hidden));
  });
  function dismissTools(event) {
    if (extra.hidden || event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
    event.preventDefault();
    event.stopPropagation();
    extra.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    toggle.focus({ preventScroll: true });
  }
  extra.addEventListener("keydown", dismissTools);
  toggle.addEventListener("keydown", dismissTools);
  toggle.title = "Layout tools";
  toggle.setAttribute("aria-expanded", "false");
  const stage = frame.parentElement;
  // A saved-source diagram can own a dialog. Its shortcuts must stay
  // separate from the map behind it and any editor opened on top of it.
  const otherTarget = target => target.closest?.("dialog") !== stage.closest("dialog") ||
    target.closest?.("input,textarea,select,[contenteditable],.options");
  let returnFromFull = toggle;
  const enterFull = button("Enter full screen", "fullscreen", toggleFullScreen, "", true);
  const exitFull = button("Exit full screen", "restore", toggleFullScreen, "", true);
  exitFull.title = "Exit full screen (Esc)";
  const full = button("Full screen", "fullscreen", toggleFullScreen);
  function toggleFullScreen(event) {
    const active = stage.classList.toggle("map-full");
    full.setAttribute("aria-pressed", String(active));
    if (active) {
      // Free the space immediately, including when the command is the
      // last visible item in the narrow controls. Back restores its own focus.
      extra.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      returnFromFull = event?.currentTarget === enterFull ? enterFull : toggle;
      enterFull.replaceWith(exitFull);
      stage.scrollTop = 0;
      if (event) exitFull.focus({ preventScroll: true });
    } else {
      exitFull.replaceWith(enterFull);
      (extra.hidden ? returnFromFull : full).focus();
    }
  }
  full.setAttribute("aria-pressed", "false");
  stage.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.isComposing || !stage.classList.contains("map-full")) return;
    if (e.key === "Escape" && (e.target === search || !e.target.closest("input,textarea,.options"))) {
      e.preventDefault();
      full.click();
    } else if (e.key === "Tab") {
      // Keep the shell behind a full-screen map out of the tab sequence.
      const controls = [...stage.querySelectorAll("button, input, select, textarea, [tabindex], a[href], summary")];
      const visible = el => el.tabIndex >= 0 && !el.disabled && el.getClientRects().length && !el.closest("[inert]");
      const end = e.shiftKey ? controls.find(visible) : controls.findLast(visible);
      if (e.target === end) {
        e.preventDefault();
        (e.shiftKey ? controls.findLast(visible) : controls.find(visible))?.focus();
      }
    }
  });
  const fitAll = button("Fit all", sharedLayout ? "fit" : null, () => fit());
  fitAll.title = "Fit all";
  bar.append(
    find,
    button("Zoom out", "minus", () => zoom(state.zoom / 1.2), "", true),
    zoomText,
    button("Zoom in", "plus", () => zoom(state.zoom * 1.2), "", true),
    fitAll,
    toggle,
    enterFull,
  );
  let hand = false, space = false;
  {
    const pan = button("Pan canvas", "hand", () => handMode(!hand), "", true);
    function handMode(active) {
      hand = active;
      pan.setAttribute("aria-pressed", String(active));
      pan.title = active ? "Exit pan mode (Esc)" : "Pan canvas · Hold Space and drag";
      view.classList.toggle("map-hand", hand || space);
    }
    function releaseSpace() {
      space = false;
      view.classList.toggle("map-hand", hand);
    }
    handMode(false);
    bar.insertBefore(pan, toggle);
    window.addEventListener("keydown", e => {
      if (e.defaultPrevented || e.altKey || e.shiftKey || e.metaKey || e.ctrlKey ||
          otherTarget(e.target) ||
          board.matches(".schema-editing,.schema-linking") || !view.isConnected) return;
      if (hand && e.key === "Escape" && !drag) {
        e.preventDefault();
        handMode(false);
      } else if (e.key === "Escape" && !drag && selected.size > 1 &&
          (view.contains(e.target) || (e.target === document.body && view.matches(":hover")))) {
        e.preventDefault();
        e.stopPropagation();
        clearSelection();
      } else if (e.code === "Space" && (view.matches(":hover") || view.contains(e.target))) {
        space = true;
        view.classList.add("map-hand");
        if (!e.target.closest?.("button,a,[role=button]")) e.preventDefault();
      }
    }, { capture: true, signal });
    window.addEventListener("keyup", e => {
      if (e.code === "Space") releaseSpace();
    }, { signal });
    window.addEventListener("blur", releaseSpace, { signal });
  }
  tools.append(bar, extra);
  const earlier=[],later=[];
  // When a diagram already has Undo/Redo, those controls can consume the
  // layout history first. Keep the explicit commands in Layout tools.
  const standalone = !onLayoutHistory;
  const undo = button("Undo layout", "undo", () => travel(earlier,later), standalone ? "icon" : "", standalone);
  const redo = button("Redo layout", "redo", () => travel(later,earlier), standalone ? "icon" : "", standalone);
  if (standalone) bar.append(undo, redo);
  if (!schema) frame.parentElement.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.isComposing || !(event.ctrlKey || event.metaKey) ||
        event.altKey || otherTarget(event.target)) return;
    const key = event.key.toLowerCase();
    if (key !== "z" && key !== "y") return;
    const control = event.shiftKey || key === "y" ? redo : undo;
    if (!control.disabled || previewing) {
      event.preventDefault();
      if (!previewing) control.click();
    }
  }, {signal});
  undo.disabled = redo.disabled = true;
  function travel(from,to){
    if(!from.length)return;
    const entry = from.pop();
    to.push({boxes:state.boxes, point:entry.point && camera()});
    state.boxes=entry.boxes;
    // Filters can change between the edit and Undo. Newly visible services
    // need their own slots in either version of a partial layout.
    if (sharedLayout) placeNewCards();
    undo.disabled=!earlier.length;
    redo.disabled=!later.length;
    paint();
    // A move can pan the viewport far away from the original card. Restore
    // its camera as well, without changing the current relationship filter.
    if (entry.point) {
      const {zoom, left, top, selection} = entry.point;
      restore({zoom, left, top, selection});
    }
  }
  function checkpoint(previous = structuredClone(state.boxes), point){
    earlier.push({boxes:previous, point});
    if(earlier.length>20)earlier.shift();
    later.length=0;
    undo.disabled=false;
    redo.disabled=true;
  }
  function paint({ measuring = false, left = scrollX(), top = scrollY(), persist = true } = {}) {
    let placed = false, w = 0,
      h = 0;
    const neighbours = sharedLayout ? Object.values(state.boxes) : null;
    for (const n of nodes) {
      const box = state.boxes[n.id];
      n.card.classList.toggle("map-collapsed", !!box?.collapsed);
      n.card.classList.toggle("map-placed", !!box);
      n.card.classList.toggle("map-sized", !!box?.height);
      if (!box) {
        if (n.card.dataset.placed) {
          n.card.style.cssText = n.original || "";
          delete n.card.dataset.placed;
        }
        continue;
      }
      n.card.dataset.placed = "1";
      placed = true;
      Object.assign(n.card.style, { left: box.x + "px", top: box.y + "px" });
      sizeCard(n.card, box);
      if (neighbours && !box.height) {
        // Larger text can grow a previously clear summary through the card
        // below it. Keep the original coordinates and scroll only the text.
        // Explicit sizes, expanded modules and intentional overlaps win.
        let room = Infinity;
        for (const other of neighbours) {
          if (other.x < box.x + box.w && other.x + other.w > box.x && other.y >= box.y + box.h + 8)
            room = Math.min(room, other.y - box.y - 8);
        }
        n.card.style.setProperty("--summary-room", Number.isFinite(room) ? room + "px" : "");
      }
      w = Math.max(w, box.x + box.w + 36);
    }
    // Batch geometry reads after all the card positions have been written.
    for (const n of nodes) {
      const box = state.boxes[n.id];
      if (box) h = Math.max(h, box.y + n.card.offsetHeight + 36);
    }
    board.style.minWidth = w ? w + "px" : "";
    board.style.minHeight = h ? h + "px" : "";
    board.classList.toggle("map-free", placed);
    if (columns) columns.hidden = placed;
    if (measuring) return;
    onLayoutHistory?.();
    if (placed || originX || originY) panTo(left, top, true);
    mark();
    refresh();
    if (persist) save();
  }
  // A captured height (h) describes natural content during layout. Only
  // an explicit resize sets height, so old layouts still grow with content.
  function sizeCard(card, box) {
    card.style.width = box.w + "px";
    card.style.height = box.height ? box.height + "px" : "";
    card.classList.toggle("map-sized", !!box.height);
  }
  const clampSize = (value, min) => Math.min(maxSize, Math.max(min, Math.round(value)));
  function resizeBox(box, start, dx, dy) {
    if (dx) {
      box.autoWidth ??= box.w;
      box.w = clampSize(start.w + dx, minWidth);
    }
    if (dy) box.height = clampSize(start.h + dy, minHeight);
  }
  function editSize(n, edit) {
    if (pins.has(n.id) || previewing || !view.isConnected) return;
    const previous = structuredClone(state.boxes);
    const point = camera();
    placeCards();
    const box = state.boxes[n.id];
    const { x, y, w, height } = box;
    edit(box);
    const moved = x !== box.x || y !== box.y;
    if (!moved && w === box.w && height === box.height) {
      state.boxes = previous;
      return;
    }
    checkpoint(previous, point);
    paint();
    if (moved) keepInView(n.card.querySelector(".arch-select,.schema-handle,.map-grab") || n.card);
    return true;
  }
  const cardName = n => n.card.getAttribute("aria-label") || n.label || n.id;
  function compatible(saved) {
    return saved && saved.layoutKey === state.layoutKey &&
      [...Object.keys(saved.boxes), ...saved.pins].every(id => byId.has(id));
  }
  function loadLayout(raw, saved, persist) {
    confirmed = raw;
    state.boxes = saved.boxes;
    pins.clear();
    for (const id of saved.pins) pins.add(id);
    // Undo snapshots are complete layouts. Do not let an old undo silently
    // restore a different tab's discarded positions or move its pins.
    earlier.length = later.length = 0;
    undo.disabled = redo.disabled = true;
    paint({persist});
  }
  window.addEventListener("storage", event => {
    if (event.key !== storage || !initialized || !board.isConnected || storageError || drag ||
        previewing || earlier.length || later.length || document.querySelector("dialog[open]") ||
        board.matches(".schema-editing,.schema-linking,.schema-arranging")) return;
    // Follow other tabs only on an idle diagram. Never move a user's
    // in-progress gesture or change the target of an open size form.
    let raw;
    try { raw = localStorage.getItem(storage); } catch { return; }
    if (!changedElsewhere(raw) || layoutStamp(snapshot()) !== layoutStamp(readCamera(confirmed))) return;
    const saved = readCamera(raw);
    if (compatible(saved)) loadLayout(raw, saved, false);
  }, { signal });
  function compareLayouts(event) {
    event.currentTarget.focus({ preventScroll: true });
    const body = el("div", { class: "body" });
    const notice = el("p", { role: "alert", tabindex: -1 });
    const dialog = modal("Compare layouts", body);
    dialog.classList.add("map-plan-dialog", "map-compare");
    const footer = el("footer", {});
    dialog.append(footer);
    const close = () => dialog.close();
    signal?.addEventListener("abort", close, {once:true});
    dialog.addEventListener("close", () => signal?.removeEventListener("abort", close), {once:true});
    let reviewed;
    function display(saved, message = "") {
      notice.textContent = message;
      if (!compatible(saved)) {
        body.replaceChildren(el("p", {}, "The saved cards changed or the layout was cleared. Reopen the diagram to use the current project."));
        footer.replaceChildren(button("Close comparison", null, close));
        return;
      }
      reviewed = layoutStamp(saved);
      const rows = el("ol", {class:"map-positions"});
      const otherPins = new Set(saved.pins);
      function describe(box, pinned) {
        const dimensions = box ? "X " + Math.round(box.x) + ", Y " + Math.round(box.y) +
          " · " + Math.round(box.w) + " × " + (box.height || "auto") : "Automatic";
        return dimensions + (box?.collapsed ? " · collapsed" : "") + (pinned ? " · pinned" : "");
      }
      for (const n of nodes) {
        const a = state.boxes[n.id], b = saved.boxes[n.id];
        if (JSON.stringify(a) === JSON.stringify(b) && pins.has(n.id) === otherPins.has(n.id)) continue;
        rows.append(el("li", {}, el("strong", {}, cardName(n)),
          el("div", {}, "This tab · " + describe(a, pins.has(n.id))),
          el("div", {}, "Saved · " + describe(b, otherPins.has(n.id)))));
      }
      const count = rows.childElementCount;
      const title = count === 1 ? "1 card differs." : count + " cards differ.";
      body.replaceChildren(notice, el("p", {}, title + " Positions and sizes are in pixels."), rows,
        el("p", {class:"arch-note"}, "Choose which layout to keep in this browser. Loading the saved one clears this tab’s layout history."));
      footer.replaceChildren(button("Use saved layout", null, () => chooseSaved(true), "primary"),
        button("Replace saved layout", null, () => chooseSaved(false)));
      if (message) notice.focus();
    }
    function chooseSaved(load) {
      if (signal?.aborted || !board.isConnected) return close();
      let raw;
      try { raw = localStorage.getItem(storage); } catch {
        notice.textContent = "Browser storage is unavailable. Check access and try again.";
        notice.focus();
        return;
      }
      const saved = readCamera(raw);
      if (load === undefined || layoutStamp(saved) !== reviewed)
        return display(saved, load === undefined ? "" : "The saved layout changed again. Review the latest values.");
      close();
      if (load) loadLayout(raw, saved, true);
      else {
        confirmed = raw;
        recoveryBase = reviewed;
        save(true);
      }
      view.focus({preventScroll:true});
    }
    chooseSaved();
  }
  function sizeReview(batch) {
    const skipped = chosen().filter(n => pins.has(n.id));
    const hidden = nodes.filter(n => selected.has(n.id) && n.card.hidden);
    const summary = [batch.length + (batch.length === 1 ? " card" : " cards")];
    if (skipped.length) summary.push(skipped.length + " pinned");
    if (hidden.length) summary.push(hidden.length + " hidden");
    const rows = (items, reason) => items.map(n =>
      el("div", { class: "condition-preview" }, cardName(n) + reason));
    return el("details", { class: "field-conditions map-size-review" },
      el("summary", {}, el("span", {}, summary.join(" · ")), icon("down")),
      el("div", { class: "condition-body" },
        ...rows(batch, ""), ...rows(skipped, " · Pinned, unchanged"), ...rows(hidden, " · Hidden, unchanged")));
  }
  function sizeDialog(n, handle, name, { position = false, batch } = {}) {
    if (previewing || pins.has(n.id) || board.matches(".schema-editing,.schema-linking")) return;
    handle.focus({ preventScroll: true });
    const box = state.boxes[n.id], current = coords(n);
    const number = (value, min, max = maxSize) => input(value, {
      type: "number", min, max, step: 1, inputmode: min < 0 ? "text" : "numeric",
    });
    const fields = new Map();
    const field = (name, control) => {
      fields.set(control, name);
      return el("div", { class: "map-dimension" }, label(name + " (px)", control));
    };
    const pair = (a, b) => el("div", {class: "map-dimensions"}, a, b);
    const x = position && number(Math.round(current.x), -1000000, 1000000);
    const y = position && number(Math.round(current.y), -1000000, 1000000);
    const width = number(batch ? "" : Math.round(box?.w ?? current.w), minWidth);
    const height = number(batch ? "" : box?.height ?? "", minHeight);
    if (batch) width.placeholder = height.placeholder = "Keep";
    else height.placeholder = "Fit content";
    const error = el("p", { role: "alert", id: "map-dimension-" + crypto.randomUUID() });
    const form = el("form", { novalidate: "" }, el("div", {class: "body"},
      batch ? sizeReview(batch) : null,
      position ? pair(field("X", x), field("Y", y)) : null,
      pair(field("Width", width), field("Height", height)),
      el("small", {}, (batch ? "Leave a dimension blank to keep each card’s size." : "Blank height fits the content.") +
        " Sizes stay in this browser."), error));
    const dialog = modal(position ? "Position and size · " + name : "Resize " + name, form);
    dialog.classList.add("domain-form", "map-size-dialog");
    const action = batch ? "Resize " + batch.length + (batch.length === 1 ? " card" : " cards")
      : position ? "Apply changes" : "Apply size";
    const apply = button(action, null, undefined, "primary");
    apply.type = "submit";
    apply.disabled = !!batch;
    const reset = batch ? null : button("Reset size", "refresh", () => {
      width.value = Math.round(box?.autoWidth ?? current.w);
      height.value = "";
      clear();
      width.focus();
    });
    form.append(el("footer", {}, reset, button("Cancel", null, () => dialog.close()), apply));
    const clear = () => {
      error.textContent = "";
      for (const field of fields.keys()) {
        field.removeAttribute("aria-invalid");
        field.removeAttribute("aria-describedby");
      }
    };
    if (batch) form.addEventListener("focusin", ({ target }) => {
      // Returning from a discard confirmation restores focus without
      // scrolling. A newly expanded list may now cover the active input.
      if (fields.has(target)) target.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    form.addEventListener("input", event => {
      if (batch) apply.disabled = !width.value && !height.value && !width.validity.badInput && !height.validity.badInput;
      if (event.target.hasAttribute("aria-invalid")) clear();
    });
    let resized = false;
    guardEditor(dialog, () => batch ? "selected card sizes" : name + (position ? " card layout" : " card size"));
    form.onsubmit = event => {
      event.preventDefault();
      clear();
      for (const [field, caption] of fields) {
        const optional = batch || field === height;
        if (optional && !field.value && !field.validity.badInput) continue;
        if (!field.value || !field.validity.valid || !Number.isInteger(field.valueAsNumber)) {
          // Keep the message next to its own input when the pair stacks.
          field.closest("label").after(error);
          field.setAttribute("aria-invalid", "true");
          field.setAttribute("aria-describedby", error.id);
          error.textContent = caption + (field.validity.stepMismatch
            ? " must use whole pixels."
            : " must be " + field.min + " to " + field.max + " px.");
          field.focus();
          field.closest(".map-dimension").scrollIntoView({ block: "nearest" });
          error.scrollIntoView({ block: "nearest" });
          field.scrollIntoView({ block: "nearest" });
          return;
        }
      }
      const applySize = next => {
        if (position) {
          if (Math.round(next.x) !== x.valueAsNumber) next.x = x.valueAsNumber;
          if (Math.round(next.y) !== y.valueAsNumber) next.y = y.valueAsNumber;
        }
        if (width.value && Math.round(next.w) !== width.valueAsNumber) {
          next.autoWidth ??= next.w;
          next.w = width.valueAsNumber;
        }
        if (height.value) next.height = height.valueAsNumber;
        else if (!batch) delete next.height;
      };
      if (batch) {
        const currentTargets = movable();
        if (batch.length !== currentTargets.length || batch.some((item, index) => item !== currentTargets[index])) {
          error.textContent = "The selection changed. Close this window and check the selected cards.";
          return;
        }
        change(applySize, camera());
      } else resized = editSize(n, applySize);
      dialog.close();
    };
    const close = () => dialog.close();
    signal?.addEventListener("abort", close, { once: true });
    dialog.addEventListener("close", () => {
      signal?.removeEventListener("abort", close);
      if (signal?.aborted || document.activeElement !== handle) return;
      // The dialog restores focus without scrolling. The new corner may now
      // be beyond the viewport, even with no minimap covering it.
      if (!handle.matches(".map-resize")) {
        handle.scrollIntoView({ block: "nearest", inline: "nearest" });
        return;
      }
      if (resized) {
        // Keep the title and corner together after an explicit resize. Never
        // switch to the overview where the resize handle itself is hidden.
        const { w, h } = coords(n);
        const scale = Math.min((view.clientWidth - 16) / w, (view.clientHeight - 16) / h);
        if (scale >= 0.55 && scale < state.zoom) {
          zoom(scale);
          fit([n], true);
        }
      }
      keepInView(handle);
    }, { once: true });
    const first = x || width;
    first.focus();
    first.select();
  }
  function keepInView(control) {
    const r = control.getBoundingClientRect(), v = view.getBoundingClientRect();
    let dx = Math.min(0, r.left - v.left - 8) || Math.max(0, r.right - v.right + 8);
    let dy = Math.min(0, r.top - v.top - 8) || Math.max(0, r.bottom - v.bottom + 8);
    if (!overview.hidden) {
      const m = overview.getBoundingClientRect();
      if (r.right - dx > m.left - 8 && r.bottom - dy > m.top - 8) {
        // Leave the control above the minimap, or beside it in a short view.
        if (v.top + r.height + 16 <= m.top) dy = r.bottom - m.top + 8;
        else if (v.left + r.width + 16 <= m.left) dx = r.right - m.left + 8;
      }
    }
    if (dx || dy) {
      panTo(scrollX() + dx, scrollY() + dy, true);
      rememberPosition();
    }
  }
  view.addEventListener("focusin", ({ target }) => {
    if (overview.hidden || drag || !target.closest("article")) return;
    if (!target.matches(".map-resize, :focus-visible")) return;
    keepInView(target);
  }, { signal });
  // A centered desktop overview can have more empty margin than the entire
  // width of a phone. Pan only the camera, preserving the user's zoom and
  // card positions. Prefer the inspected service, then the closest title.
  function keepServiceInReach() {
    const current = byId.get(initial)?.card.querySelector(".arch-select");
    if (current?.offsetWidth) return keepInView(current);
    const v = view.getBoundingClientRect();
    let nearest, distance = Infinity;
    for (const { card } of nodes) {
      const title = card.querySelector(".arch-select");
      if (!title?.offsetWidth) continue;
      const r = title.getBoundingClientRect();
      const dx = Math.max(0, v.left - r.left, r.right - v.right);
      const dy = Math.max(0, v.top - r.top, r.bottom - v.bottom);
      if (!dx && !dy) return;
      if (dx + dy < distance) {
        nearest = title;
        distance = dx + dy;
      }
    }
    if (!nearest) return;
    // When all services were beyond an empty margin, bring the next
    // column in as well, rather than leaving the title on the far edge.
    const r = nearest.getBoundingClientRect();
    const dx = r.right > v.right ? r.left - v.left - 12
      : r.left < v.left ? r.right - v.right + 12 : 0;
    const dy = r.bottom > v.bottom ? r.top - v.top - 12
      : r.top < v.top ? r.bottom - v.bottom + 12 : 0;
    panTo(scrollX() + dx, scrollY() + dy, true);
    rememberPosition();
  }
  // A narrow viewport can cap a card's displayed width. Work from its
  // requested size so one nudge cannot replace a saved desktop dimension.
  const resizeStart = (item, box) => ({ w: box.w, h: box.height ?? coords(item).h });
  // The corner normally belongs to one card. Shift applies the same
  // adjustment to the other selected cards with a visible corner.
  const resizeTargets = (n, group) => group && selected.has(n.id)
    ? movable().filter(item => !state.boxes[item.id]?.collapsed)
    : [n];
  function addResize(n) {
    const name = cardName(n);
    const handle = button("Resize " + name, null, () => sizeDialog(n, handle, name), "map-resize", true);
    handle.title = "Drag to resize · Shift to resize selected cards · Click to set size";
    handle.setAttribute("aria-description", "Use arrows for 16 pixels, Alt and arrows for one. Hold Shift to resize selected cards together. Enter sets an exact size.");
    const glyph = svg("svg", {viewBox: "0 0 20 20", "aria-hidden": "true", fill: "none"});
    glyph.append(svg("path", { d: "M4 16 16 4 M10 16 16 10", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round" }));
    handle.append(glyph);
    handle.addEventListener("keydown", e => {
      if (!e.key.startsWith("Arrow") || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();
      const amount = e.altKey ? 1 : 16;
      const dx = e.key === "ArrowLeft" ? -amount : e.key === "ArrowRight" ? amount : 0;
      const dy = e.key === "ArrowUp" ? -amount : e.key === "ArrowDown" ? amount : 0;
      const targets = resizeTargets(n, e.shiftKey);
      if (targets.length > 1) {
        change((box, item) => resizeBox(box, resizeStart(item, box), dx, dy), camera(), targets);
      } else editSize(n, box => resizeBox(box, resizeStart(n, box), dx, dy));
      keepInView(handle);
    });
    n.card.append(handle);
  }
  const movable = () => chosen().filter(n => !pins.has(n.id));
  function placeCards() {
    for (const n of visible()) state.boxes[n.id] ??= coords(n);
  }
  // A saved personal layout may predate a new module. Find a free slot
  // under the shortest column without disturbing existing or pinned cards.
  function placeNewCards() {
    const current = nodes.filter(n => state.boxes[n.id]);
    if (!current.length || current.length === nodes.length) return [];
    const added = nodes.filter(n => !state.boxes[n.id] && !n.card.hidden);
    if (!added.length) return [];
    paint({ measuring: true });
    // A card revealed by a filter has its own natural width. A neighbouring
    // service may have been widened or narrowed while this one was hidden.
    const width = sharedLayout ? Math.max(...added.map(n => n.card.offsetWidth)) : 0;
    const slots = new Map();
    for (const { id } of current) {
      const { x, w } = state.boxes[id];
      if (!slots.has(x)) slots.set(x, { x, y: 24, w: width || w });
    }
    const columns = [...slots.values()];
    const reserve = ({ x, y, w, h }) => {
      for (const c of columns) {
        if (x < c.x + c.w && c.x < x + w) c.y = Math.max(c.y, y + h + 24);
      }
    };
    for (const n of current) {
      const box = state.boxes[n.id];
      reserve({ ...box, h: n.card.offsetHeight || box.height || box.h });
    }
    for (const n of added) {
      const slot = columns.reduce((best, item) => item.y < best.y ? item : best);
      const box = state.boxes[n.id] = { ...slot, h: n.card.offsetHeight || minHeight };
      reserve(box);
    }
    return added;
  }
  // A reset affects movable cards. Read the requested layout without
  // publishing the intermediate positions to storage or to the diagram.
  function resetPositions(boxes = {}) {
    const previous = state.boxes;
    const point = camera();
    const items = visible();
    const locked = new Map();
    for (const n of items) {
      if (!pins.has(n.id)) continue;
      locked.set(n.id, { ...previous[n.id], ...coords(n) });
    }
    state.boxes = structuredClone(boxes);
    if (locked.size) {
      paint({ measuring: true });
      const occupied = [...locked.values()];
      const pending = [];
      const overlaps = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w &&
        a.y < b.y + b.h && b.y < a.y + a.h;
      for (const n of items) {
        const fixed = locked.get(n.id);
        const box = state.boxes[n.id] = fixed || coords(n);
        if (fixed) continue;
        if (occupied.some(other => overlaps(box, other))) pending.push(box);
        else occupied.push(box);
      }
      // Keep the original slot for every card that still fits. Only move
      // displaced cards, stopping at the first clear space below their slot.
      for (const box of pending) {
        let hit;
        while ((hit = occupied.find(other => overlaps(box, other)))) box.y = hit.y + hit.h + 24;
        occupied.push(box);
      }
    }
    for (const id of pins) {
      if (!locked.has(id) && previous[id]) state.boxes[id] = previous[id];
    }
    if (JSON.stringify(previous) !== JSON.stringify(state.boxes)) checkpoint(structuredClone(previous), point);
    paint();
  }
  function change(fn, point, targets = movable()) {
    if (!targets.length) return;
    const previous = structuredClone(state.boxes);
    placeCards();
    let changed = false;
    for (const n of targets) {
      const box = state.boxes[n.id];
      const before = { ...box };
      fn(box, n);
      if (Object.keys(box).some(k => box[k] !== before[k])) changed = true;
    }
    if (!changed) {
      state.boxes = previous;
      return;
    }
    checkpoint(previous, point);
    paint();
  }
  function layout(mode, trigger) {
    trigger.focus({preventScroll:true});
    const separate = mode === "separate", horizontal = mode === "horizontal";
    const items = visible();
    const original = items.map(n => {
      const box = state.boxes[n.id];
      const {x, y} = box || coords(n);
      // Fitting a large service project folds cards to their headings. A
      // repair should also make room for the bodies when zooming back in.
      const full = separate && sharedLayout && state.zoom < 0.55 && box && !box.collapsed;
      return {
        x: Math.round(x), y: Math.round(y),
        w: n.card.offsetWidth, h: full ? Math.max(n.card.offsetHeight, box.height || box.h) : n.card.offsetHeight,
        pinned: pins.has(n.id), selected: selected.has(n.id), name: n.label || n.m?.name || n.id,
      };
    });
    const fixed = original.filter(b => b.pinned);
    const span = Math.max(1, Math.ceil(Math.sqrt(items.length)));
    const width = Math.max(0, ...original.map(b=>b.w)) + 64;
    const height = Math.max(0, ...original.map(b=>b.h)) + 48;
    let slot = 0;
    const repair = separate && separateOverlaps(original);
    const planned = separate ? repair.planned : original.map(b => {
      if (b.pinned) return b;
      for (;;) {
        const across = slot % span, down = Math.floor(slot++ / span);
        const x = 36 + (horizontal ? across : down) * width;
        const y = 36 + (horizontal ? down : across) * height;
        if (!fixed.some(f => x < f.x+f.w+24 && x+b.w+24 > f.x && y < f.y+f.h+24 && y+b.h+24 > f.y))
          return {...b, x, y};
      }
    });
    const moving = planned.filter((b,i)=>b.x!==original[i].x || b.y!==original[i].y);
    const order = separate ? "to clear overlaps" : horizontal ? "left to right" : "top to bottom";
    const graphic = svg("svg", { class: "map-plan", role: "img" });
    const tabs = el("div", { class:"views", role:"group", "aria-label":"Compare positions" });
    const current = button("Current", null, () => display(false));
    const proposed = button("Proposed", null, () => display(true));
    tabs.append(current, proposed);
    responsiveChoices(tabs);
    const changes = el("ol", { class:"map-positions" });
    const summary = el("p", {role:"status"});
    function display(next) {
      current.setAttribute("aria-pressed", String(!next));
      proposed.setAttribute("aria-pressed", String(next));
      const points = next ? planned : original;
      const x1 = Math.min(0, ...points.map(b=>b.x));
      const y1 = Math.min(0, ...points.map(b=>b.y));
      const w = Math.max(1, ...points.map(b=>b.x+b.w)) - x1 + 32;
      const h = Math.max(1, ...points.map(b=>b.y+b.h)) - y1 + 32;
      graphic.setAttribute("viewBox", [x1-16,y1-16,w,h].join(" "));
      graphic.setAttribute("aria-label", (next?"Proposed":"Current")+" positions of "+points.length+" visible cards");
      graphic.replaceChildren();
      changes.replaceChildren();
      for (const [i,b] of points.entries()) {
        const displaced = planned[i].x !== original[i].x || planned[i].y !== original[i].y;
        const rect=svg("rect",{x:b.x,y:b.y,width:b.w,height:b.h,rx:10,
          "data-card":i, class:b.pinned ? "fixed" : displaced ? "displaced" : ""});
        const title=svg("title",{});
        title.textContent=b.name;
        rect.append(title);
        graphic.append(rect);
        const text=svg("text",{x:b.x+b.w/2,y:b.y+b.h/2, "dominant-baseline":"central","text-anchor":"middle",
          "font-size":Math.min(46, b.h*.54, b.w*.27)});
        text.textContent=(i+1)+(b.pinned?" •":"");
        graphic.append(text);
        changes.append(el("li",{}, b.name + (b.pinned ? " · pinned" : displaced ? " · moves" : "") +
          " · x " + b.x + " · y " + b.y));
      }
      if (!items.length) summary.textContent = "No cards to arrange. Clear a filter to see more.";
      else if (!next) summary.textContent = items.length + " visible cards. " + fixed.length + " pinned.";
      else if (moving.length) {
        const names = moving.length <= 3 ? " (" + moving.map(b => b.name).join(", ") + ")" : "";
        summary.textContent = moving.length + " of " + items.length + " cards will move " + order + names + "." +
          (fixed.length ? " " + fixed.length + " pinned." : "");
      }
      else if (separate) summary.textContent = repair.conflicts.length ? "No movable cards overlap." : "No visible cards overlap.";
      else summary.textContent = "The visible cards already match this layout or are pinned.";
      if (separate && repair.conflicts.length) {
        const names = repair.conflicts.map(i => original[i].name);
        summary.textContent += " Pinned cards still overlap (" + names.join(", ") + "). Unpin a card to move it.";
      }
    }
    display(true);
    const body = el("div", {class:"body"}, tabs, summary, graphic,
      el("details",{},el("summary",{},"Cards and positions in pixels",icon("down")),changes),
      el("p",{class:"arch-note"},"Only your layout changes. Use Undo layout to restore it."));
    const d = modal("Preview layout", body);
    d.classList.add("map-plan-dialog");
    const apply = button("Apply layout", null, () => {
      if (signal?.aborted) return;
      checkpoint();
      for (const [i,n] of items.entries()) {
        const { x,y,w,h }=planned[i];
        const box = state.boxes[n.id];
        if (separate && box && original[i] === planned[i]) continue;
        state.boxes[n.id] = separate && box ? { ...box, x, y } : { ...box, x,y,w,h };
      }
      paint();
      d.close();
    }, "primary");
    apply.disabled = !moving.length;
    const close = () => d.close();
    signal?.addEventListener("abort", close, {once:true});
    d.addEventListener("close", () => signal?.removeEventListener("abort",close), {once:true});
    d.append(el("footer",{},button("Cancel",null,close),apply));
    proposed.focus();
  }
  const pin = button("Pin selection", null, () => {
    const on = chosen().some((n) => !pins.has(n.id));
    for (const n of chosen()) on ? pins.add(n.id) : pins.delete(n.id);
    mark();
    save();
  });
  const compact = button("Compact cards", null, () => {
    state.compact = !state.compact;
    applyCompact();
    rememberPosition();
  });
  function applyCompact() {
    board.classList.toggle("map-compact", !!state.compact);
    compact.setAttribute("aria-pressed", String(!!state.compact));
  }
  applyCompact();
  const miniToggle = button("Minimap", null, () => {
    overview.hidden = !overview.hidden;
    state.minimap = !overview.hidden;
    miniToggle.setAttribute("aria-pressed", String(!overview.hidden));
    mini();
    save();
  });
  overview.hidden = state.minimap !== true;
  miniToggle.setAttribute("aria-pressed", String(!overview.hidden));
  const count = el("output", { class: "map-count" });
  function clearSelection() {
    selected.clear();
    mark();
    mini();
    save();
  }
  const clear = button("Clear selection", null, () => {
    clearSelection();
    toggle.focus({ preventScroll: true });
  });
  const fitSelection = button("Fit selection", null, () => fit(chosen()));
  const centerSelection = button("Center selection", null, () => fit(chosen(), true));
  const dimensions = button("Position and size", null, () => {
    const items = movable();
    if (!items.length) return;
    if (selected.size > 1) sizeDialog(items[0], dimensions, "selection", {batch: items});
    else sizeDialog(items[0], dimensions, cardName(items[0]), {position: true});
  });
  const collapse = button("Collapse or expand", null, () => change(b => b.collapsed = !b.collapsed));
  const wider = button("Wider", null, () => change(b => resizeBox(b, b, 40, 0)));
  const narrower = button("Narrower", null, () => change(b => resizeBox(b, b, -40, 0)));
  const align = button("Align left", null, () => {
    const x = Math.min(...chosen().map(n => coords(n).x));
    change(b => b.x = x);
  });
  const distribute = button("Distribute", null, () => {
    let y = 24;
    change((b, n) => {
      b.y = y;
      y += n.card.offsetHeight + 36;
    });
  });
  function updateSelection() {
    const items = chosen();
    const pinned = items.filter(n => pins.has(n.id)).length;
    const free = items.length - pinned;
    const hidden = selected.size - items.length;
    const status = items.length + " selected" + (hidden ? " · " + hidden + " hidden" : "");
    if (count.textContent !== status) count.textContent = status;
    pin.setAttribute("aria-pressed", pinned ? (free ? "mixed" : "true") : "false");
    pin.title = pinned && !free ? "Unpin selected cards" : "Keep selected cards in place";
    pin.disabled = fitSelection.disabled = centerSelection.disabled = !items.length;
    clear.disabled = !selected.size;
    const sizeLabel = selected.size > 1 ? "Resize selection" : "Position and size";
    if (dimensions.getAttribute("aria-label") !== sizeLabel) {
      dimensions.firstElementChild.textContent = sizeLabel;
      dimensions.setAttribute("aria-label", sizeLabel);
    }
    dimensions.disabled = !free;
    collapse.disabled = !free;
    wider.disabled = !items.some(n => !pins.has(n.id) && (state.boxes[n.id]?.w ?? 0) < maxSize);
    narrower.disabled = !items.some(n => !pins.has(n.id) && (state.boxes[n.id]?.w ?? Infinity) > minWidth);
    align.disabled = items.length < 2 || !free;
    distribute.disabled = free < 2;
  }
  const groups = new Map();
  function group(title, ...controls) {
    const name = typeof title === "string" ? title : "Selection";
    const row = el("div", { class: "map-control-row", role: "group", "aria-label": name },
      typeof title === "string" ? el("strong", {}, title) : title,
      el("div", { class: "map-control-set" }, ...controls));
    groups.set(name, row);
    return row;
  }
  const columns = schema && nodes.length > 1 ? checkbox("Reorder with grip", false, (enabled) => {
    board.classList.toggle("schema-columns", enabled);
  }, true) : null;
  extra.append(
    group(count, fitSelection, centerSelection, pin, clear),
    group("Cards", dimensions, narrower, wider, collapse, align, distribute),
    group("View", button("Reset zoom", null, () => zoom(1)), compact, miniToggle, full),
    group("Layout",
      checkbox("Snap", !!state.snap, (v) => { state.snap = v; save(); }, true),
      columns,
      button("Separate overlaps", null, (event) => layout("separate", event.currentTarget)),
      button("Horizontal layout", null, (event) => layout("horizontal", event.currentTarget)),
      button("Vertical layout", null, (event) => layout("vertical", event.currentTarget)),
      standalone ? null : undo,
      standalone ? null : redo,
      button("Default positions", null, () => resetPositions())),
  );
  if(sharedLayout){
    const projectLayout = button("Use project layout", null, () => resetPositions(sharedLayout.boxes));
    // Pointer clicks don't consistently focus buttons in WebKit. Set the
    // dialog's return point before opening, including the lazy export path.
    const trigger = (title, icon, open) => button(title, icon, (event) => {
      event.currentTarget.focus({ preventScroll: true });
      open();
    });
    extra.append(group("Project", projectLayout,
      sharedLayout.store && trigger("Save project layout", "save", () => sharedLayout.store(visible())),
      trigger("Export diagram", null, sharedLayout.export)));
  }
  // A narrow viewport shows one set of commands at a time. Keep the same
  // buttons mounted across resizes so active settings never have two owners.
  const chooser = el("div", { class: "map-control-chooser" });
  const sections = Object.fromEntries([...groups.keys()].map(name => [name, name]));
  const showGroup = name => {
    for (const [id, row] of groups) row.classList.toggle("chosen", id === name);
  };
  function followGroup(name) {
    showGroup(name);
    chooser.replaceChildren(picker("Layout controls", sections, name, showGroup));
  }
  followGroup(selected.size ? "Selection" : "View");
  for (const [name, row] of groups) {
    row.addEventListener("focusin", () => {
      if (!row.classList.contains("chosen")) followGroup(name);
    });
  }
  extra.prepend(chooser);
  extra.append(el("small", {},
    "Drag a header to move it. Drag the bottom corner to resize or click it to set the size. Space + drag pans. Hold a card near an edge to pan. ",
    "Shift + click or Shift + Space selects cards. Shift + drag selects an area. On a corner, Shift + drag resizes the group. Shift + arrows moves cards.",
    " Add Alt for one pixel. On touchscreens, hold a title to select it. Tap empty space to clear the selection.",
    " Alt + scroll zooms. Esc cancels a drag."));
  updateSelection();
  for (const n of nodes) {
    n.original = n.card.style.cssText;
    addResize(n);
    n.card.addEventListener(
      "click",
      (e) => {
        if (e.shiftKey) {
          e.preventDefault();
          e.stopImmediatePropagation();
          select(n.id, true);
        } else {
          if (e.target.closest(".arch-select, .arch-hit")) rememberReturn();
          if (!selected.has(n.id)) select(n.id);
        }
      },
      true,
    );
    n.card.addEventListener("keydown", (e) => {
      if (!e.shiftKey || e.target.closest("input,textarea,.picker") || previewing ||
        board.matches('.schema-editing,.schema-linking,.schema-arranging,[aria-busy="true"]')) return;
      if (e.key === " ") {
        e.preventDefault();
        select(n.id, true);
        return;
      }
      if (!e.key.startsWith("Arrow")) return;
      e.preventDefault();
      if (pins.has(n.id)) return;
      if (!selected.has(n.id)) select(n.id);
      const step = e.altKey ? 1 : 16;
      change((b) => {
        b.x += e.key === "ArrowRight" ? step : e.key === "ArrowLeft" ? -step : 0;
        b.y += e.key === "ArrowDown" ? step : e.key === "ArrowUp" ? -step : 0;
      }, camera());
      keepInView(e.target);
    });
  }
  view.addEventListener(
    "wheel",
    (e) => {
      if (!e.altKey || e.metaKey || e.ctrlKey) return;
      e.preventDefault();
      if (previewing) return;
      const r = view.getBoundingClientRect();
      zoom(state.zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX - r.left, e.clientY - r.top, true);
    },
    { passive: false },
  );
  let drag, suppressClick = false;
  view.addEventListener("click", (e) => {
    if (!e.detail) return;
    if (!suppressClick) {
      if (!e.shiftKey && selected.size && e.target.matches(".map-viewport,.diagram,.lane,.arch-plane,.arch-board,.flow-board") &&
          !board.matches(".schema-editing,.schema-linking,.schema-arranging")) clearSelection();
      return;
    }
    suppressClick = false;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  view.addEventListener("pointerdown", e => {
    if (!(hand || space || e.button === 1) || !e.isPrimary || e.button > 1 ||
        drag || board.matches(".schema-editing,.schema-linking,.schema-arranging")) return;
    // Take ownership before field, link, and header handlers start a drag.
    e.stopPropagation();
    e.preventDefault();
    view.focus({ preventScroll: true });
    beginGesture(e, true);
  }, true);
  view.onpointerdown = e => beginGesture(e, false);
  // Give the viewport, minimap and resize handles the same cancellation
  // and release behaviour, even if the pointer has left the original target.
  function watchPointer(surface, pointerId, move, finish) {
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    drag = events;
    function end(commit) {
      events.abort();
      drag = null;
      if (surface.hasPointerCapture(pointerId)) surface.releasePointerCapture(pointerId);
      finish(commit);
    }
    const cancel = () => end(false);
    window.addEventListener("pointermove", p => {
      if (p.pointerId === pointerId) move(p);
    }, options);
    window.addEventListener("pointerup", p => {
      if (p.pointerId === pointerId) end(true);
    }, options);
    window.addEventListener("pointercancel", p => {
      if (p.pointerId === pointerId) cancel();
    }, options);
    surface.addEventListener("lostpointercapture", p => {
      if (p.target === surface && p.pointerId === pointerId) cancel();
    }, options);
    window.addEventListener("blur", cancel, { signal: events.signal });
    window.addEventListener("resize", cancel, options);
    signal?.addEventListener("abort", cancel, { once: true, signal: events.signal });
    window.addEventListener("keydown", key => {
      if (key.key !== "Escape") return;
      key.preventDefault();
      key.stopPropagation();
      cancel();
    }, options);
    return { cancel, signal: events.signal };
  }
  function beginGesture(e, panning) {
    if (!e.isPrimary || (!panning && e.button) || drag) return;
    suppressClick = false;
    if (!panning && e.target.closest("input,textarea,.schema-line-hit,.schema-link,[data-endpoint]")) return;
    const card = !panning && e.target.closest("article");
    const node = card && nodes.find(n => n.card === card);
    const pinned = node && pins.has(node.id);
    const resizing = card && !!e.target.closest(".map-resize");
    if (card && (!node || board.matches('.schema-editing,.schema-linking,.schema-arranging,[aria-busy="true"]'))) return;
    const summary = card && e.target.closest(".arch-meta");
    if (summary && summary.scrollHeight > summary.clientHeight &&
        (e.pointerType === "touch" || e.target === summary)) return;
    if (card && schema && !resizing) {
      if (e.altKey || !e.target.closest(".entity-head,.map-caption") || e.target.closest(".entity-head .icon") ||
          (!pinned && e.target.closest(".schema-columns:not(.map-free) .schema-grip"))) return;
    } else if (card && !resizing && (e.altKey ||
        (e.target.closest("button,a,select,[contenteditable]") && !e.target.closest(".map-grab,.arch-select")))) return;
    if (!panning && !card && e.target.closest("button")) return;
    if (panning) suppressClick = true;
    const start = camera();
    const { pointerId, clientX: x, clientY: y } = e;
    const rect = view.getBoundingClientRect();
    const marquee = !panning && !card && e.shiftKey;
    const events = watchPointer(view, pointerId, move, finish);
    const editor = view.closest(".map-full, dialog > .body, dialog, #editor");
    let box, previous, targets, anchor, pointer, painted, edgeFrame, priorFrame, measurement;
    // A touch device has no Shift key. Preview the same selection gesture
    // while held and commit it on release. Pinch, blur or cancellation must
    // leave the old selection intact, even after the preview appeared.
    let held = false, holdTimer;
    if (node && !resizing && e.pointerType === "touch" && !e.shiftKey && nodes.length > 1) {
      holdTimer = setTimeout(() => {
        if (events.signal.aborted || !view.contains(card) || !view.isConnected || previewing) return;
        held = previewing = suppressClick = true;
        select(node.id, true);
      }, 450);
      card.addEventListener("contextmenu", event => event.preventDefault(), { signal: events.signal });
    }
    function place(left = scrollX(), top = scrollY()) {
      // Work from the original press, including any distance scrolled under
      // the pointer. Snap the anchor only, so a group keeps its spacing.
      const dx = (pointer.clientX - x + left - start.left) / start.zoom;
      const dy = (pointer.clientY - y + top - start.top) / start.zoom;
      if (resizing) {
        // Always derive dimensions from the press. Returning to the origin
        // after a drag also restores an originally automatic height.
        // Small deviations on the other axis should not turn an automatic
        // height into a fixed one during a mostly horizontal drag.
        const delta = (base, amount) => Math.abs(amount * start.zoom) < 4 ? 0
          : state.snap ? Math.round((base + amount) / 16) * 16 - base : amount;
        const dw = delta(anchor.w, dx), dh = delta(anchor.h, dy);
        for (const item of targets) {
          item.box.w = item.w;
          if (item.height) item.box.height = item.height;
          else delete item.box.height;
          resizeBox(item.box, item, dw, dh);
        }
      } else {
        const offset = (base, delta) => state.snap ? Math.round((base + delta) / 16) * 16 - base : delta;
        const mx = offset(anchor.x, dx);
        const my = offset(anchor.y, dy);
        for (const target of targets) {
          target.box.x = target.x + mx;
          target.box.y = target.y + my;
        }
      }
      if (!painted) paint({left, top});
      else {
        // Only the moving cards change between samples. Reconcile canvas
        // size and the rest of the controls once, when the drag ends.
        for (const { id, box } of targets) {
          const item = byId.get(id).card;
          if (resizing) sizeCard(item, box);
          else {
            item.style.left = box.x + "px";
            item.style.top = box.y + "px";
          }
        }
        panTo(left, top, true);
        refresh();
      }
      if (measurement) {
        const requested = Math.round(anchor.box.w);
        const text = (targets.length > 1 ? targets.length + " cards · " : "") +
          requested + " × " + card.offsetHeight + " px" +
          (requested > card.offsetWidth + 1 ? " · " + card.offsetWidth + " px shown" : "");
        if (measurement.textContent !== text) measurement.textContent = text;
      }
      painted = pointer;
    }
    function dragFrame(now) {
      edgeFrame = null;
      if (!view.isConnected) return events.cancel();
      const r = view.getBoundingClientRect();
      const clip = editor?.getBoundingClientRect();
      const elapsed = Math.min(32, now - (priorFrame ?? now - 16));
      priorFrame = now;
      const speed = (value, initial, from, to) => {
        const distance = Math.max(0, Math.min(36, (to - from) / 4));
        const velocity = Math.min(0, value - from - distance) + Math.max(0, value - to + distance);
        // A horizontal drag along the first row should not scroll upward.
        if (velocity * (value - initial) <= 0 || Math.abs(value - initial) < 5) return 0;
        return Math.round(Math.max(-1, Math.min(1, velocity / 36)) * elapsed);
      };
      const sx = speed(pointer.clientX, x, Math.max(0, r.left, clip?.left ?? 0), Math.min(innerWidth, r.right, clip?.right ?? innerWidth));
      const sy = speed(pointer.clientY, y, Math.max(0, r.top, clip?.top ?? 0), Math.min(innerHeight, r.bottom, clip?.bottom ?? innerHeight));
      if (sx || sy || painted !== pointer) place(scrollX() + sx, scrollY() + sy);
      if (sx || sy) edgeFrame = requestAnimationFrame(dragFrame);
    }
    function move(p) {
      const dx = p.clientX - x, dy = p.clientY - y;
      if (!previewing || held) {
        if (Math.hypot(dx, dy) < 5) return;
        clearTimeout(holdTimer);
        if (!view.isConnected) return events.cancel();
        // A drag that ends inside a pinned title still produces a click.
        // Keep ordinary clicks, but never navigate or move a pinned group.
        if (pinned) {
          if (!suppressClick) view.setPointerCapture(pointerId);
          suppressClick = true;
          return;
        }
        // Starting a drag on a selected title after a pause must keep the group.
        if (held && !selected.has(node.id)) select(node.id, true);
        held = false;
        view.setPointerCapture(pointerId);
        previewing = suppressClick = true;
        if (card) {
          if (!selected.has(node.id)) select(node.id);
          previous = state.boxes;
          state.boxes = structuredClone(previous);
          placeCards();
          targets = (resizing ? resizeTargets(node, e.shiftKey) : movable()).map(item => {
            const id = item.id, box = state.boxes[id];
            return resizing
              ? { id, box, ...resizeStart(item, box), height: box.height }
              : { id, box, x: box.x, y: box.y };
          });
          anchor = targets.find(t => t.id === node.id);
          board.classList.add("map-arranging");
          if (schema) board.classList.add("schema-arranging");
          if (resizing) {
            view.classList.add("map-resizing");
            measurement = el("span", {class: "map-dimensions-preview", "aria-hidden": "true"});
            frame.append(measurement);
          }
          for (const t of targets) byId.get(t.id).card.classList.add(schema ? "schema-moving" : "map-moving");
        } else if (marquee) {
          box = el("div", { class: "map-marquee" });
          frame.append(box);
        }
      }
      if (card) {
        pointer = p;
        if (!painted) place();
        if (edgeFrame == null) edgeFrame = requestAnimationFrame(dragFrame);
      } else if (marquee) {
        const left = Math.min(x, p.clientX), top = Math.min(y, p.clientY);
        Object.assign(box.style, {
          left: left - rect.left + "px", top: top - rect.top + "px",
          width: Math.abs(dx) + "px", height: Math.abs(dy) + "px",
        });
        // Recompute from the original set. Shrinking a box must drop cards
        // it no longer touches, without losing earlier Shift selections.
        selected.clear();
        for (const id of start.selection) selected.add(id);
        for (const item of visible()) {
          const r = item.card.getBoundingClientRect();
          if (r.right >= left && r.left <= left + Math.abs(dx) &&
              r.bottom >= top && r.top <= top + Math.abs(dy)) selected.add(item.id);
        }
        mark();
        mini();
      } else {
        view.classList.add("map-panning");
        panTo(start.left - dx, start.top - dy, true);
      }
    }
    function finish(commit) {
      clearTimeout(holdTimer);
      cancelAnimationFrame(edgeFrame);
      measurement?.remove();
      if (commit && pointer && painted !== pointer) place();
      view.classList.remove("map-panning");
      box?.remove();
      if (!previewing) return;
      if (!commit) {
        selected.clear();
        for (const id of start.selection) selected.add(id);
      }
      if (previous) {
        board.classList.remove("map-arranging", "schema-arranging");
        view.classList.remove("map-resizing");
        for (const t of targets) byId.get(t.id).card.classList.remove(schema ? "schema-moving" : "map-moving");
        const changed = resizing
          ? targets.some(t => t.w !== t.box.w || t.height !== t.box.height)
          : targets.some(t => t.x !== t.box.x || t.y !== t.box.y);
        if (commit && changed) {
          checkpoint(previous, start);
          paint();
        } else {
          state.boxes = previous;
          paint();
        }
      }
      if (!commit) {
        mark();
        panTo(start.left, start.top, true);
      }
      previewing = false;
      rememberPosition();
      if (held && commit) notify(count.textContent);
    }
  }
  overview.onpointerdown = e => {
    if (!e.isPrimary || e.button || drag || previewing) return;
    const { x, y, scale } = miniBounds();
    if (!Number.isFinite(scale)) return;
    const r = overview.getBoundingClientRect();
    const sx = overview.width / overview.clientWidth / scale;
    const sy = overview.height / overview.clientHeight / scale;
    const left = view.scrollLeft, top = view.scrollTop;
    const px = (e.clientX - r.left - overview.clientLeft) * sx - x / scale;
    const py = (e.clientY - r.top - overview.clientTop) * sy - y / scale;
    const inside = px >= left && px <= left + view.clientWidth && py >= top && py <= top + view.clientHeight;
    const centerX = px - view.clientWidth / 2, centerY = py - view.clientHeight / 2;
    overview.focus({ preventScroll: true });
    overview.setPointerCapture(e.pointerId);
    previewing = true;
    let moved = false;
    function move(p) {
      const dx = p.clientX - e.clientX, dy = p.clientY - e.clientY;
      if (!moved && Math.hypot(dx, dy) < 4) return;
      moved = true;
      view.scrollTo((inside ? left : centerX) + dx * sx, (inside ? top : centerY) + dy * sy);
    }
    watchPointer(overview, e.pointerId, move, commit => {
      if (!commit) view.scrollTo(left, top);
      else if (!moved) view.scrollTo(centerX, centerY);
      previewing = false;
      if (view.isConnected && !signal?.aborted) rememberPosition();
    });
  };
  overview.onkeydown = (e) => {
    if (previewing) return;
    if (e.key.startsWith("Arrow")) {
      e.preventDefault();
      view.scrollBy(
        e.key === "ArrowRight" ? 80 : e.key === "ArrowLeft" ? -80 : 0,
        e.key === "ArrowDown" ? 80 : e.key === "ArrowUp" ? -80 : 0,
      );
    }
  };
  // Mount requires a connected, measurable board. A keyboard command or a
  // pointer can arrive before the first frame. Restore the initial view
  // before that command, never over its result or its return checkpoint.
  const surface = stage.closest(".architecture-stage") || stage;
  const firstInputs = ["pointerdown", "keydown", "click", "wheel"];
  let initialized = false;
  function initialize() {
    if (initialized || !board.isConnected || signal?.aborted) return;
    initialized = true;
    for (const type of firstInputs) surface.removeEventListener(type, initialize, true);
    const added = placeNewCards().find(n => n.id === initial);
    paint();
    if (added) {
      select(added.id);
      zoom(state.zoom < 0.85 ? 1 : state.zoom, 0, 0);
      fit([added], true);
    } else if (locateInitial && byId.has(initial)) {
      // A distant search result has its own camera. Applying the saved
      // overview before centering it makes the browser size every card twice.
      zoom(state.zoom < 0.85 ? 1 : state.zoom, 0, 0);
      fit([byId.get(initial)], true);
    } else {
      restore({ ...state, selection: [...selected] });
      if (!remembered && overviewOnOpen && view.clientWidth >= (sharedLayout ? 640 : 850) && view.clientHeight >= 430)
        fit();
    }
    if (arranging) {
      arranging = false;
      refresh();
    }
    if (restoreSearchFocus && (document.activeElement === document.body || document.activeElement?.matches("h1")))
      search.focus({ preventScroll: true });
  }
  // A workflow path or Back from a service can replace this board.
  // Restore full screen without issuing a synthetic first click.
  if (startFullScreen) toggleFullScreen();
  for (const type of firstInputs)
    surface.addEventListener(type, initialize, { capture: true, passive: true, signal });
  requestAnimationFrame(initialize);
  return {
    tools,
    frame,
    bar,
    bindBack,
    resetPositions,
    canMoveInHistory: step => step < 0 ? !undo.disabled : !redo.disabled,
    moveInHistory: step => step < 0 ? travel(earlier, later) : travel(later, earlier),
    checkpoint: rememberView,
    viewport: () => ({ zoom: state.zoom, top: scrollY(), left: scrollX() }),
    restoreViewport(point) {
      if (!point || ![point.zoom, point.left, point.top].every(Number.isFinite)) return;
      zoom(point.zoom);
      panTo(point.left, point.top, true);
      rememberPosition();
    },
    select,
    fit,
    refresh,
    reconcileVisible() {
      if (!arranging && !previewing && board.isConnected && placeNewCards().length) paint();
    },
    back() {
      if (trail.length) {
        restore(trail.pop());
        showFrame();
        if (!trail.length && backButton) {
          if (document.activeElement === backButton) afterBack.focus({ preventScroll: true });
          backButton.disabled = true;
        }
      }
    },
    reveal(id, target) {
      const n = byId.get(id);
      if (!n) return;
      if (state.zoom < 0.85) zoom(1);
      if (state.boxes[id]?.collapsed) {
        state.boxes[id].collapsed = false;
        paint();
      }
      fit([n], true);
      if (target) {
        const bounds = view.getBoundingClientRect();
        const r = target.getBoundingClientRect();
        if (r.top < bounds.top || r.bottom > bounds.bottom)
          view.scrollTop += r.top - bounds.top + (r.height - view.clientHeight) / 2;
        if (r.left < bounds.left || r.right > bounds.right)
          view.scrollLeft += r.left - bounds.left + (r.width - view.clientWidth) / 2;
        target.focus({ preventScroll: true });
        rememberPosition();
      }
    },
    pair(ids) {
      const before = camera();
      fit(ids.map((id) => byId.get(id)).filter(Boolean));
      if (!sameView(before, camera())) rememberView(before);
    },
  };
}

import { topology, relationKinds, safeguards, validateArchitecture, profiles, position, dependencyReview, otherVersions } from "./project-model.mjs";
// A running older host may serve updated browser files before registering the
// new assets. The default diagram and draft controls must remain available.
const perspectives = await import("./map-views.js").catch(() => null);
import { guardEditor } from "./ui.js";

function graphForm(title, submit, contents, commit, { destructive = false, dependency = false } = {}) {
  const alert = el("p", { role: "alert" });
  const form = el("form", {}, el("div", { class: "body" }, ...contents, alert));
  const dialog = modal(title, form);
  if (dependency) dialog.classList.add("domain-form", "domain-drawer", "dependency-editor");
  form.append(
    el(
      "footer",
      {},
      button("Cancel", null, () => dialog.close()),
      el("button", { type: "submit", class: destructive ? "danger" : "primary" }, submit),
    ),
  );
  form.onsubmit = (e) => {
    e.preventDefault();
    try {
      commit();
      dialog.close();
    } catch (err) {
      alert.textContent = err.message;
    }
  };
  if (!dependency) form.addEventListener("input", () => (alert.textContent = ""));
  guardEditor(dialog, () => title);
  if (destructive) {
    dialog.classList.add("dependency-removal");
    form.querySelector("footer button").focus({ preventScroll: true });
  }
  return alert;
}
const choice = (entries) => Object.fromEntries(entries.map((e) => [e.id, e.label]));
const flowText = (e) =>
  e.kind === "event"
    ? "publishes " + (e.contract || "an unspecified topic") + " to"
    : e.kind === "identifier"
      ? "references an ID from"
      : e.kind === "data"
        ? "declares data access to"
        : "calls";
function versionNotice(versions, display) {
  const rows = versions.slice(0, 3).map(e =>
    el("p", {}, display(e.from) + " · " + e.contract + " · v" + e.version + " · " + e.status),
  );
  const more = versions.length - rows.length;
  return el("div", { class: "dependency-notice" },
    el("strong", {}, icon("attention"), "Version difference"),
    ...rows,
    more ? el("p", {}, more + " more in the provider’s incoming links.") : null,
    el("p", {}, "Check compatibility before relying on this version."),
  );
}

function relationEditor(ctx, source, target, previous) {
  const { a, update } = ctx;
  const draft = previous
    ? structuredClone(previous)
    : {
        id: crypto.randomUUID(),
        from: source || "",
        to: target || "",
        kind: "http",
        contract: "",
        proposal: true,
        version: "1",
        resource: "",
        field: "",
        method: "",
        path: "",
        permission: "",
        description: "",
        evidence: "",
      };
  const services = choice(a.services);
  const summary = el("div", { class: "dependency-summary", role: "status" });
  const owner = el("div", { class: "dependency-pair" });
  const review = dependencyReview(a, previous?.id);
  let error;
  const external = input(draft.to.startsWith("external:") ? draft.to.slice(9) : "", {
    placeholder: "Provider ID",
  });
  const outside = label("External provider ID", external);
  outside.hidden = !draft.to.startsWith("external:");
  const display = (id) => services[id] || id || "…";
  function describe() {
    const { versions, cycle, error: problem } = review(draft);
    // The shared custom pickers update their value without a native input event.
    if (error?.textContent) error.textContent = problem || "";
    const names = [draft.from, draft.to, ...cycle.map(e => e.to)].map(display);
    const route = names.length > 8
      ? [...names.slice(0, 4), "…", ...names.slice(-3)].join(" → ")
      : names.join(" → ");
    const pending = !draft.from || !draft.to || draft.to === "external:";
    const sentence = pending ? "Choose both services to review the connection."
      : problem ? display(draft.from) + " → " + display(draft.to)
      : [display(draft.from), flowText(draft), display(draft.to)].join(" ") +
        (draft.kind !== "event" && draft.contract ? " · " + draft.contract : "") +
        (!draft.contract ? " · Unresolved" : draft.proposal ? " · Proposed" : " · Declared");
    summary.replaceChildren(el("strong", {}, sentence));
    if (versions.length) summary.append(versionNotice(versions, display));
    if (cycle.length) summary.append(el("div", { class:"dependency-notice" },
      el("strong", {}, icon("attention"), "Possible cycle"),
      el("p", {}, route), el("p", {}, "Review retry limits and service ownership.")));
  }
  function mapping() {
    const choices = a.resources.filter((m) => m.service === a.services.find((s) => s.id === draft.to)?.name);
    const resource = choices.find((r) => r.id === draft.resource);
    owner.hidden = !choices.length;
    owner.replaceChildren(
      label(
        "Provider module",
        picker(
          "Provider module",
          { "": "No mapping", ...Object.fromEntries(choices.map((m) => [m.id, m.name])) },
          draft.resource,
          (v) => {
            if (draft.resource === v) return;
            draft.resource = v;
            draft.field = "";
            mapping();
            describe();
            owner.querySelector(".picker").focus({preventScroll:true});
          },
        ),
      ),
    );
    if (resource)
      owner.append(
        label(
          "Mapped field",
          picker(
            "Mapped field",
            {
              "": "No field",
              ...Object.fromEntries(Object.entries(resource.fields).map(([k, v]) => [v, k])),
            },
            draft.field,
            (v) => { draft.field = v; describe(); },
          ),
        ),
      );
  }
  mapping();
  describe();
  external.oninput = () => {
    draft.to = "external:" + external.value;
    describe();
  };
  const [caller, kind, provider] = [
    label(
      "Source",
      picker("Source", { "": "Choose caller", ...services }, draft.from, (v) => {
        draft.from = v;
        describe();
      }),
    ),
    label(
      "Relationship type",
      picker("Relationship type", relationKinds, draft.kind, (v) => {
        draft.kind = v;
        describe();
      }),
    ),
    label(
      "Target",
      picker(
        "Target",
        { "": "Choose provider", ...services, external: "External provider" },
        outside.hidden ? draft.to : "external",
        (v) => {
          outside.hidden = v !== "external";
          const next = outside.hidden ? v : "external:" + external.value;
          if (draft.to === next) return;
          draft.to = next;
          draft.resource = draft.field = "";
          mapping();
          describe();
        },
      ),
    ),
  ];
  const controls = {};
  for (const [k, title] of [
    ["contract", "Contract or topic"],
    ["version", "Version"],
    ["method", "HTTP method"],
    ["path", "Operation path"],
    ["permission", "Authorization requirement"],
    ["evidence", "Evidence reference"],
    ["description", "Description"],
  ]) {
    const box = k === "description"
      ? el("textarea", { maxlength: 512, rows: 2 }, draft[k])
      : input(draft[k], { maxlength: 160 });
    box.oninput = () => {
      draft[k] = box.value.trim();
      describe();
    };
    controls[k] = label(title, box);
  }
  function safeguard(key, title) {
    return label(title, picker(title, safeguards[key], draft.safeguards?.[key] ?? "unknown", value => {
      const policy = draft.safeguards ?? { authentication:"unknown", failure:"unknown", access:"unknown" };
      policy[key] = value;
      if (Object.values(policy).every(v => v === "unknown")) delete draft.safeguards;
      else draft.safeguards = policy;
      describe();
    }));
  }
  const pair = (...items) => el("div", { class:"dependency-pair" }, ...items);
  error = graphForm(
    previous ? "Edit dependency" : "Connect services",
    "Save to draft",
    [
      pair(caller, provider),
      outside,
      summary,
      pair(kind, controls.contract),
      pair(controls.version, checkbox("Proposed contract", draft.proposal, (v) => {
        draft.proposal = v;
        describe();
      }, true)),
      pair(controls.method, controls.path),
      owner,
      pair(controls.permission, controls.evidence),
      pair(safeguard("authentication","Authentication"), safeguard("failure","On failure")),
      safeguard("access","Data access"),
      controls.description,
      el(
        "p",
        {class:"dependency-scope"},
        "Only project.kimepop.json changes. No client, permission, foreign key or runtime call is created.",
      ),
    ],
    () => {
      const issue = review(draft).error;
      if (issue) throw Error(issue);
      const next = structuredClone(a);
      next.relations ??= [];
      if (previous) next.relations[next.relations.findIndex((e) => e.id === previous.id)] = draft;
      else next.relations.push(draft);
      update(next, draft.from, draft.id);
    },
    {dependency:true},
  );
}


// Project coordinates are portable. Camera, card widths, selection, pins and
// external provider placement stay local to this browser.
function architectureLayout(ctx,nodes,selection,filter){
 const {a,signal}=ctx;
 const key=JSON.stringify(a.services.map(s=>[s.id,s.x,s.y]).sort(([a],[b])=>a.localeCompare(b)));
 const custom=a.services.some((s,i)=>{const origin=position(i);return s.x!==origin.x||s.y!==origin.y});
 const boxes={};
 if(custom){
   const last=Math.max(...a.services.map(s=>s.x));
   let next=0;
   for(const n of nodes)boxes[n.id]={...(n.external?{x:last+380,y:36+195*next++}:{x:n.x,y:n.y}),w:268,h:150};
 }
 function onClose(d){
   const close=()=>d.close();
   signal.addEventListener("abort",close,{once:true});
   d.addEventListener("close",()=>signal.removeEventListener("abort",close),{once:true});
 }
 function store(visible){
   const next=new Map(visible.filter(n=>!n.external).map(n=>[n.id,{x:n.card.offsetLeft,y:n.card.offsetTop}]));
   // Personal layouts can cross the origin. Project files use nonnegative
   // integer coordinates. Translate the visible set together on review.
   const points=[...next.values()];
   const dx = -Math.min(0,...points.map(p=>p.x));
   const dy = -Math.min(0,...points.map(p=>p.y));
   for (const p of points) {
     p.x += dx;
     p.y += dy;
   }
   const moves=[];
   const services=a.services.map(s=>{
     const point=next.get(s.id);
     if(!point||point.x===s.x&&point.y===s.y)return s;
     moves.push(s.label);
     return {...s,...point};
   });
   if(!moves.length){
     const d=modal("Project layout",el("p",{class:"body"},"The visible service positions match the project. Card sizes stay in this browser."));
     onClose(d);
     d.append(el("footer",{},button("Done",null,()=>d.close())));
     return;
   }
   const error=el("p",{role:"alert"});
   const suffix=moves.length===1?"":"s";
   const d=modal("Save project layout",el("div",{class:"body"},
     el("strong",{},moves.length+" service position"+suffix),
     el("p",{},moves.join(", ")),
     dx || dy ? el("p",{},"Shift the visible services " + dx + " px right and " + dy +
       " px down so their coordinates start at zero. Their spacing stays the same.") : null,
     el("p",{},"Save to the project draft. Card sizes, zoom, filters and hidden services stay unchanged. "+
       (ctx.save?"Choose Review architecture to update source.":ctx.evidence?"Choose Review changes to update source.":"Use Save design to export these positions.")),
     error));
   onClose(d);
   const cancel=button("Cancel",null,()=>d.close());
   d.append(el("footer",{},cancel,button("Save "+moves.length+" position"+suffix,null,()=>{
     try{
       ctx.update({...a,services},...selection());
       d.close();
     }catch(e){error.textContent=e.message}
   },"primary")));
   cancel.focus();
 }
 async function exportView(){
   try{
     const {snapshot,exportDiagram}=await import("./architecture-export.mjs");
     if(signal.aborted)return;
     const {shown,total}=filter();
     exportDiagram(ctx,snapshot(a.project,nodes,shown),total);
   }catch(e){
      if(!signal.aborted)onClose(modal("Export unavailable",el("p",{class:"body",role:"alert"},e.message)));
   }
 }
 return {key,custom,boxes,store:ctx.readOnly?null:store,export:exportView};
}

export function renderArchitecture(ctx) {
  const { root, a, services, modules, update, signal, open, history: timeline } = ctx;
  const g = topology(a);
  const nodes = a.services.map((s) => ({ ...s, ...services.find((m) => m.name === s.name) }));
  for (const id of new Set(g.edges.map((e) => e.to)))
    if (id.startsWith("external:"))
      nodes.push({ id, label: id.slice(9), name: id, external: true, domains: [], owns: [] });
  const byId = new Map(nodes.map((n) => [n.id, n])),
    edges = new Map(g.edges.map((e) => [e.id, e]));
  const text = (id) => byId.get(id)?.label || "Unknown endpoint";
  const resources = new Map(a.resources.map((m) => [m.id, m]));
  const q = new URLSearchParams(location.search);
  const selectedKeys = ["node", "edge", "resource", "property", "projectId", "catalogue", "lens", "deliveries"];
  const catalogue = q.get("catalogue");
  const lens = q.get("lens") || "project";
  const bad =
    selectedKeys.some((k) => q.getAll(k).length > 1 || (q.has(k) && !q.get(k))) ||
    (q.has("projectId") && q.get("projectId") !== a.project.id) ||
    q.has("module") ||
    q.has("owner");
  let node = q.get("node") || "",
    edge = q.get("edge") || "",
    selectedResource = q.get("resource"),
    field = q.get("property");
  const mode = ctx.mode || "architecture";
  const hasWorkflow = resource => !ctx.readOnly && resource && !resource.archived &&
    !byId.get(node)?.archived && modules.some(m =>
      m.name === resource.name && (m.service || services[0]?.name) === resource.service && m.statuses?.length > 1);
  const deliveries = q.has("deliveries");
  const invalid =
    bad ||
    (deliveries && (q.get("deliveries") !== "transitions" || mode !== "architecture" ||
      [...q.keys()].some(key => !["view","map","service","projectId","node","resource","deliveries"].includes(key)
        || q.getAll(key).length !== 1 || !q.get(key)) ||
      (q.get("view") === "workspace" ? q.get("map") !== "architecture" : q.has("map")) ||
      !q.has("projectId") || !node || edge || field || catalogue || q.has("lens") ||
      !hasWorkflow(resources.get(selectedResource)))) ||
    (q.has("lens") && (catalogue || mode !== "architecture" || !Object.hasOwn(perspectives?.mapViews || {}, lens))) ||
    (catalogue &&
      (mode !== "architecture" ||
        node ||
        edge ||
        selectedResource ||
        field ||
        !["services", "requirements", "implementations", "documentation"].includes(catalogue))) ||
    (node && !byId.has(node)) ||
    (edge && !edges.has(edge)) ||
    (node && edge && ![edges.get(edge).from, edges.get(edge).to].includes(node)) ||
    (edge && selectedResource && edges.get(edge).resource !== selectedResource) ||
    (edge && field && edges.get(edge).field !== field && !edges.get(edge).mapped?.includes(field)) ||
    (selectedResource &&
      (!resources.has(selectedResource) ||
        resources.get(selectedResource).service !== byId.get(node)?.name)) ||
    (field && (!selectedResource || !Object.values(resources.get(selectedResource).fields).includes(field)));
  const route = (mode, id = "", relation = "", resource = "", property = "") =>
    ctx.route(mode, { projectId: a.project.id, node: id, edge: relation, resource, property,
      lens: !invalid && mode==="architecture" && lens!=="project" ? lens : "" });
  if (invalid) {
    root.append(
      workflowState(
        "error",
        "Selection unavailable",
        "The link is missing, conflicting or no longer available. Open the project map to choose a service or contract.",
        [button("Open project map", null, () => route("architecture"), "primary")],
      ),
    );
    return;
  }
  if (!node && edge) node = mode === "impact" ? edges.get(edge).to : edges.get(edge).from;
  const showCatalogue = (tab = "services") =>
    ctx.route("architecture", { projectId: a.project.id, catalogue: tab });
  async function library(id) {
    try {
      const lib = await import("./project-catalogue.js");
      if (signal.aborted) return;
      if (id) lib.editService(ctx, id);
      else lib.projectCatalogue(ctx, catalogue, showCatalogue);
    } catch {
      if (!signal.aborted)
        root.append(
          workflowState(
            "error",
            "Project catalogue unavailable",
            "Save your design and restart the local builder to load the catalogue.",
            [button("Open project map", null, () => route("architecture"))],
          ),
        );
    }
  }
  if (catalogue) return library();
  const title = el("div", { class: "graph-title" });
  const group = el("div", { class: "graph-actions" });
  const shell = el("section", { class: "architecture-stage" });
  root.append(shell);
  const pick = (id, relation = "", resource = "") =>
    route(mode === "impact" && !relation ? "impact" : "architecture", id, relation, resource);
  function revealOnEntry(id, resource = "") {
    // Reuse the draft for an exact module hit. Service-only navigation
    // preserves the original overview and camera until its destination mounts.
    if (signal.aborted) return;
    if (mode === "architecture" && lens === "project" && !edge && !field &&
        byId.has(id) && !byId.get(id).external &&
        resource && resources.get(resource)?.service === byId.get(id).name &&
        ctx.selectOnMap?.(id, resource)) {
      inspectOwner(id, resource);
      return true;
    }
    pick(id, "", resource);
    if (new URLSearchParams(location.search).get("node") === id)
      history.replaceState({ ...history.state, revealMapNode: id }, "");
  }
  const details = button("Project details", "pen", () => {
    const name = input(a.project.name, { maxlength: 120 }),
      version = input(a.project.version),
      description = el("textarea", { class: "project-description", maxlength: 2000, rows: 3 });
    description.value = a.project.description;
    let profile = a.project.profile;
    graphForm(
      "Project details",
      "Save details",
      [
        label("Project name", name),
        label("Release version", version),
        label(
          "Project profile",
          picker("Project profile", profiles, profile, (v) => (profile = v)),
        ),
        label("Description", description),
        el("small", {}, "Profiles describe the design. Service runtimes and databases stay unchanged."),
      ],
      () => {
        update(
          {
            ...a,
            project: {
              ...a.project,
              name: name.value.trim(),
              version: version.value.trim(),
              description: description.value.trim(),
              profile,
            },
          },
          node,
          edge,
        );
      },
    );
  });
  const edit = (from, to, prev) =>
    !ctx.readOnly &&
    relationEditor(
      {
        ...ctx,
        update: (next, id, edgeId) => {
          validateArchitecture(next, services, modules);
          update(next, id, edgeId);
        },
      },
      from,
      to,
      prev,
    );
  const studio = async (mode, item) => {
    try {
      const { integrations } = await import("./service-map.js");
      if (mode === "transitions" && item?.id !== selectedResource) return;
      if (!signal.aborted) integrations(ctx, mode, node, item);
    } catch {
      if (!signal.aborted)
        modal(
          "Integrations",
          el(
            "p",
            { class: "body", role: "alert" },
            "The integration editor could not load. Save the design and restart the local builder.",
          ),
        );
    }
  };
  const integrationList = button("Integrations", "workflow", () => studio("list"));
  group.append(
    details,
    button("Project catalogue", "grid", () => showCatalogue()),
    integrationList,
  );
  if (!ctx.readOnly && ctx.createService && mode === "architecture") {
    const create = button("Create service", "plus", ctx.createService);
    create.dataset.returnKey = "map-create-service";
    group.append(create);
  }
  group.append(button("Connect services", "url", () => edit(node && !byId.get(node)?.external ? node : ""), "primary"));
  if (ctx.readOnly)
    group.replaceChildren(
      button("Project catalogue", "grid", () => showCatalogue()),
      el("small", {}, "Service source · Open the workspace root to edit contracts."),
    );
  const historyButtons = new Map();
  if (timeline)
    for (const [name, step] of [
      ["Undo", -1],
      ["Redo", 1],
    ]) {
      const control = action(name, name.toLowerCase(), () => {
        if (camera.canMoveInHistory(step)) camera.moveInHistory(step);
        else ctx.travel(step);
      });
      historyButtons.set(step,control);
      control.disabled = !timeline.allowed(step);
      group.append(control);
    }
  if (ctx.save) group.append(button("Review architecture", "save", ctx.save));
  for (const control of group.querySelectorAll("button")) control.title = control.getAttribute("aria-label");
  title.append(
    el(
      "strong",
      {},
      el("span", {class:"graph-name"}, a.project.name),
      el("small", {}, services.length + (services.length === 1 ? " service" : " services") + " · " +
        a.resources.length + (a.resources.length === 1 ? " module" : " modules")),
    ),
    group,
  );
  shell.append(title);
  const board = el("div", { class: "arch-board" });
  const side = el("div", {
    class: "arch-side",
    role: "complementary",
    "aria-label": "Architecture inspector",
  });
  const work = el("div", { class: "arch-work" });
  const main = el("div", { class: "arch-main" }, board);
  shell.append(work);
  work.append(main, side);
  const note = (txt) => el("p", { class: "arch-note" }, txt);
  const row = (title, fn) => button(title, null, fn, "plain arch-row");
  const desc = (e) =>
    text(e.from) +
    " → " +
    (e.kind === "event" ? (e.contract || "?") + " → " : "") +
    text(e.to) +
    " · " +
    relationKinds[e.kind] +
    " · " +
    (e.kind === "event" ? "" : (e.contract || "Missing contract") + " · ") +
    e.status;
  const direction = el("div", { class: "graph-actions" });
  const list = el("div", { class: "arch-list" });
  const domainPanel = el("section", { hidden: true, role: "region" });
  const showDomain = perspectives?.domainInspector?.(ctx, domainPanel);
  const status = el("p", { class: "arch-note", role: "status" });
  const inspectionKey = () => JSON.stringify([mode, node, edge, selectedResource, field, lens]);
  let positionKey = inspectionKey();
  const previous = history.state?.graph?.project === a.project.id ? history.state.graph : {};
  let pages = previous.positionKey === positionKey ? { ...previous.pages } : {};
  // A collapsed inspector belongs to the inspected object. A newly selected
  // service or contract should always expose its details.
  side.hidden = previous.positionKey === positionKey && previous.inspectorHidden === true;
  let sideTop = !previous.positionKey || previous.positionKey === positionKey ? previous.scroll || 0 : 0;
  const contract = edges.get(edge);
  // An unresolved contract must stop here, even if its proposed mapping
  // happens to name a field used by an independent, declared operation.
  const exactEdge = contract?.to === node &&
    (!field || ["Unresolved", "Proposed", "Disabled"].includes(contract.status));
  const target = exactEdge ? { edge } : selectedResource ? { resource: selectedResource, id: field } : undefined;
  const trace = mode === "impact" && node ? g.trace(node, target) : null;
  const impactLinks = new Set(trace?.links);
  const traceServices = trace && new Set([node, ...trace.changes.map(item => item.id)]);
  let priorViewport = trace?.links.length && previous.positionKey === positionKey ? previous.priorViewport : null;
  const mapControls = el("div", { class: "impact-controls" });
  const mapHint = el("p", { class: "arch-note", role: "status" });
  const filtered = button("Map filters", null, () => {
    if (!priorViewport) return;
    const prior = priorViewport;
    priorViewport = null;
    filterAll(true);
    camera.restoreViewport(prior);
  });
  const isolated = button("Impact only", null, () => {
    priorViewport ||= camera.viewport();
    filterAll(true);
    camera.fit();
  });
  if (impactLinks.size)
    mapControls.append(
      responsiveChoices(el("div", { class:"catalogue-choices impact-lens", role:"group", "aria-label":"Map scope" }, filtered, isolated)),
      mapHint,
    );
  const folded = new Set(previous.folded || []);
  const perspective = mode === "architecture" ? perspectives?.mapPerspective({
    ctx, lens, nodes, selected:node, folded, inspect:studio, filter:()=>filterAll(),
    choose(value){
      if (value === lens) return;
      ctx.route("architecture", {projectId:a.project.id, lens:value === "project" ? "" : value, node});
      history.replaceState({...history.state, focusView:true},"");
    },
  }) : null;
  let visibleRows=Number.isSafeInteger(previous.visibleRows)?Math.max(50,previous.visibleRows):50;
  let filter = previous.filter || "",
    kind = previous.kind || "",
    state = previous.status || "",
    scope = previous.scope || "all",
    domain = nodes.some((n) => n.domains.includes(previous.domain)) ? previous.domain : "",
    includeExternal = previous.includeExternal !== false;
  const persist = (scroll = side.hidden ? sideTop : side.scrollTop) =>
    !signal.aborted && history.replaceState(
      {
        ...history.state,
        graph: {
          project: a.project.id,
          positionKey,
          priorViewport,
          pages,
          filter,
          kind,
          status: state,
          scope,
          domain,
          includeExternal,
          visibleRows,
          inspectorHidden: side.hidden,
          scroll,
          expanded: [...expanded],
          folded: [...folded],
        },
      },
      "",
    );
  const expanded = new Set(previous.expanded || []);
  const filterBox = input(filter, {
    type: "search",
    "aria-label": "Filter relationships",
    placeholder: "Find a relationship",
    maxlength: 180,
  });
  const count = el("p", { class: "arch-note", role: "status" });
  const lookup = el("div", { class: "arch-actions" });
  const reset = () => {
    if (lens !== "project") {
      history.replaceState({ ...history.state, graph: {} }, "");
      ctx.route("architecture", {projectId:a.project.id, node});
      return;
    }
    // Clearing the filters belongs to this map. Keep the user's selection,
    // camera, open cards and undo history alive.
    filter = filterBox.value = kind = state = domain = "";
    scope = "all";
    includeExternal = true;
    priorViewport = null;
    renderFilters();
    filterAll();
    filterBox.focus({ preventScroll: true });
  };
  const renderFilters = () => {
    lookup.replaceChildren(
      filterBox,
      picker("Kind", { "": "All types", ...relationKinds }, kind, (v) => {
        kind = v;
        filterAll();
      }),
      picker(
        "Evidence",
        { "": "All evidence", ...Object.fromEntries(g.edges.map((e) => [e.status, e.status])) },
        state,
        (v) => {
          state = v;
          filterAll();
        },
      ),
      picker(
        "Domain",
        { "": "All domains", ...Object.fromEntries(nodes.flatMap((n) => n.domains).map((k) => [k, k])) },
        domain,
        (v) => {
          domain = v;
          filterAll();
          // An owner without a documented call can be anywhere on the board.
          // Reframe the selection without changing any saved card positions.
          camera.fit();
        },
      ),
      picker(
        "Explore",
        {
          all: "All services",
          in: "Inbound",
          out: "Outbound",
          both: "One hop",
          up: "All callers",
          down: "All providers",
          isolate: "Isolate",
        },
        scope,
        (v) => {
          scope = v;
          filterAll();
        },
      ),
      checkbox(
        "External",
        includeExternal,
        (v) => {
          includeExternal = v;
          filterAll();
        },
        true,
      ),
      button("Clear filters", null, reset),
    );
  };
  renderFilters();
  let shown = g.edges;
  const captions = new Map();
  function filterAll(restore=false, scroll) {
    if(!restore)visibleRows=50;
    const query=filter.toLowerCase();
    const focus = new Set([node]);
    if (scope === "up" || scope === "down")
      for (const n of g.walk(node, scope === "up" ? "in" : "out")) focus.add(n.id);
    shown = priorViewport ? trace.links : g.edges.filter((e) => {
      if (
        (perspective && !perspective.accepts(e)) ||
        (kind && kind !== e.kind) ||
        (state && state !== e.status) ||
        (!includeExternal && byId.get(e.to).external)
      )
        return false;
      if (domain && ![e.from, e.to].some((id) => byId.get(id).domains.includes(domain))) return false;
      if (node && scope !== "all") {
        if (
          (scope === "in" && e.to !== node) ||
          (scope === "out" && e.from !== node) ||
          (scope === "both" && e.to !== node && e.from !== node) ||
          scope === "isolate"
        )
          return false;
        if (["up", "down"].includes(scope) && (!focus.has(e.from) || !focus.has(e.to))) return false;
      }
      if (!query) return true;
      if (!captions.has(e)) captions.set(e, desc(e).toLowerCase());
      return captions.get(e).includes(query);
    });
    // Do not materialize all endpoints a second time on the unfiltered map.
    const scoped = perspective?.selectedOnly || (node && scope !== "all") || kind || state || filter || domain;
    const keep = !priorViewport && scoped ? new Set([node]) : null;
    // Domain membership is declared by the service itself. Relationship-only
    // views and explicit link filters still require an actual matching link.
    const showOwners = keep && domain && !perspective?.selectedOnly && (!node || scope === "all") &&
      !kind && !state && !filter;
    if (showOwners) for (const n of nodes) if (n.domains.includes(domain)) keep.add(n.id);
    if (keep) for (const e of shown) {
      keep.add(e.from);
      keep.add(e.to);
    }
    for (const n of nodes)
      n.card.hidden = priorViewport ? !traceServices.has(n.id) :
        (perspective && perspective.hidden(n)) ||
        (!includeExternal && n.external) ||
        (keep && !keep.has(n.id));
    camera.reconcileVisible();
    const included = shown.length === g.edges.length ? null : new Set(shown);
    if (impactLinks.size) {
      const hidden = included ? trace.links.filter(e => !included.has(e)).length : 0;
      lookup.hidden = !!priorViewport;
      filtered.setAttribute("aria-pressed", String(!priorViewport));
      isolated.setAttribute("aria-pressed", String(!!priorViewport));
      mapHint.textContent = priorViewport ? "Showing only shortest paths to this provider." :
        hidden ? hidden + " of " + impactLinks.size + " impact links hidden by filters." : "";
    }
    const members = showOwners ? nodes.filter((n) => !n.card.hidden && n.domains.includes(domain)) : [];
    const owners = members.length;
    showDomain?.(showOwners ? domain : "", members, pages, persist);
    count.textContent =
      (showOwners ? owners + (owners === 1 ? " domain service · " : " domain services · ") : "") +
      shown.length +
      " of " +
      g.edges.length +
      " relationships" +
      (node
        ? " · " +
          (included ? g.edges.filter((e) => (e.from === node || e.to === node) && !included.has(e)).length : 0) +
          " hidden here"
        : "");
    list.replaceChildren();
    function reveal(start){
      const end=Math.min(visibleRows,shown.length);
      const first=list.childElementCount;
      for(const e of shown.slice(start,end)){
        const entry=row(desc(e),()=>pick(e.from,e.id));
        entry.dataset.returnKey="architecture-edge-"+e.id;
        list.append(entry);
      }
      if(end<shown.length){
        const more=button("Show more relationships","down",()=>{
          more.remove();
          visibleRows+=50;
          reveal(end);
          persist();
        });
        more.setAttribute("aria-description",end+" of "+shown.length+" displayed");
        list.append(more);
      }
      if(start)list.children[first]?.focus({preventScroll:true});
    }
    reveal(0);
    if (!shown.length && lens === "traffic")
      list.append(note("Only reported attempts appear on this map. Refresh traffic for the latest counters."));
    else if (!shown.length)
      list.append(
        g.edges.length
          ? workflowState(
              "empty",
              "No matching relationships",
              "Try a different service, type or evidence filter.",
              [button("Show all relationships", null, reset)],
            )
          : workflowState(
              "empty",
              "No relationships documented",
              ctx.readOnly
                ? "Runtime traffic is unknown."
                : "Runtime traffic is unknown. Add a declaration when you have a contract.",
              ctx.readOnly ? [] : [button("Add dependency", "plus", () => edit(""))],
            ),
      );
    persist(scroll);
    if (!restore) requestAnimationFrame(() => camera.refresh());
  }
  filterBox.oninput = () => {
    filter = filterBox.value.trim();
    filterAll();
  };
  const layer = svg("svg", { class: "arch-links", "aria-hidden": "true" });
  board.append(layer);
  const linkButtons = el("div", { class: "arch-badges" });
  board.append(linkButtons);
  // Route in screen pixels, including the arrow, so its endpoints remain
  // attached at any scale. Full and incremental redraws share this geometry.
  function servicePath(a, b, z) {
    const same = Math.abs(a.x - b.x) < 2;
    const right = a.x < b.x || (same && a.y < b.y);
    const x = right ? a.x + a.width : a.x,
      y = a.y + a.height * 0.36;
    const enterRight = same ? right : !right;
    const u = enterRight ? b.x + b.width : b.x,
      v = b.y + b.height * 0.64;
    const mid = x + (right ? 1 : -1) * (same ? 18 : 27) * z;
    const end = u + ((right && !same) || (!right && same) ? -1 : 1) * 18 * z;
    const corridor = Math.min(a.y, b.y) - 24 * z;
    const gap = right ? u - x : x - u;
    // Two cards can touch or deliberately overlap. Leave a visible segment
    // above the pair when there is no longer a corridor between their sides.
    const direct = same ? Math.abs(y - v) < 300 * z : gap >= 48 * z && gap < 110 * z;
    const d =
      "M" + x + " " + y + " H" + mid + (direct ? "" : " V" + corridor + " H" + end) + " V" + v + " H" + u;
    const wing = u + ((direct ? mid : end) > u ? 7 : -7);
    return { path: d, arrow: "M"+wing+" "+(v-5)+"L"+u+" "+v+"L"+wing+" "+(v+5), mid, y, v, end, corridor, direct };
  }
  function updateRoutes(incident, changed, rects, z) {
    const paths = new Set(), dirty = new Set();
    for (const id of changed) {
      for (const route of incident.get(id) || []) paths.add(route);
    }
    for (const { from, to, path, arrow } of paths) {
      const next = servicePath(rects.get(from), rects.get(to), z);
      path.batch.parts[path.index] = next.path;
      arrow.batch.parts[arrow.index] = next.arrow;
      dirty.add(path.batch);
      dirty.add(arrow.batch);
    }
    for (const batch of dirty) batch.line.setAttribute("d", batch.parts.join(" "));
  }
  let lastDrawing;
  function draw(r, boxes) {
    if (!board.isConnected || !r.width) return;
    const z = r.width / board.offsetWidth;
    const previous = lastDrawing?.shown === shown && lastDrawing.node === node ? lastDrawing : null;
    const rects = new Map(boxes.map(box => [box.id, box]));
    const unit = parseFloat(getComputedStyle(document.documentElement).fontSize);
    // Overview routes have no floating labels to pack. Recompute just the
    // adjacent segments when a card moves. A filter, scale or membership
    // change can alter every route and requires a fresh index.
    if (previous?.z === z && previous.unit === unit && previous.width === r.width && previous.height === r.height &&
        boxes.length === previous.boxes.length && boxes.every((b, i) => b.id === previous.boxes[i].id)) {
      const changed = [];
      boxes.forEach((box, i) => {
        const prev = previous.boxes[i];
        if (box.x !== prev.x || box.y !== prev.y || box.width !== prev.width || box.height !== prev.height)
          changed.push(box.id);
      });
      if (!changed.length) return;
      if (previous.incident) {
        updateRoutes(previous.incident, changed, rects, z);
        previous.boxes = boxes;
        return;
      }
    }
    const focused = linkButtons.contains(document.activeElement) ? document.activeElement.dataset.edgeId : null;
    layer.setAttribute("viewBox", "0 0 " + r.width + " " + r.height);
    const bundled = previous?.bundled || new Map();
    if (!previous) for (const e of shown) {
      const pair = e.from + "/" + e.to;
      if (!bundled.has(pair)) bundled.set(pair, []);
      bundled.get(pair).push(e);
    }
    // The inspector retains every contract. Batch equally styled subpaths to
    // avoid mounting thousands of SVG elements and off-screen action buttons.
    const batches = new Map(), buttons = [], targets = new Map();
    const dense = bundled.size>160;
    const occupied = [...boxes];
    const font = Math.max(0.68 * unit * z, 10);
    const minimum = Math.max(25, 25 * z);
    const height = Math.max(minimum, 1.2 * font + 8 * z);
    const left = -board.offsetLeft * z, top = -board.offsetTop * z;
    function labelSlot(text, {mid, y, v, end, direct, corridor}) {
      // Reserve a full hit target at the current text and canvas scales.
      // Look along the actual route, so a displaced label still touches it.
      const width = Math.max(minimum, text.length * 0.85 * font + 12 * z);
      const test = (cx, cy) => {
        const x = cx - width / 2, y = cy - height / 2;
        if (x < left || y < top || x + width > r.width || y + height > r.height) return;
        if (occupied.some(b => x + width + 3 > b.x && x < b.x + b.width + 3 &&
            y + height + 3 > b.y && y < b.y + b.height + 3)) return;
        occupied.push({x, y, width, height});
        return {x: cx / z, y: cy / z};
      };
      const vertical = (x, from, to) => {
        const distance = to - from, step = Math.sign(distance) * (height + 5);
        for (let i = 0; i <= 6 && Math.abs(i * step) <= Math.abs(distance); i++) {
          const cy = from + step * i;
          const found = test(x, cy) || test(x + width / 4, cy) || test(x - width / 4, cy);
          if (found) return found;
        }
      };
      if (direct) return vertical(mid, y, v) || vertical(mid, v, y);
      const found = vertical(mid, y, corridor) || vertical(end, v, corridor);
      if (found) return found;
      for (const part of [0.5, 0.25, 0.75, 0, 1]) {
        const found = test(mid + (end - mid) * part, corridor);
        if (found) return found;
      }
    }
    const incident = dense && !node && !edge && !trace ? new Map() : null;
    function stroke(style, d) {
      if (!batches.has(style)) batches.set(style, []);
      const chunks = batches.get(style);
      if (!chunks.length || chunks.at(-1).parts.length === 128) chunks.push({ parts: [] });
      const batch = chunks.at(-1);
      const index = batch.parts.push(d) - 1;
      if (incident) return { batch, index };
    }
    for (const relations of bundled.values()) {
      const e = relations[0],
        a = rects.get(e.from),
        b = rects.get(e.to);
      if (!a || !b) continue;
      const route = servicePath(a, b, z);
      const { path, arrow } = route;
      const active=relations.some((row)=>row.id===edge || impactLinks.has(row));
      const connected=trace ? active : !node || e.from===node || e.to===node;
      const style=active?"active":!connected?"muted":relations.length>1?"parallel":
        ["Proposed","Unresolved","Disabled"].includes(e.status)?"proposed":"kind-"+e.kind;
      const body = stroke(style, path);
      const tip = stroke(active ? style : connected ? "arrow" : "muted", arrow);
      if (incident) {
        const route = { from: e.from, to: e.to, path: body, arrow: tip };
        for (const id of [e.from, e.to]) {
          if (!incident.has(id)) incident.set(id, []);
          incident.get(id).push(route);
        }
      }
      if(dense&&!active&&(!node||!connected))continue;
      let chip = previous?.targets.get(e.id);
      if (!chip) {
        chip = button(
          desc(e),
          null,
          () => {
            if (relations.length === 1) return pick(e.from, e.id);
            const d = modal(
              "Parallel contracts",
              el(
                "div",
                { class: "body" },
                ...relations.map((r) =>
                  row(desc(r), () => {
                    d.close();
                    pick(r.from, r.id);
                  }),
                ),
              ),
            );
          },
          "arch-chip",
        );
        chip.querySelector("span").textContent =
          relations.length > 1
            ? "×" + relations.length
            : e.kind === "event"
              ? "Evt"
              : e.kind === "identifier"
                ? "ID"
                : e.kind.toUpperCase().slice(0, 4);
        chip.dataset.edgeId=e.id;
        chip.setAttribute("aria-label",chip.textContent+" · "+desc(e));
      }
      // Keep the same button while dragging. If a card covers the whole
      // route, its contract is still available in the relationship list.
      const slot = labelSlot(chip.textContent, route);
      chip.hidden = !slot;
      if (slot) {
        chip.style.left = slot.x + "px";
        chip.style.top = slot.y + "px";
      }
      targets.set(e.id,chip);
      buttons.push(chip);
    }
    const lines=[];
    const priority=key=>key==="active"?2:key==="muted"?0:1;
    for(const [style,chunks] of [...batches].sort(([a],[b])=>priority(a)-priority(b))){
      for (const chunk of chunks) {
        const data = chunk.parts.join(" ");
        const line = previous?.lines[lines.length] || svg("path",{});
        chunk.line = line;
        if (line.getAttribute("class")!==style) line.setAttribute("class",style);
        if (line.getAttribute("d")!==data) line.setAttribute("d",data);
        lines.push(line);
      }
    }
    layer.classList.toggle("dense",dense);
    // Keep existing paths and hit targets alive during a move. A changed
    // filter may replace the set of contracts and their click handlers.
    if (!previous || previous.lines.length!==lines.length) layer.replaceChildren(...lines);
    if (!previous || previous.targets.size!==targets.size || buttons.some((b,i)=>b!==linkButtons.children[i])) {
      linkButtons.replaceChildren(...buttons);
    }
    lastDrawing = { shown, node, z, unit, width:r.width, height:r.height, boxes, bundled, targets, lines, incident };
    if (focused) buttons.find(button => button.dataset.edgeId === focused)?.focus({preventScroll:true});
  }
  const connected = traceServices || new Set(
    g.edges.filter((e) => e.to === node || e.from === node).flatMap((e) => [e.from, e.to]),
  );
  const refreshCards = new Map();
  let moduleHit = mode === "architecture" && !edge ? resources.get(selectedResource) : null;
  function moduleAction(n, onCard = false) {
    const hit = moduleHit;
    const key = (onCard ? "map-card-" : "map-module-") + hit.id;
    const inspect = button("Open module " + hit.name, "cube", () => {
      // A pointer click need not focus the button. Record the same return
      // target for the draft's history as for the source workspace.
      inspect.focus({ preventScroll: true });
      open(n, hit.name, "module", undefined, key);
    }, "plain arch-row");
    inspect.dataset.returnKey = key;
    if (onCard) {
      inspect.classList.add("arch-hit");
      const label = inspect.querySelector("span");
      label.replaceChildren();
      hit.name.split("/").forEach((part, index) => {
        if (index) label.append("/", el("wbr"));
        label.append(part);
      });
      inspect.append(icon("arrow"));
    }
    return inspect;
  }
  for (const n of nodes) {
    const inbound = g.inbound.get(n.id) || [],
      outbound = g.outbound.get(n.id) || [];
    const select = button("Select " + n.label, "server", () => {
      if (board.classList.contains("map-distant")) revealOnEntry(n.id);
      else pick(n.id);
    }, "plain arch-select");
    select.querySelector("span").textContent = n.label;
    select.dataset.returnKey = n.id;
    const card = (n.card = el("article", {
      class: "arch-node" + (node === n.id ? " current" : node && !connected.has(n.id) ? " muted" : ""),
      "aria-label": n.label,
    }));
    const grab = action("Move " + n.label, "grip", () => camera.select(n.id), "map-grab");
    const expand = action("Expand " + n.name, "down", () => {
      if (expanded.has(n.id)) expanded.delete(n.id);
      else expanded.add(n.id);
      reveal();
      persist();
      camera.refresh();
    });
    const content = n.summary = el("div", { class: "arch-meta", role: "group", "aria-label": n.label + " details" });
    const reveal = () => {
      expand.setAttribute("aria-expanded", String(expanded.has(n.id)));
      const problems = outbound.filter((e) => e.status === "Unresolved").length;
      const hit = moduleHit && n.id === node;
      content.replaceChildren(
        ...(n.archived ? [el("span", { class: "link-chip" }, "Archived")] : []),
        ...(hit ? [moduleAction(n, true)] : []),
        note(
          perspective?.title(n) || (n.external
            ? "External provider"
            : (n.runtime === "go" ? "Go" : "Node.js") +
                " · " +
                (databases[n.database] || n.database) +
                " · " +
                n.owns.length +
                (n.owns.length === 1 ? " module" : " modules")),
        ),
        note(
          (lens === "traffic" ? "Defined · " : "") + inbound.length +
            " in · " +
            outbound.length +
            " out" +
            (problems ? " · " + problems + " unresolved" : ""),
        ),
      );
      if (!n.external && n.unit !== n.name && lens!=="deployment") content.append(note("Unit · " + n.unit));
      if (expanded.has(n.id))
        for (const name of n.owns) {
          if (hit && name === moduleHit.name) continue;
          content.append(row("Open module " + name, () => open(n, name, "module")));
        }
    };
    const link = !n.external && !ctx.readOnly && nodes.length > 1
      ? action("Connect from " + n.label, "url", () => edit(n.id), "arch-connect")
      : null;
    if (link) link.title = "Drag to another service or click to choose one";
    select.title = n.label + " · Drag to move" + (link ? " · Alt + drag to connect" : "");
    select.setAttribute("aria-description", "Drag to move. Shift and arrows move the selection." +
      (link ? " Alt and drag starts a dependency." : ""));
    card.append(el("header", {}, grab, select, link, n.external ? null : expand), content);
    refreshCards.set(n.id, reveal);
    reveal();
    board.append(card);
    if (link)
      card.addEventListener("pointerdown", (e) => {
        if (!e.isPrimary || e.button || e.shiftKey ||
            !(e.target.closest(".arch-connect") || e.altKey && e.target.closest(".arch-select"))) return;
        e.stopPropagation();
        let wire;
        const origin = e.target;
        const drag = new AbortController();
        const stop = () => {
          drag.abort();
          signal.removeEventListener("abort", stop);
          wire?.remove();
          card.onpointermove = card.onpointerup = card.onpointercancel = card.onlostpointercapture = null;
          if (origin.hasPointerCapture(e.pointerId)) origin.releasePointerCapture(e.pointerId);
        };
        signal.addEventListener("abort", stop, { once: true });
        window.addEventListener("blur", stop, { signal: drag.signal });
        window.addEventListener(
          "keydown",
          (key) => {
            if (key.key !== "Escape") return;
            key.preventDefault();
            key.stopImmediatePropagation();
            stop();
          },
          { capture: true, signal: drag.signal },
        );
        card.onlostpointercapture = stop;
        origin.setPointerCapture(e.pointerId);
        card.onpointermove = (p) => {
          if (!wire && Math.hypot(p.clientX - e.clientX, p.clientY - e.clientY) < 6) return;
          if (!wire) {
            wire = svg("svg", { class: "snap-preview" });
            document.body.append(wire);
            // A completed drag must not also activate the service selection button.
            const blocker = new AbortController();
            const clear = () => blocker.abort();
            card.addEventListener("pointerdown", clear, {
              once: true,
              capture: true,
              signal: blocker.signal,
            });
            card.addEventListener(
              "click",
              (click) => {
                if (click.detail) {
                  click.preventDefault();
                  click.stopImmediatePropagation();
                }
                clear();
              },
              { capture: true, once: true, signal: blocker.signal },
            );
          }
          wire.replaceChildren(
            svg("line", { x1: e.clientX, y1: e.clientY, x2: p.clientX, y2: p.clientY }),
            svg("circle", { cx: p.clientX, cy: p.clientY, r: 6 }),
          );
        };
        card.onpointercancel = stop;
        card.onpointerup = (p) => {
          if (wire) {
            const target = nodes.find((n) =>
              n.card.contains(document.elementFromPoint(p.clientX, p.clientY)),
            );
            if (target && target !== n) edit(n.id, target.id);
          }
          stop();
        };
      });
  }
  // Large collections need more than six lanes to use a landscape viewport.
  // Only the default layout uses these lanes. Saved positions stay absolute.
  const columns = Math.min(6, Math.ceil(Math.sqrt(nodes.length)));
  board.style.setProperty("--columns", Math.max(1, columns, Math.ceil(Math.sqrt(nodes.length * 0.6))));
  // Search the owner's actual resource IDs. A module name is only unique
  // within a service and can itself include a submodule path.
  const owned = new Map();
  for (const m of resources.values()) {
    if (!owned.has(m.service)) owned.set(m.service, []);
    owned.get(m.service).push(m);
  }
  const hits = nodes.flatMap((n) => {
    const name = n.external || n.name === n.label ? n.label : n.label + " (" + n.name + ")";
    return [
      { id: n.id, label: name },
      ...(owned.get(n.name) || []).map((m) => ({ id: n.id, resource: m.id, label: name + " / " + m.name })),
    ];
  });
  const camera = mapTools({
    board,
    nodes,
    signal,
    key: "architecture." + a.project.id,
    sharedLayout: architectureLayout(ctx, nodes, () => [node,edge], ()=>({shown,total:g.edges.length})),
    onLayoutHistory: timeline ? () => {
      for (const [step,control] of historyButtons) {
        const placement = camera.canMoveInHistory(step);
        control.disabled = !placement && !timeline.allowed(step);
        control.title = control.getAttribute("aria-label") + (placement ? " layout" : " project edit");
      }
    } : undefined,
    overviewOnOpen: nodes.length > 6 && !node && !edge,
    searchLabel: "Search services and modules",
    searchHint: "Find on map",
    results: (q) => hits.filter((h) => h.label.toLowerCase().includes(q)),
    choose: (item) => {
      perspective?.reopen(byId.get(item.id));
      return revealOnEntry(item.id, item.resource);
    },
    draw,
    initial: node,
  });
  if (perspective) {
    camera.bar.prepend(perspective.selector);
    if (perspective.panel.childElementCount) side.append(perspective.panel);
  }
  const section = (name, ...items) => side.append(el("h3", {}, name), ...items);
  const jump = (id) => row(text(id), () => pick(id));
  if (mode === "impact") {
    side.prepend(perspectives?.impactInspector?.({
      a, trace, mapControls, node, edge: contract, exactEdge, resource: selectedResource, field,
      modules, rootService: services[0]?.name, byId, route, open, desc, signal,
      find: () => camera.tools.querySelector(".map-find input")?.focus(),
    }) ?? note("Impact analysis could not load. Reload this page to try again."));
  }
  if (edge) {
    const e = edges.get(edge),
      m = resources.get(e.resource);
    const fit = button("Fit both", null, () => camera.pair([e.from, e.to]));
    const back = button("Back to selection", null, () => camera.back());
    camera.bindBack(back, fit);
    section(
      e.contract || "Missing contract",
      note(desc(e)),
      note(
        [e.method, e.path, e.version && "v" + e.version, e.permission, e.description, e.evidence,
          ...(e.safeguards ? ["Authentication · " + safeguards.authentication[e.safeguards.authentication],
            "On failure · " + safeguards.failure[e.safeguards.failure], "Data access · " + safeguards.access[e.safeguards.access]] : [])]
          .filter(Boolean)
          .join(" · "),
      ),
      jump(e.from),
      jump(e.to),
      fit,
      back,
    );
    const versions = otherVersions(g, e);
    if (versions.length) side.append(versionNotice(versions, text));
    if (m) {
      const f = Object.keys(m.fields).find((k) => m.fields[k] === e.field) || e.mappings?.[0]?.to;
      side.append(
        row("Schema · " + m.name + (f ? "." + f : ""), () => open(byId.get(e.to), m.name, "schema", f)),
      );
    }
    if (mode !== "impact")
      side.append(row("Contract impact", () => route("impact", e.to, e.id, m?.id, e.field || (e.mapped?.length === 1 ? e.mapped[0] : ""))));
    if (!e.derived && !ctx.readOnly) {
      const original = a.relations.find((r) => r.id === edge);
      if (!byId.get(e.to).external) side.append(row("Configure delivery", () => studio("configure", e)));
      side.append(
        row("Edit dependency", () => edit(null, null, original)),
        row("Remove dependency", () => {
          const affected = g.trace(e.to, { edge: e.id });
          const others = (g.outbound.get(e.from) || []).filter(item => item.to === e.to && item.id !== e.id);
          const direct = affected.changes.filter(item => item.depth === 1);
          const indirect = affected.changes.filter(item => item.depth > 1);
          const names = items => items.map(item => text(item.id)).join(", ");
          const details = el("div", { class:"dependency-effects" });
          const summary = (title, items, value) => details.append(
            el("div", {}, el("strong", {}, title + " · " + items.length), items.length ? el("p", {}, value) : null),
          );
          summary("Direct", direct, names(direct));
          summary("Transitive", indirect, names(indirect));
          if (others.length) summary("Parallel links retained", others, others.map(item =>
            item.contract || "Missing contract").join(", "));
          graphForm(
            "Remove dependency",
            "Remove from draft",
            [
              el("strong", {}, "Remove 1 declaration from the draft"),
              el("p", {}, desc(e)),
              el("p", {}, direct.length
                ? "Review these callers before changing the contract. Removing the declaration does not prove a runtime failure."
                : "The contract is unverified. Its callers cannot be confirmed."),
              details,
              el("p", {}, "Generated code, delivery settings and running services stay unchanged."),
            ],
            () => update({ ...a, relations: a.relations.filter((r) => r.id !== edge) }, node),
            { destructive: true },
          );
        }),
      );
    } else if (e.derived) {
      if (!ctx.readOnly) side.append(row("Edit integration", () => studio("edit", e)));
      side.append(row("Test mapping", () => studio("simulate", e)));
      if (ctx.operate) side.append(row("Delivery activity", () => studio("activity", e)));
    }
  }
  function ownerDetails() {
    if (!node) return;
    const n = byId.get(node);
    section(moduleHit ? n.label + " / " + moduleHit.name : n.label);
    if (moduleHit) side.append(moduleAction(n));
    if (hasWorkflow(moduleHit))
      side.append(row("Transition deliveries", () => studio("transitions", moduleHit)));
    if (mode !== "impact")
      side.append(button("Impact", "workflow", () => route("impact", node, edge, selectedResource, field)));
    if (!n.external && !ctx.readOnly) side.append(row("Service details", () => library(n.id)));
    if (!n.external)
      side.append(
        row("Open service", () => open(n, null, "service")),
        row("Open schema", () => open(n, moduleHit?.name || null, "schema")),
      );
    const direct = g.inbound.get(node) || [],
      out = g.outbound.get(node) || [];
    const path = picker(
      "Directed path",
      { "": "Find directed path", ...choice(nodes.filter((n) => n.id !== node)) },
      "",
      (v) => {
        const steps = v && g.path(node, v);
        status.textContent = !v ? "" : steps ? steps.map(desc).join(" · ") : "No documented directed path.";
      },
    );
    side.append(path, status);
    let cycle;
    for(const e of out){
      if(["Proposed","Unresolved","Disabled"].includes(e.status))continue;
      const back=g.path(e.to,node);
      if(back){cycle=[e,back];break}
    }
    if (cycle) side.append(note("Cycle · " + [cycle[0], ...cycle[1]].map(desc).join(" · ")));
    for (const [title, items] of [
      ["Inbound", direct],
      ["Outbound", out],
    ]) {
      if (!items.length) continue;
      const entries = el("div", { class:"arch-neighbors" });
      const key = title.toLowerCase();
      section(title + " · " + items.length, entries);
      function reveal(start, end) {
        const limit = Math.min(items.length, end);
        pages[key] = limit;
        for (const e of items.slice(start, limit)) {
          const link = row(desc(e), () => pick(node, e.id));
          link.dataset.returnKey = "nearby-" + key + "-" + e.id;
          entries.append(link);
        }
        if (limit < items.length) {
          const more = button("Show more " + key, "down", () => {
            more.remove();
            reveal(limit, limit + 20);
            entries.children[limit]?.focus();
            persist();
          }, "plain arch-row");
          more.setAttribute("aria-description", limit + " of " + items.length + " shown");
          entries.append(more);
        }
      }
      reveal(0, Number.isSafeInteger(pages[key]) ? Math.max(20, pages[key]) : 20);
    }
  }
  function inspectOwner(id, resource) {
    const prior = node;
    node = id;
    selectedResource = resource || null;
    moduleHit = resources.get(selectedResource);
    positionKey = inspectionKey();
    pages = {};
    connected.clear();
    for (const e of g.inbound.get(node) || []) connected.add(e.from);
    for (const e of g.outbound.get(node) || []) connected.add(e.to);
    for (const n of nodes) {
      n.card.classList.toggle("current", n.id === node);
      n.card.classList.toggle("muted", n.id !== node && !connected.has(n.id));
    }
    if (prior && prior !== node) refreshCards.get(prior)();
    refreshCards.get(node)();
    side.replaceChildren();
    status.textContent = "";
    side.hidden = false;
    collapse.setAttribute("aria-expanded", "true");
    sideTop = 0;
    ownerDetails();
    section("Relationships", lookup, domainPanel, count, list);
    filterAll(true, 0);
    side.scrollTop = 0;
    camera.select(node);
    camera.reveal(node);
    camera.refresh();
  }
  ownerDetails();
  section("Relationships", lookup, domainPanel, count, list);
  side.onscroll = () => persist();
  const collapse = action("Inspector", "sidebar", () => {
    if (!side.hidden) sideTop = side.scrollTop;
    side.hidden = !side.hidden;
    collapse.setAttribute("aria-expanded", String(!side.hidden));
    if (!side.hidden) side.scrollTop = sideTop;
    persist();
    camera.refresh();
  });
  collapse.setAttribute("aria-expanded",String(!side.hidden));
  group.append(collapse);
  shell.append(
    note(
      perspective?.caption || "Arrows show caller → provider, publisher → topic → subscriber or identifier holder → owner. × groups parallel contracts. No runtime traffic is inferred.",
    ),
  );
  // During mount the inspector has not scrolled yet. Preserve the return
  // position and avoid forcing layout to read a transient zero.
  filterAll(true, sideTop);
  requestAnimationFrame(() => {
    if (signal.aborted) return;
    if (!side.hidden) side.scrollTop = sideTop;
    const prior = history.state?.integrationReturn;
    if (deliveries && moduleHit?.id === q.get("resource")) {
      integrationList.focus({ preventScroll:true });
      studio("transitions", moduleHit);
    } else if (prior?.project === a.project.id && prior.page === location.search) {
      history.replaceState({...history.state, integrationReturn:null}, "");
      integrationList.focus({preventScroll:true});
      studio("return", prior);
    }
    if (history.state?.focusView && perspective) {
      history.replaceState({...history.state, focusView:null},"");
      if(document.activeElement===document.body || document.activeElement.matches("h1"))
        perspective.selector.focus({preventScroll:true});
    }
    if (node && history.state?.createdNode === node) {
      const select = byId.get(node).card.querySelector(".arch-select");
      const show = () => {
        if (signal.aborted) return;
        history.replaceState({ ...history.state, createdNode: null }, "");
        camera.reveal(node, select);
      };
      const receipt = document.querySelector("dialog.workspace-prompt[open]");
      if (receipt) receipt.addEventListener("close", show, { once: true, signal });
      else show();
    }
  });
}
