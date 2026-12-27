import { responsiveChoices, focusChoice, button, downloadFile, el, modal } from "./ui.js";
import { contractTools } from "./contract-tools.js";

// The selected version belongs to this documentation view. Hiding the
// dialog keeps its job available. Navigation releases the result entirely.
export function clientExport({
  project,
  revision,
  modules,
  signal,
  prepare,
  check,
  compile,
  documentationPrefix,
}) {
  const docs = !!documentationPrefix;
  const title = docs ? "Export docs" : "Export client";
  let dialog,
    kind = docs ? "docs" : "sdk",
    job,
    ready,
    error = "",
    note = "";
  const launch = button(title, "download", open, "client-launch");
  const contracts = !compile ? null : contractTools({ project, revision, signal, compile, check });
  const modes = { sdk: "SDK", testkit: "Test kit" };
  const choices = Object.entries(modes).map(([key, name]) => button(name, null, () => choose(key)));
  const switcher = el("div", { class: "views", role: "group", "aria-label": "Export type" }, ...choices);
  const contents = el("p");
  const status = el("p", { role: "status" });
  const alert = el("p", { role: "alert" });
  const progress = el("p", { role: "status", class: "adm-note client-progress", hidden: "" });
  const file = el("div", { class: "adm-value" });
  const start = button("Prepare ZIP", "download", () => run(false), "primary");
  const download = button("Download ZIP", "download", () => run(true), "primary");
  const discard = button("Discard ZIP", null, () => {
    clear();
    draw();
    start.focus();
  });
  const hide = button("Hide", null, () => dialog.close());
  const cancel = button("Cancel export", null, () => {
    clear();
    note = "Export canceled. No download started.";
    draw();
    start.focus();
  });

  function clear() {
    job?.abort();
    ready = job = undefined;
    error = note = "";
  }
  function choose(key) {
    if (job || ready || kind === key) return;
    clear();
    kind = key;
    draw();
  }
  if (!docs) responsiveChoices(switcher);
  switcher.onkeydown = (event) => {
    if (!choices.includes(event.target)) return;
    if (job || ready || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    choose(
      event.key === "Home" ? "sdk" : event.key === "End" ? "testkit" : kind === "sdk" ? "testkit" : "sdk",
    );
    selected().focus();
  };
  const selected = () => choices[kind === "sdk" ? 0 : 1];
  function outside() {
    progress.hidden = !!dialog?.open || !(job || ready || error);
    progress.textContent = progress.hidden
      ? ""
      : job
        ? "Preparing ZIP. Choose " + title + " to check progress or cancel."
        : ready
          ? ready.filename + " is ready. Choose " + title + " to download or discard it."
          : "Export stopped. Choose " + title + " to review the issue.";
  }
  function draw() {
    outside();
    launch.dataset.state = job ? "running" : ready ? "ready" : error ? "error" : "";
    launch.setAttribute(
      "aria-description",
      job
        ? "Preparing ZIP"
        : ready
          ? "ZIP ready"
          : error ||
            (docs
              ? "Download OpenAPI and Markdown for this saved service"
              : "Choose a client SDK or contract test kit"),
    );
    choices.forEach((c) => {
      c.setAttribute("aria-pressed", String(c === selected()));
      c.disabled = !!job || !!ready;
    });
    contents.textContent = docs
      ? "Get openapi.json and API.md in docs/_generated. The ZIP requires public modules and standard generated examples."
      : kind === "sdk"
        ? "Client libraries for Go, TypeScript, JavaScript, Python and other platforms. Includes public field definitions and examples."
        : "Postman and Bruno module requests plus a k6 readiness check. Server tests and private model definitions stay out of the ZIP.";
    start.hidden = !!job || !!ready;
    if (contracts) contracts.hidden = !!job || !!ready;
    hide.hidden = !job && !ready;
    cancel.hidden = !job;
    download.hidden = discard.hidden = !ready || !!job;
    status.textContent = job
      ? ready
        ? "Checking the saved version…"
        : "Preparing the ZIP. Reopen " + title + " to return."
      : note;
    alert.textContent = error;
    file.hidden = !ready;
    file.replaceChildren();
    if (ready)
      file.append(
        el("strong", {}, ready.filename),
        el("small", {}, ready.files + " files · " + ready.bytes.toLocaleString() + " bytes"),
      );
  }
  async function run(save) {
    if (job || !!ready !== save) return;
    const attempt = (job = new AbortController());
    error = note = "";
    draw();
    hide.focus();
    try {
      if (save) {
        const current = await check(attempt.signal);
        if (job !== attempt) return;
        if (current !== ready.revision) {
          ready = undefined;
          error = "The project changed. Reopen API documentation and prepare a new ZIP.";
          return;
        }
        const bytes = Uint8Array.from(atob(ready.bundle), (c) => c.charCodeAt(0));
        if (bytes.length !== ready.bytes) throw Error();
        downloadFile(ready.filename, "application/zip", bytes);
        note = "Download requested. Check your browser’s downloads.";
      } else {
        const result = await prepare(kind, attempt.signal);
        if (job !== attempt) return;
        if (
          result.kind !== kind ||
          (docs && (result.files !== 2 || result.prefix !== documentationPrefix)) ||
          result.revision !== revision ||
          result.filename !== project + "-" + kind + ".zip" ||
          !Number.isSafeInteger(result.bytes) ||
          result.bytes < 1 ||
          result.bytes > 8 << 20 ||
          !Number.isSafeInteger(result.files) ||
          result.files < 1 ||
          result.files > 4096 ||
          typeof result.bundle !== "string" ||
          result.bundle.length !== 4 * Math.ceil(result.bytes / 3)
        )
          throw Error();
        ready = result;
        note = "ZIP ready. Keep it private until you review the contents.";
      }
    } catch (failure) {
      if (job !== attempt) return;
      ready = undefined;
      error = failure.httpStatus
        ? failure.message
        : "Could not verify the ZIP. Reopen API documentation and try again.";
    } finally {
      if (job === attempt) {
        job = undefined;
        const restore = dialog?.open && document.activeElement === hide;
        draw();
        if (restore) (ready ? download : start).focus();
      }
    }
  }
  function open() {
    if (signal.aborted || dialog?.open) return;
    if (!progress.isConnected) launch.closest("header").after(progress);
    dialog = modal(
      title,
      el(
        "div",
        { class: "body" },
        el("strong", {}, project + " · All saved modules (" + modules + ")"),
        docs ? null : switcher,
        contents,
        el(
          "p",
          { class: "adm-note" },
          "Uses " +
            (documentationPrefix || "/api/v1") +
            " and ignores route filters. No records or sign-in details. Your project stays unchanged.",
        ),
        contracts,
        file,
        status,
        alert,
      ),
      el("footer", {}, hide, cancel, discard, start, download),
    );
    dialog.className = "adm client-export";
    draw();
    const current = dialog;
    current.addEventListener(
      "close",
      () => {
        if (current === dialog && launch.isConnected && !signal.aborted) {
          outside();
          launch.focus({ preventScroll: true });
        }
      },
      { once: true },
    );
    if (!job && !ready && !docs) focusChoice(switcher);
    else (job ? hide : ready ? download : start).focus({ preventScroll: true });
  }
  signal.addEventListener(
    "abort",
    () => {
      clear();
      dialog?.close();
    },
    { once: true },
  );
  return launch;
}
