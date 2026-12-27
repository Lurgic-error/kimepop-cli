import { action, button, el, icon } from "./ui.js";

const states = { changed: "Changed", removed: "Removed", added: "Added" };
function fileDetails(file) {
  const bytes = file.size;
  return "JSON · " + bytes.toLocaleString() + " " + (bytes === 1 ? "byte" : "bytes");
}

// An inspection drawer has no remote writes, draft, or persisted inputs.
// The worker owns a single comparison and cannot publish a superseded result.
export function compareDocuments({ trigger, signal, grid, detail, project, live }) {
  const status = el("p", { class: "api-outcome", role: "status" });
  const table = el("div", { class: "api-report" });
  const documents = [null, null];
  const slots = ["Previous", "Current"].map(slot);
  const drawer = detail("Compare OpenAPI", [
    el(
      "p",
      { class: "adm-note" },
      el("strong", {}, project),
      " · Choose OpenAPI 3 JSON files up to 8 MiB each. Files stay in this tab.",
    ),
    el("div", { class: "api-versions" }, ...slots.map((s) => s.row)),
    status,
    table,
    el(
      "details",
      { class: "api-coverage" },
      el("summary", {}, "What gets compared?", icon("down")),
      el(
        "p",
        {},
        "Methods and paths, operation IDs, x-permission, operation security, parameters, requests, responses and schema fields. Check the Permission column in Generated routes for grants described only in text, including Node.js permission notes. This comparison never follows links or executes operations.",
      ),
    ),
  ]);
  drawer.classList.add("api-comparison");
  let worker, pendingRead;
  const close = () => drawer.close();
  signal.addEventListener("abort", close, { once: true });
  drawer.addEventListener(
    "close",
    () => {
      signal.removeEventListener("abort", close);
      worker?.terminate();
      documents.fill(null);
      if (trigger.isConnected) trigger.focus({ preventScroll: true });
    },
    { once: true },
  );
  slots[0].choose.focus({ preventScroll: true });

  function slot(title, index) {
    const input = el("input", {
      type: "file",
      hidden: "",
      accept: ".json,application/json",
      "aria-label": title + " OpenAPI file",
    });
    const choose = button("Choose file", "folder", () => input.click());
    const remove = action("Remove " + title.toLowerCase() + " file", "x", () => {
      setDocument(index, null);
      choose.focus({ preventScroll: true });
    });
    const load = index && live ? button("Use running service", "server", readService) : null;
    const label = el("strong", {}, title + " version");
    const commands = el("div", { class: "adm-actions" }, choose, load, input);
    const selected = el("div", { class: "api-selected", hidden: "" });
    const issue = el("p", { role: "alert", id: "comparison-" + crypto.randomUUID() });
    choose.setAttribute("aria-describedby", issue.id);
    const row = el(
      "div",
      { class: "api-version" },
      el("div", { class: "api-source" }, label, commands),
      selected,
      issue,
    );
    function update(file) {
      selected.hidden = !file;
      selected.replaceChildren();
      const text = file ? "Replace file" : "Choose file";
      choose.querySelector("span").textContent = text;
      choose.setAttribute("aria-label", text + " for " + title.toLowerCase() + " version");
      if (!file) return;
      const service = typeof file === "string";
      const name = service ? "Running service" : file.name;
      remove.setAttribute(
        "aria-label",
        service ? "Remove running service" : "Remove " + title.toLowerCase() + " file",
      );
      remove.title = remove.getAttribute("aria-label");
      selected.append(
        icon(service ? "server" : "file"),
        el(
          "div",
          {},
          el("strong", {}, name),
          el("small", {}, service ? "Verified /docs.json" : fileDetails(file)),
        ),
        remove,
      );
    }
    input.onchange = () => {
      const file = input.files[0];
      input.value = "";
      if (file) setDocument(index, file);
    };
    update(null);
    return { row, choose, load, issue, update };
  }

  function invalidate() {
    worker?.terminate();
    worker = null;
    table.replaceChildren();
    status.textContent = "";
    status.removeAttribute("data-review");
    for (const item of slots) {
      item.issue.textContent = "";
      item.choose.removeAttribute("aria-invalid");
    }
  }

  function setDocument(index, source) {
    if (index === 1) {
      pendingRead?.remove();
      pendingRead = null;
      if (slots[1].load) slots[1].load.disabled = false;
    }
    documents[index] = source;
    slots[index].update(source);
    invalidate();
    if (!documents.some(Boolean)) return;
    status.textContent = documents.every(Boolean) ? "Comparing contracts…" : "Checking document…";
    function failed() {
      worker?.terminate();
      worker = null;
      status.textContent = "Comparison unavailable. Reopen the drawer and select your files again.";
    }
    try {
      const task = new Worker(new URL("./api-review-worker.mjs", import.meta.url), { type: "module" });
      worker = task;
      task.onmessage = ({ data }) => {
        if (!drawer.open || worker !== task) return;
        task.terminate();
        worker = null;
        if (data.issue) {
          const slot = slots[data.index];
          status.textContent = slot ? "" : data.issue;
          if (slot) {
            slot.issue.textContent = data.issue;
            slot.choose.setAttribute("aria-invalid", "true");
          }
          return;
        }
        if (!data.changes) {
          status.textContent = documents[0]
            ? "Choose the current version to compare."
            : "Choose the previous version to compare.";
          return;
        }
        render(data.changes);
      };
      task.onerror = (event) => {
        event.preventDefault();
        if (worker === task && drawer.open) failed();
      };
      task.postMessage(documents);
    } catch {
      failed();
    }
  }

  async function readService() {
    setDocument(1, null);
    slots[1].load.disabled = true;
    slots[1].issue.textContent = "";
    const message = el("p", { role: "status" }, "Reading the running service…");
    pendingRead = message;
    slots[1].row.append(message);
    try {
      const result = await live();
      if (!drawer.open || pendingRead !== message) return;
      if (typeof result.document !== "string" || !result.document) throw Error();
      setDocument(1, result.document);
    } catch {
      if (drawer.open && pendingRead === message) {
        slots[1].issue.textContent =
          "Could not verify this service. Refresh API documentation or choose a current file.";
        slots[1].load.disabled = false;
      }
    } finally {
      if (pendingRead === message) pendingRead = null;
      message.remove();
    }
  }

  function render(changes) {
    if (!changes.length) {
      status.textContent = "No changes detected in the compared contract.";
      return;
    }
    const counts = { removed: 0, changed: 0, added: 0 };
    const items = changes.map(({ change, key }) => {
      counts[change]++;
      return { change: states[change], key };
    });
    const review = counts.removed + counts.changed;
    status.dataset.review = String(review > 0);
    status.replaceChildren(
      el("strong", {}, review ? "Review compatibility" : "Additions only"),
      el(
        "span",
        {},
        counts.removed + " removed · " + counts.changed + " changed · " + counts.added + " added",
      ),
    );
    table.append(
      grid({
        title: "Contract changes",
        glyph: "file",
        items,
        localState: {},
        pageSize: 25,
        columns: [
          {
            key: "change",
            title: "Change",
            draw: (row) => el("span", { class: "adm-badge", "data-change": row.change }, row.change),
          },
          { key: "key", title: "Operation or schema", draw: (row) => el("code", {}, row.key) },
        ],
      }),
    );
  }
}
