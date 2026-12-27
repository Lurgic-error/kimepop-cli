import { action, button, downloadFile, el, label, modal, picker } from "./ui.js";
import { openAPILimit, proposeRequest, reviewOpenAPI } from "./openapi-import.mjs";
import { exportIntegration, matchingIntegrations } from "./project-links.mjs";

// Capture the list filter and both owners at the moment the review opens.
// Downloads are generated synchronously from public definitions. No project
// file, environment setting or running service is needed.
export function openContractExport(parent, ctx, query) {
  const records = matchingIntegrations(ctx.a.integrations, query);
  const owners = [...new Set(records.flatMap((l) => [l.source, l.target]))].sort();
  const facts = el("div", { class: "openapi-fields" });
  const outcome = el("p", { role: "status" });
  const error = el("p", { role: "alert", tabindex: -1 });
  const service = picker(
    "Service",
    { "": "Choose a service", ...Object.fromEntries(owners.map((n) => [n, n])) },
    "",
    select,
  );
  const scope = query.trim() ? "Matches for “" + query.trim() + "”" : "All integrations";
  const body = el(
    "div",
    { class: "body" },
    el(
      "p",
      {},
      scope + " · Includes disabled contracts. Choose a service to review its public requests, events and queues.",
    ),
    label("Service", service),
    facts,
    outcome,
    error,
  );
  const dialog = modal("Export contracts", body);
  dialog.classList.add("openapi-review");
  const controls = el("footer", { class: "contract-download" });
  const cancel = button("Done", null, close);
  dialog.append(controls);
  function close() {
    dialog.close();
  }
  parent.addEventListener("close", close, { once: true });
  ctx.signal.addEventListener("abort", close, { once: true });
  dialog.addEventListener(
    "close",
    () => {
      parent.removeEventListener("close", close);
      ctx.signal.removeEventListener("abort", close);
    },
    { once: true },
  );
  function select(owner) {
    outcome.textContent = "";
    error.textContent = "";
    facts.replaceChildren();
    controls.replaceChildren(cancel);
    if (!owner) return;
    const links = records.filter((l) => l.source === owner || l.target === owner);
    const events = links.filter((l) => ["event","queue"].includes(l.protocol));
    const disabled = links.filter((l) => !l.enabled).length;
    const paths = new Set(links.map((l) => l.path)).size;
    facts.append(
      el(
        "div",
        { class: "link-group" },
        el(
          "strong",
          {},
          links.length + " integration" + (links.length === 1 ? "" : "s") + " · " + disabled + " disabled",
        ),
        el(
          "p",
          {},
          "OpenAPI includes " + paths + " POST path" + (paths === 1 ? "" : "s") + ".",
          events.length
            ? " AsyncAPI includes " +
                events.length +
                (events.some(l=>l.protocol==="queue")?" asynchronous contract":" event contract") +
                (events.length === 1 ? "" : "s") +
                "."
            : " No event contracts.",
        ),
      ),
    );
    function save(name) {
      if (!parent.open || !dialog.open || ctx.signal.aborted) return;
      error.textContent = "";
      outcome.textContent = "";
      try {
        const format = name.toLowerCase();
        const doc = exportIntegration(ctx, owner, query, format);
        const filename = owner + "." + format + ".json";
        downloadFile(filename, "application/json", doc);
        outcome.textContent = "Requested download of " + filename + ".";
      } catch (reason) {
        error.textContent =
          reason.message || "The contract could not be exported. Review the selected service.";
        error.focus();
      }
    }
    for (const format of events.length ? ["AsyncAPI", "OpenAPI"] : ["OpenAPI"]) {
      const download = button(
        "Download " + format,
        "download",
        () => save(format),
        format === "OpenAPI" ? "primary" : "",
      );
      download
        .querySelector("span")
        .replaceChildren(el("span", { class: "download-verb" }, "Download "), format);
      controls.append(download);
    }
  }
  select("");
  service.focus();
}

// A temporary chooser above the service integration editor. Only the reviewed
// schema shape and projected link survive a successful choice.
export function openAPIReview(parent, ctx, link, accept) {
  const file = el("input", {
    type: "file",
    accept: ".json,application/json",
    hidden: "",
    "aria-label": "OpenAPI JSON file",
  });
  const choose = button("Choose file", "folder", () => file.click());
  const selection = el("div", { class: "openapi-selection" });
  const preview = el("div", { class: "openapi-preview" });
  const message = el("p", { role: "status" });
  const error = el("p", { role: "alert", tabindex: -1 });
  const body = el(
    "div",
    { class: "body" },
    el(
      "p",
      {},
      "Choose one OpenAPI 3.0 or 3.1 JSON file up to 8 MiB. Only compatible POST requests for ",
      el("strong", {}, link.target + "." + link.targetModule),
      " are shown.",
    ),
    file,
    choose,
    selection,
    message,
    error,
    preview,
  );
  const dialog = modal("Import OpenAPI", body);
  dialog.classList.add("openapi-review");
  let request,
    revision = 0;
  const use = button(
    "Use request",
    null,
    () => {
      if (!request || !dialog.open || !parent.open || ctx.signal.aborted) return;
      let proposed;
      try {
        proposed = proposeRequest(ctx, link, request);
      } catch (failure) {
        error.textContent = failure.message;
        error.focus();
        return;
      }
      const shape = request;
      dialog.close();
      accept(shape, proposed);
    },
    "primary",
  );
  use.disabled = true;
  dialog.append(
    el(
      "footer",
      {},
      button("Cancel", null, () => dialog.close()),
      use,
    ),
  );
  function reset() {
    revision++;
    file.value = "";
    request = null;
    selection.replaceChildren();
    preview.replaceChildren();
    message.textContent = "";
    error.textContent = "";
    use.disabled = true;
    choose.hidden = false;
  }
  function present(choices) {
    const details = el("div", { class: "openapi-fields" });
    const select = (value) => {
      error.textContent = "";
      request = value;
      use.disabled = !request;
      details.replaceChildren();
      if (!request) return;
      const required = request.fields.filter((f) => f.required).map((f) => f.name);
      const optional = request.fields.filter((f) => !f.required).map((f) => f.name);
      const info = (name, text) =>
        el("div", { class: "link-value" }, el("small", {}, name), el("strong", {}, text));
      details.append(
        el(
          "div",
          { class: "link-group" },
          info("Request", "POST " + request.path),
          el(
            "div",
            { class: "link-row" },
            info("Version", String(request.version)),
            info("Permission", request.permission),
          ),
          ...(required.length ? [info("Required fields", required.join(", "))] : []),
          ...(optional.length ? [info("Optional fields", optional.join(", "))] : []),
        ),
        el(
          "p",
          {},
          "Review the path, version and field mappings next. Delivery starts disabled. The file, server addresses, examples and credentials stay out of the design.",
        ),
      );
    };
    if (choices.length > 1) {
      const names = Object.fromEntries(
        choices.map((item, i) => ["item-" + i, i + 1 + " · POST " + item.path + " · v" + item.version]),
      );
      const choice = picker("Request", { "": "Choose a request", ...names }, "", (key) =>
        select(key ? choices[Number(key.slice(5))] : null),
      );
      preview.append(label("Request", choice));
    } else select(choices[0]);
    preview.append(details);
  }
  file.onchange = async () => {
    const selected = file.files?.[0];
    if (!selected) return;
    reset();
    const waiting = revision;
    const clear = action("Remove file", "trash", () => {
      reset();
      choose.focus();
    });
    const name = el(
      "div",
      { class: "link-value" },
      el("strong", {}, selected.name),
      el("small", {}, (selected.type || "Unknown type") + " · " + selected.size.toLocaleString() + " bytes"),
    );
    selection.append(el("div", { class: "link-row" }, name, clear));
    choose.hidden = true;
    message.textContent = "Reading file…";
    const current = () => waiting === revision && dialog.open && parent.open && !ctx.signal.aborted;
    try {
      if (!selected.name.toLowerCase().endsWith(".json")) throw Error("Choose a file ending in .json.");
      if (selected.size > openAPILimit) throw Error("Choose a JSON file up to 8 MiB.");
      const data = await selected.arrayBuffer();
      if (!current()) return;
      const choices = reviewOpenAPI(new Uint8Array(data), ctx, link);
      message.textContent = choices.length + " matching request" + (choices.length === 1 ? "" : "s");
      present(choices);
      (preview.querySelector("button") || use).focus();
    } catch (reason) {
      if (!current()) return;
      message.textContent = "";
      error.textContent =
        reason instanceof DOMException
          ? "Could not read the file. Choose a local JSON file."
          : reason.message;
      choose.hidden = false;
      error.focus();
    }
  };
  function close() {
    dialog.close();
  }
  parent.addEventListener("close", close, { once: true });
  ctx.signal.addEventListener("abort", close, { once: true });
  dialog.addEventListener(
    "close",
    () => {
      reset();
      parent.removeEventListener("close", close);
      ctx.signal.removeEventListener("abort", close);
    },
    { once: true },
  );
  choose.focus();
}
