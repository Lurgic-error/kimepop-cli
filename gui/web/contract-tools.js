import { responsiveChoices, focusChoice, action, button, downloadFile, el, icon, modal } from "./ui.js";
import { contractLimit, contractOutput, readContract, structureHint } from "./contract-json.mjs";

const tools = {
  generate: {
    label: "Generate",
    prompt: "Prepare ZIP",
    slots: ["Contract"],
    help: "Create a Go package with typed interfaces, validation, a test and a fixture file.",
    name: "go-contract.zip",
    type: "application/zip",
  },
  diff: {
    label: "Compare",
    prompt: "Check compatibility",
    slots: ["Previous contract", "Candidate contract"],
    help: "Check that the candidate keeps the original routes or channels and authentication. Both versions must match.",
  },
  merge: {
    label: "Merge",
    prompt: "Prepare JSON",
    slots: ["Base contract", "Additional contract"],
    help: "Combine two OpenAPI files with separate paths, matching security and the same version. Keep the base title.",
    name: "merged-contract.json",
    type: "application/json",
  },
};
function caption(control, text) {
  control.querySelector("span").textContent = text;
  control.setAttribute("aria-label", text);
}
function encode(bytes) {
  let raw = "";
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(raw);
}

const contractProfile = {
  title: "Go contract tools",
  icon: "file",
  page: "API documentation",
  operation: "Contract operation",
  tools,
  limit: contractLimit,
  outputLimit: contractOutput,
  error: "Could not verify the contract result. Reopen API documentation and try again.",
  invalid: structureHint,
  type: (name) => (/\.json$/i.test(name) ? "JSON" : null),
  sizeWarning: "Choose a nonempty JSON file up to 256 KiB.",
  limits: (kind) =>
    (kind === "merge" ? "OpenAPI 3.0 / 3.1" : "OpenAPI 3.0 / 3.1 or AsyncAPI 2") +
    " · Public JSON up to 256 KiB per file. Remove examples, defaults, sensitive fields and external links.",
  parse(kind, text) {
    const doc = readContract(text);
    return kind === "merge" && !doc.paths
      ? { issue: "Choose an OpenAPI file to merge." }
      : { unit: doc.paths ? "paths" : "channels" };
  },
  result(kind, mode, result, inputs) {
    if (kind === "diff") {
      if (typeof result.compatible !== "boolean" || !inputs.every((i) => i.unit === result.unit))
        throw Error();
      return [
        (result.compatible ? "Compatible " : "Incompatible ") + result.unit,
        result.compatible
          ? "All previous definitions and authentication requirements remain."
          : "A definition changed or disappeared, or authentication changed.",
      ];
    }
    if (result.files !== (kind === "generate" ? 5 : 1)) throw Error();
    return [
      mode.name,
      (result.files === 1 ? "1 file" : "5 files") + " · " + result.bytes.toLocaleString() + " bytes",
    ];
  },
};

export function contractTools(context) {
  return localFileTools(context, contractProfile);
}

// Each task owns its inputs and its result. Only this open view can save a
// prepared download. Hiding it keeps the task alive. Navigation cancels it.
export function localFileTools({ project, revision, signal, compile, check }, profile) {
  const tools = profile.tools,
    keys = Object.keys(tools);
  let dialog,
    kind = keys[0],
    job,
    ready;
  const launch = button(profile.title, profile.icon, open, profile.buttonClass ?? "plain");
  const progress = el("small", { role: "status" });
  const entry = el("div", { class: "contract-entry" }, launch, progress);
  const choices = keys.map((key) => button(tools[key].label, null, () => switchTo(key)));
  const active = () => choices[keys.indexOf(kind)];
  const group = el("div", { class: "views", role: "group", "aria-label": profile.operation }, ...choices);
  const guide = el("p");
  const limits = el("p", { class: "adm-note" });
  const outcome = el("p", { role: "status", class: "api-outcome" });
  const alert = el("p", { role: "alert" });
  const start = button("Prepare ZIP", null, () => run(false), "primary");
  const save = button("Download ZIP", "download", () => run(true), "primary");
  const hide = button("Hide", null, () => dialog.close());
  const cancel = button("Cancel preparation", null, () => reset("Canceled. No download started."));
  const discard = button("Discard", null, () => reset("Files discarded."));
  const slots = ["first", "second"].map(slot);
  const rows = el("div", { class: "api-versions" }, ...slots.map((s) => s.row));
  const locked = () => !!job || !!ready;

  function slot(ordinal, index) {
    const label = el("strong");
    const input = el("input", {
      type: "file",
      accept: ".json,application/json",
      hidden: "",
      "aria-label": "Choose " + ordinal + " file",
    });
    const choose = button("Choose file", "folder", () => input.click());
    const remove = action("Remove " + ordinal + " file", "x", () => {
      if (locked()) return;
      clear();
      draw();
      choose.focus();
    });
    const selected = el("div", { class: "api-selected", hidden: "" });
    const issue = el("p", { role: "alert", id: "local-document-" + crypto.randomUUID() });
    choose.setAttribute("aria-describedby", issue.id);
    const row = el(
      "div",
      { class: "api-version" },
      el("div", { class: "api-source" }, label, choose, input),
      selected,
      issue,
    );
    let file, data;
    function clear() {
      file = data = undefined;
      input.value = "";
      selected.replaceChildren();
      selected.hidden = true;
      issue.textContent = outcome.textContent = alert.textContent = "";
    }
    input.onchange = async () => {
      const current = input.files[0];
      if (!current || locked() || signal.aborted || row.hidden) return;
      clear();
      file = current;
      selected.hidden = false;
      selected.replaceChildren(el("small", {}, "Checking file…"));
      draw();
      try {
        const type = profile.type(current.name, kind);
        if (!type || !current.size || current.size > profile.limit) {
          issue.textContent = profile.sizeWarning;
        } else {
          const bytes = new Uint8Array(await current.arrayBuffer());
          if (current !== file) return;
          const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
          const parsed = profile.parse(kind, text, type, index);
          if (parsed.issue) issue.textContent = parsed.issue;
          else data = { ...parsed, payload: encode(bytes) };
        }
      } catch {
        if (current !== file) return;
        issue.textContent = profile.invalid;
      }
      if (current !== file) return;
      selected.replaceChildren(
        icon("file"),
        el(
          "div",
          {},
          el("strong", {}, file.name),
          el(
            "small",
            {},
            (profile.type(file.name, kind) || "Unsupported file") +
              " · " +
              file.size.toLocaleString() +
              " bytes",
          ),
        ),
        remove,
      );
      draw();
    };
    function update() {
      const title = tools[kind].slots[index];
      row.hidden = !title;
      if (!title) return;
      input.accept = tools[kind].accept || ".json,application/json";
      label.textContent = title;
      caption(choose, file ? "Replace file" : "Choose file");
      choose.setAttribute("aria-label", choose.textContent + " for " + title.toLowerCase());
      remove.disabled = choose.disabled = input.disabled = locked();
    }
    return { row, clear, update, choose, data: () => data };
  }

  function reset(message, focus = true) {
    job?.abort();
    job = ready = undefined;
    slots.forEach((s) => s.clear());
    outcome.textContent = message;
    draw();
    if (focus && rows.hidden) focusChoice(group);
    else if (focus) slots[0].choose.focus();
  }
  function switchTo(next) {
    if (kind === next || locked()) return;
    kind = next;
    reset("", false);
  }
  responsiveChoices(group);
  group.onkeydown = (event) => {
    if (!choices.includes(event.target)) return;
    const directions = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -1, ArrowDown: 1 };
    const step = directions[event.key];
    if (locked() || (!step && !["Home", "End"].includes(event.key))) return;
    event.preventDefault();
    switchTo(
      event.key === "Home"
        ? keys[0]
        : event.key === "End"
          ? keys.at(-1)
          : keys[(keys.indexOf(kind) + step + keys.length) % keys.length],
    );
    active().focus();
  };
  const selected = () => slots.slice(0, tools[kind].slots.length).map((s) => s.data());
  function draw() {
    const mode = tools[kind];
    for (const choice of choices) {
      choice.disabled = locked();
      choice.setAttribute("aria-pressed", String(choice === active()));
    }
    slots.forEach((s) => s.update());
    guide.textContent = mode.help;
    limits.textContent = profile.limits(kind);
    limits.hidden = !limits.textContent;
    rows.hidden = !mode.slots.length;
    caption(start, mode.prompt);
    const name = ready?.filename || mode.name;
    caption(save, "Download " + (name?.split(".").at(-1) || "file").toUpperCase());
    start.hidden = locked();
    start.disabled = selected().some((file) => !file);
    cancel.hidden = !job;
    save.hidden = discard.hidden = !!job || !ready;
    hide.hidden = !job && !ready;
    outcome.hidden = !outcome.textContent;
    progress.textContent = job
      ? "In progress"
      : ready
        ? "Ready to download"
        : alert.textContent
          ? "Review issue"
          : "";
  }
  async function run(download) {
    if (job || !!ready !== download || signal.aborted || (!download && start.disabled)) return;
    const attempt = (job = new AbortController());
    const mode = tools[kind];
    const inputs = selected();
    const output = mode.resolve?.(inputs) || mode;
    alert.textContent = "";
    outcome.textContent = download ? "Checking the saved project…" : "Running the local Go CLI…";
    draw();
    hide.focus();
    try {
      if (download) {
        const current = await check(attempt.signal);
        if (attempt !== job) return;
        if (current !== revision) {
          ready = undefined;
          alert.textContent = "The service changed. Reopen " + profile.page + " and prepare the files again.";
          outcome.textContent = "";
          return;
        }
        const bytes = Uint8Array.from(atob(ready.bundle), (char) => char.charCodeAt(0));
        if (bytes.length !== ready.bytes) throw Error();
        downloadFile(output.name, output.type, bytes);
        ready = undefined;
        slots.forEach((s) => s.clear());
        outcome.textContent = "Download requested. Check your browser’s downloads.";
        return;
      }
      const operation = output.kind || kind;
      const result = await compile(
        operation,
        inputs.map((i) => i.payload),
        attempt.signal,
      );
      if (attempt !== job) return;
      if (result.revision !== revision || result.kind !== operation) throw Error();
      if (
        output.name &&
        (result.filename !== output.name ||
          !Number.isSafeInteger(result.bytes) ||
          result.bytes < 1 ||
          result.bytes > profile.outputLimit ||
          typeof result.bundle !== "string" ||
          result.bundle.length !== 4 * Math.ceil(result.bytes / 3))
      )
        throw Error();
      const [title, description, ...details] = profile.result(operation, output, result, inputs);
      if (output.name) ready = result;
      outcome.replaceChildren(el("strong", {}, title), el("span", {}, description), ...details);
    } catch (error) {
      if (attempt !== job) return;
      ready = undefined;
      outcome.textContent = "";
      alert.textContent = error.httpStatus ? error.message : profile.error;
    } finally {
      if (attempt === job) {
        job = undefined;
        const restore = dialog?.open && document.activeElement === hide;
        draw();
        if (restore) (ready ? save : start.disabled ? slots[0].choose : start).focus();
      }
    }
  }
  function open() {
    if (signal.aborted || dialog?.open) return;
    draw();
    dialog = modal(
      profile.title,
      el(
        "div",
        { class: "body" },
        el("strong", {}, project + " · Local files only"),
        group,
        guide,
        limits,
        rows,
        outcome,
        alert,
        el(
          "p",
          { class: "adm-note" },
          "Only the selected files go to the local CLI when you start. Your project stays unchanged. Switching tools clears the selection.",
        ),
      ),
      el("footer", {}, hide, cancel, discard, start, save),
    );
    dialog.className = "adm adm-drawer api-comparison contract-tools";
    if (profile.className) dialog.classList.add(profile.className);
    dialog.addEventListener(
      "close",
      () => {
        if (!signal.aborted && launch.isConnected) launch.focus({ preventScroll: true });
      },
      { once: true },
    );
    if (job || ready) (job ? hide : save).focus({ preventScroll: true });
    else focusChoice(group);
  }
  signal.addEventListener(
    "abort",
    () => {
      reset("", false);
      dialog?.close();
    },
    { once: true },
  );
  return entry;
}
