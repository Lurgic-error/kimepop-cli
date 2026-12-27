import { action, button, el, icon } from "./ui.js";

// This is a read of the saved module. The temporary file never joins the design,
// history, URL, project folder or pending edits in the inspector.
export function specificationComparison({ ctx, saved, dialog, pane, stillCurrent, back }) {
  const node = ctx.design.runtime === "node";
  const selection = saved.name;
  const revision = ctx.sourceRevision;
  const title = el("h3", { tabindex: "-1" }, "Compare ", selection);
  const input = el("input", {
    type: "file",
    hidden: "",
    accept: node ? ".json,.spec.js" : ".json",
    "aria-label": "Previous specification",
  });
  const choose = button("Choose file", "folder", () => input.click());
  const remove = action("Remove previous file", "x", () => {
    update();
    choose.focus();
  });
  const selected = el("div", { class: "si-spec-file" });
  const result = el("div", { class: "si-spec-result si-endpoints" });
  const feedback = el("div", { "aria-live": "polite" });
  const submit = button("Compare with saved module", "document", compare, "primary");
  const block = el(
    "div",
    { class: "si-spec" },
    el("div", { class: "si-excerpt-title" }, title, button("Back to changes", null, back)),
    el(
      "p",
      {},
      "Compare an earlier file with the saved module at revision ",
      el("code", {}, revision.slice(0, 12)),
      ". Pending edits stay out of the comparison.",
    ),
    el(
      "section",
      { class: "si-excerpt" },
      el("div", { class: "si-excerpt-title" }, el("strong", {}, "Previous specification"), choose, input),
      el(
        "div",
        { class: "si-spec-details" },
        el(
          "p",
          {},
          "One public JSON",
          node ? " or static .spec.js" : "",
          " file up to 256 KiB. The local console reads it for this comparison only.",
        ),
        selected,
      ),
    ),
    submit,
    feedback,
    result,
  );
  pane.replaceChildren(block);
  title.focus();
  let job;
  function reset() {
    job?.abort();
    job = undefined;
    feedback.replaceChildren();
    result.replaceChildren();
    submit.disabled = true;
    submit.removeAttribute("aria-busy");
  }
  function dispose() {
    reset();
    input.value = "";
    dialog.removeEventListener("close", dispose);
  }
  dialog.addEventListener("close", dispose, { once: true });
  function update(file) {
    reset();
    if (
      file &&
      (!file.size ||
        file.size > 256 * 1024 ||
        !(/\.json$/i.test(file.name) || (node && /\.spec\.js$/i.test(file.name))))
    ) {
      feedback.append(
        el(
          "p",
          { role: "alert" },
          "Choose a nonempty JSON",
          node ? " or static .spec.js" : "",
          " file up to 256 KiB.",
        ),
      );
      file = undefined;
    }
    if (!file) input.value = "";
    selected.replaceChildren();
    if (file) {
      const metadata = el(
        "div",
        {},
        el("strong", {}, file.name),
        el(
          "small",
          {},
          /\.json$/i.test(file.name) ? "JSON" : "Static Node.js specification",
          " · ",
          file.size.toLocaleString(),
          " bytes",
        ),
      );
      selected.append(icon("file"), metadata, remove);
    }
    const label = file ? "Replace file" : "Choose file";
    choose.querySelector("span").textContent = label;
    choose.setAttribute("aria-label", label);
    submit.disabled = !file;
  }
  input.addEventListener("change", () => update(input.files[0]));
  update();
  async function compare() {
    const file = input.files[0];
    if (!file || job || !block.isConnected) return;
    reset();
    const task = (job = new AbortController());
    const current = () => job === task && block.isConnected && dialog.open && input.files[0] === file;
    feedback.append(el("p", { role: "status" }, "Comparing with saved source…"));
    submit.setAttribute("aria-busy", "true");
    try {
      const baseline = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
      if (!current()) return;
      if (!stillCurrent()) throw Error();
      const report = await ctx.compareSaved({ revision, module: selection, baseline }, task.signal);
      if (!current()) return;
      if (
        !stillCurrent() ||
        report.revision !== revision ||
        report.module !== selection ||
        !Array.isArray(report.changes)
      )
        throw Error();
      feedback.replaceChildren();
      render(report.changes);
    } catch (error) {
      if (!current()) return;
      const message = error.httpStatus
        ? error.message
        : "Could not read both specifications. Check the UTF-8 file and refresh the saved project if it changed.";
      feedback.replaceChildren(el("p", { role: "alert" }, message));
    } finally {
      if (current()) {
        job = undefined;
        submit.removeAttribute("aria-busy");
        submit.disabled = false;
      }
    }
  }
  function render(rows) {
    const review = rows.filter((row) => !row.compatible).length;
    const summary = !rows.length
      ? "No changes in the saved specification."
      : review
        ? review +
          (review === 1 ? " change needs review" : " changes need review") +
          " · " +
          rows.length +
          " total"
        : rows.length + (rows.length === 1 ? " compatible addition" : " compatible additions");
    const status = el("strong", { role: "status" }, summary);
    result.append(status);
    if (!rows.length) return;
    const list = el("ul", { "aria-label": "Specification changes" });
    const update = () => {
      const term = search.value.trim().toLowerCase();
      const matches = rows.filter((row) => row.path.toLowerCase().includes(term));
      if (!matches.length) {
        list.replaceChildren(el("li", {}, "No matching changes."));
        return;
      }
      list.replaceChildren(
        ...matches.map((row) =>
          el(
            "li",
            {},
            el(
              "div",
              {},
              el("code", {}, row.path),
              el("small", {}, { changed: "Changed", added: "Added", removed: "Removed" }[row.change]),
            ),
            el("span", { class: "si-badge" }, row.compatible ? "Compatible" : "Review"),
          ),
        ),
      );
    };
    const search = el("input", {
      type: "search",
      "aria-label": "Filter changes by path",
      placeholder: "Filter by path",
      oninput: update,
    });
    if (rows.length > 8) result.append(search);
    update();
    result.append(
      list,
      el(
        "p",
        {},
        "Only new optional fields without special requirements can pass automatically. Check migrations separately before applying changes.",
      ),
    );
  }
  return dispose;
}
