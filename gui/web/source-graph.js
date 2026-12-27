import { focusChoice, responsiveChoices, action, button, downloadFile, el, icon, modal, workflowState } from "./ui.js";

// The host filters the saved graph before serializing it. Decode only the exact
// JSON-quoted subset written by graphDot, never the draft or a local DOT file.
function publicGraph({ dot, modules, relationships }) {
  const rows = dot.trimEnd().split("\n");
  const nodes = [],
    links = [];
  const byName = new Map();
  if (rows.shift() !== "digraph modules {" || rows.pop() !== "}" || rows.length !== modules + relationships)
    throw Error("Unexpected graph");
  for (const [i, line] of rows.entries()) {
    const words = line.match(/"(?:[^"\\]|\\.)*"/g) || [];
    if (i < modules) {
      if (words.length !== 1 || line !== "  " + words[0] + ";") throw Error("Unexpected module");
      const label = JSON.parse(words[0]);
      if (!label || byName.has(label)) throw Error("Invalid module");
      const node = { id: "module:" + i, label, incoming: 0, outgoing: [] };
      nodes.push(node);
      byName.set(label, node);
    } else {
      const [source, dest, field] = words;
      if (words.length !== 3 || line !== "  " + source + " -> " + dest + " [label=" + field + "];")
        throw Error("Unexpected relationship");
      const from = byName.get(JSON.parse(source)),
        to = byName.get(JSON.parse(dest));
      if (!from || !to) throw Error("Unknown module");
      from.outgoing.push({ field: JSON.parse(field), to });
      to.incoming++;
      links.push([from, to]);
    }
  }
  return { nodes, links };
}

// Draw in unscaled board pixels. Each endpoint pair shares a line, while the
// source card retains every named field even for parallel relationships.
function graphLine(a, b) {
  if (a === b) return `M${a.x} ${a.top} v-14 h${a.right - a.x + 14} V${a.y} H${a.right} l6 -5 m-6 5 l6 5`;
  const across = a.right < b.left || b.right < a.left;
  if (across) {
    const side = a.x < b.x ? 1 : -1;
    const start = side > 0 ? a.right : a.left,
      end = side > 0 ? b.left : b.right;
    return `M${start} ${a.y} H${(start + end) / 2} V${b.y} H${end} l${-6 * side} -5 m${6 * side} 5 l${-6 * side} 5`;
  }
  const side = a.y < b.y ? 1 : -1;
  const start = side > 0 ? a.bottom : a.top,
    end = side > 0 ? b.top : b.bottom;
  return `M${a.x} ${start} V${(start + end) / 2} H${b.x} V${end} l-5 ${-6 * side} m5 ${6 * side} l5 ${-6 * side}`;
}

const localScope = crypto.randomUUID();
function renderBoard(stage, { nodes, links }, mapTools, owner, signal) {
  const board = el("div", { class: "flow-board saved-board" });
  board.style.setProperty("--flow-columns", Math.ceil(Math.sqrt(nodes.length)));
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("connections");
  board.append(svg);
  stage.append(board);
  function reveal(n) {
    camera.select(n.id);
    camera.reveal(n.id, n.grip);
  }
  for (const n of nodes) {
    const grip = action("Move " + n.label, "grip", () => camera.select(n.id), "map-grab");
    grip.setAttribute("aria-description", "Drag to move this card or use Shift and the arrow keys.");
    n.grip = grip;
    const content = el(
      "div",
      { class: "flow-body" },
      el("small", {}, n.incoming + " incoming · " + n.outgoing.length + " outgoing"),
    );
    let offset = 0;
    function appendLinks() {
      const next = Math.min(n.outgoing.length, offset + 12);
      for (; offset < next; offset++) {
        const { field, to } = n.outgoing[offset];
        const row = button(
          field + " → " + to.label,
          null,
          () => {
            camera.checkpoint();
            reveal(to);
          },
          "plain",
        );
        content.append(row);
      }
      if (offset < n.outgoing.length) {
        const more = button("More links · " + (n.outgoing.length - offset), null, () => {
          const last = more.previousElementSibling;
          more.remove();
          appendLinks();
          last.nextElementSibling.focus();
          camera.refresh();
        });
        content.append(more);
      }
    }
    appendLinks();
    n.card = el(
      "article",
      { class: "flow-card", "aria-label": n.label },
      el("header", {}, el("strong", { title: n.label }, n.label), grip),
      content,
    );
    board.append(n.card);
  }
  const lines = new Map();
  for (const [from, to] of links) {
    const key = from.id + "/" + to.id;
    if (lines.has(key)) continue;
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.dataset.link = key;
    svg.append(path);
    lines.set(key, { from, to, path });
  }
  function draw() {
    for (const n of nodes) {
      const { offsetLeft: left, offsetTop: top, offsetWidth: w, offsetHeight: h } = n.card;
      n.box = { left, top, right: left + w, bottom: top + h, x: left + w / 2, y: top + h / 2 };
    }
    for (const { from, to, path } of lines.values()) path.setAttribute("d", graphLine(from.box, to.box));
  }
  const camera = mapTools({
    board,
    nodes,
    signal,
    draw,
    overviewOnOpen: true,
    key: "source-graph." + JSON.stringify([owner.projectScope || localScope, owner.revision]),
    searchLabel: "Find public module",
    searchHint: "Find module",
    results: (query) => nodes.filter((n) => n.label.toLowerCase().includes(query)),
    choose: reveal,
  });
  const back = action("Back to previous view", "forward", () => camera.back(), "graph-back");
  camera.bindBack(back, camera.bar.querySelector("input"));
  camera.bar.prepend(back);
}

function preview(dot) {
  const lines = dot.trimEnd().split("\n");
  if (lines.length <= 60) return [el("pre", { tabindex: 0, "aria-label": "Graphviz DOT" }, dot)];
  return [
    el(
      "p",
      { class: "link-note" },
      "Showing the first 60 of " + lines.length + " lines. The download includes the full public graph.",
    ),
    el("pre", { tabindex: 0, "aria-label": "First 60 lines of Graphviz DOT" }, lines.slice(0, 60).join("\n")),
  ];
}

export function sourceGraph(trigger, request, owner, current) {
  const { revision, design } = owner;
  const title = el(
    "p",
    { class: "link-note" },
    design.name +
      " · " +
      (design.runtime === "go" ? "Go" : "Node.js") +
      " · Saved source " +
      revision.slice(0, 12),
  );
  const body = el("div", { class: "body" }, title);
  const dialog = modal("Saved module graph", body);
  dialog.classList.add("link-studio", "source-graph");
  let map;
  const stopMap = () => {
    map?.abort();
    map = undefined;
    dialog.classList.remove("show-map");
    dialog.classList.add("link-studio");
  };
  const leave = () => dialog.close();
  const stop = new AbortController();
  const active = () => dialog.open && current() && trigger.isConnected && owner.revision === revision;
  window.addEventListener("popstate", leave, { signal: stop.signal });
  dialog.addEventListener(
    "close",
    () => {
      stopMap();
      stop.abort();
      if (trigger.closest("dialog")?.open) trigger.focus({ preventScroll: true });
    },
    { once: true },
  );
  const check = async () => {
    const data = await request("/source/graph", { revision }, stop.signal);
    if (
      data?.revision !== revision ||
      !data.valid ||
      !Number.isSafeInteger(data.modules) ||
      !Number.isSafeInteger(data.relationships) ||
      (data.modules ? typeof data.dot !== "string" || !data.dot : data.dot !== null)
    )
      throw Error("Invalid declaration report");
    return data;
  };
  function fail(error) {
    if (!active()) return;
    stopMap();
    const stale =
      error.httpStatus === 422 && error.message.trim() === "Service source changed. Refresh the workspace.";
    const reason = stale
      ? "The saved source changed. Save any draft edits, then reopen the service to check the new version."
      : error.httpStatus === 422
        ? error.message
        : "Reopen the saved service or check the local builder connection.";
    const actions = [button("Back to tools", null, leave)];
    if (!error.httpStatus || error.httpStatus >= 500)
      actions.unshift(button("Check again", "refresh", inspect));
    dialog.querySelector("footer")?.remove();
    body.replaceChildren(
      title,
      workflowState("error", "Graph unavailable", reason + " No file was downloaded.", actions),
    );
    body.scrollTop = 0;
    dialog.scrollTop = 0;
    const alert = body.querySelector('[role="alert"]');
    alert.tabIndex = -1;
    alert.focus({ preventScroll: true });
  }
  async function inspect() {
    if (!active()) return;
    body.replaceChildren(
      title,
      workflowState(
        "loading",
        "Checking saved declarations…",
        "Draft edits stay open. This check reads no records and writes no project files.",
      ),
    );
    let result;
    try {
      result = await check();
    } catch (error) {
      return fail(error);
    }
    if (!active()) return;
    const { modules, relationships, dot, omitted } = result;
    if (!modules) {
      body.replaceChildren(
        title,
        workflowState(
          "empty",
          omitted ? "No public modules to export" : "No saved modules yet",
          omitted
            ? "The declarations passed. Protected modules stay out of the graph."
            : "Add a business module and apply the source changes to include it here.",
          [button("Back to tools", null, leave)],
        ),
      );
      return;
    }
    const feedback = el("p", { class: "link-note", role: "status" });
    const save = button(
      "Download DOT",
      "download",
      async () => {
        if (save.disabled || !active()) return;
        save.disabled = true;
        diagram.disabled = true;
        save.setAttribute("aria-busy", "true");
        feedback.textContent = "Checking the same source revision…";
        try {
          const fresh = await check();
          if (!active()) return;
          if (fresh.dot !== dot) throw Error("Graph changed");
          downloadFile("modules.dot", "text/vnd.graphviz", dot);
          feedback.textContent = "Sent modules.dot to your browser.";
        } catch (error) {
          return fail(error);
        } finally {
          save.disabled = false;
          diagram.disabled = false;
          save.removeAttribute("aria-busy");
        }
      },
      "primary",
    );
    const scope =
      modules +
      (modules === 1 ? " module" : " modules") +
      " · " +
      relationships +
      (relationships === 1 ? " relationship" : " relationships");
    const listing = el(
      "div",
      { class: "link-section" },
      el("p", { class: "graph-pass", role: "status" }, icon("check"), "Declaration check passed"),
      el(
        "p",
        {},
        omitted
          ? "Only public declarations are shown. Protected modules and relationships are omitted."
          : "Includes public declarations from saved source. Draft edits and live records are excluded.",
      ),
      ...preview(dot),
    );
    const stage = el("div", {
      class: "saved-map",
      role: "region",
      "aria-label": "Saved relationships",
      hidden: "",
    });
    const code = button("DOT", "terminal", () => display(false));
    const diagram = button("Diagram", "workflow", openMap);
    const choices = el(
      "div",
      { class: "delivery-choices", role: "group", "aria-label": "Graph view" },
      code,
      diagram,
    );
    responsiveChoices(choices);
    choices.onkeydown = (event) => {
      if (event.target !== code && event.target !== diagram) return;
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const target =
        event.key === "Home" ? code : event.key === "End" ? diagram : event.target === code ? diagram : code;
      target.focus();
      target.click();
    };
    function display(visual) {
      if (!visual) stopMap();
      dialog.classList.toggle("show-map", visual);
      dialog.classList.toggle("link-studio", !visual);
      for (const option of [code, diagram]) {
        const selected = option === (visual ? diagram : code);
        option.setAttribute("aria-pressed", String(selected));
        option.tabIndex = selected ? 0 : -1;
      }
      listing.hidden = visual;
      stage.hidden = !visual;
      stage.replaceChildren();
      feedback.textContent = "";
      body.scrollTop = 0;
    }
    async function openMap() {
      if (map || !active() || diagram.disabled) return;
      code.disabled = diagram.disabled = save.disabled = true;
      feedback.textContent = "Checking the saved revision…";
      try {
        const fresh = await check();
        if (!active()) return;
        if (fresh.dot !== dot) throw Error("Graph changed");
        try {
          const { mapTools } = await import("./architecture.js");
          if (!active()) return;
          const graph = publicGraph(fresh);
          map = new AbortController();
          display(true);
          renderBoard(stage, graph, mapTools, owner, map.signal);
        } catch {
          display(false);
          feedback.textContent = "Could not open the diagram. Use DOT or try Diagram again.";
        }
      } catch (error) {
        return fail(error);
      } finally {
        code.disabled = diagram.disabled = save.disabled = false;
        if (active() && choices.isConnected) focusChoice(choices);
      }
    }
    body.replaceChildren(
      el("div", { class: "graph-options" }, el("div", {}, el("h3", {}, scope), title), choices),
      feedback,
      listing,
      stage,
    );
    display(false);
    dialog.append(el("footer", {}, button("Back to tools", null, leave), save));
  }
  inspect();
}
