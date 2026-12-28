// Batch edits are individual conditional updates. Read authorization is not
// proof of update authorization. Only the service decides that at commitment.
import { node, button, picker, describeError } from "./controls.mjs";
import { formFields } from "./layout.mjs";
import { t, formatValue } from "./i18n.mjs";

export function batchEditor(dialog, { key, fields, selection, request, update, pending, activity, finish }) {
  const title = node("h2", t("Edit selected"));
  title.id = "batch-title";
  const heading = node("div", null, "bar");
  const close = button(t("Close"), () => {
    if (busy || (!finished && form.dirty() && !confirm(t("Discard your unsaved changes?")))) return;
    dialog.close();
    finish(finished ? list.cloneNode(true) : null);
  });
  heading.append(title, close);
  const inputs = node("div", null, "fields"),
    foot = node("footer"),
    actions = node("div", null, "actions");
  const status = node("span");
  status.role = "status";
  const message = node("p");
  message.id = "batch-alert";
  message.role = "alert";
  message.hidden = true;
  const list = node("dl", null, "review");
  const ids = [...selection.keys()];
  const explanation = node(
    "p",
    t("Each record saves separately. The service checks permission at save time."),
  );
  let form,
    validation,
    field,
    chosen,
    finished = false,
    busy = false,
    reviewed = false;
  const targets = ids.map((id) => ({ id, version: selection.get(id), eligible: false }));
  function render() {
    list.replaceChildren();
    for (const item of targets) {
      const row = node("div");
      row.append(node("dt", item.id), node("dd", item.outcome));
      list.append(row);
    }
  }
  function progress(working) {
    busy = working;
    close.disabled = back.disabled = commit.disabled = review.disabled = working;
    inputs.inert = working || reviewed;
    activity(working, !finished && form.dirty());
  }
  function clearValidation() {
    validation?.();
    validation = undefined;
    message.hidden = true;
  }
  function inputFor(f) {
    field = f;
    const control = node("div");
    form = formFields(control, [field], null, () => {
      clearValidation();
      activity(false, form?.dirty() || false);
    });
    inputs.replaceChildren(selectorFor(f), ...control.children);
    activity(false, false);
  }
  function selectorFor(f) {
    return picker(
      t("Field"),
      fields.map(({ name, label }) => ({ value: name, label })),
      f.name,
      (name) => {
        if (!form.dirty() || confirm(t("Discard your unsaved changes?")))
          inputFor(fields.find((f) => f.name === name));
        else inputs.firstElementChild.replaceWith(selectorFor(f));
        inputs.firstElementChild.focus();
      },
    );
  }
  async function check(item) {
    try {
      const { data } = await request("/" + item.id);
      if (data?.[key] !== item.id || !Number.isSafeInteger(data.version) || data.version < 1)
        return t("Unavailable");
      if (data.version !== item.version) return t("Changed since review");
      if (data[field.name] === chosen) return t("Already matches");
      return "";
    } catch (error) {
      return error.status === 403 ? t("Access denied") : t("Unavailable");
    }
  }
  const back = button(t("Back"), () => {
    reviewed = false;
    inputs.inert = false;
    list.hidden = commit.hidden = back.hidden = true;
    review.hidden = false;
    status.textContent = t("{count} selected", { count: ids.length });
    inputs.firstElementChild.focus();
  });
  const review = button(
    t("Review changes"),
    async () => {
      if (busy || finished) return;
      clearValidation();
      try {
        chosen = form.values()[field.name];
        if (chosen == null)
          throw Object.assign(Error(t("Enter a new value.")), {
            control: inputs.lastElementChild.querySelector("input, textarea, button"),
          });
      } catch (error) {
        message.textContent = error.message;
        message.hidden = false;
        if (error.control) validation = describeError(error.control, message);
        return;
      }
      status.textContent = t("Checking versions…");
      progress(true);
      for (const item of targets) {
        const exclusion = await check(item);
        item.eligible = !exclusion;
        item.outcome = exclusion || t("Ready · version {version}", { version: item.version });
      }
      reviewed = true;
      render();
      list.hidden = commit.hidden = back.hidden = false;
      review.hidden = true;
      progress(false);
      const eligible = targets.filter((e) => e.eligible).length;
      status.textContent = t("{count} ready · {field} → {value}", {
        count: eligible,
        field: field.label,
        value: formatValue(field, chosen, field.currency),
      });
      commit.disabled = !eligible || pending();
      back.focus();
    },
    "primary",
  );
  const commit = button(
    t("Apply changes"),
    async () => {
      if (busy || !reviewed || finished || pending()) return;
      progress(true);
      status.textContent = t("Saving…");
      for (const item of targets) {
        if (!item.eligible) continue;
        if (pending()) {
          item.outcome = t("Skipped · verify the previous save");
          continue;
        }
        const exclusion = await check(item);
        if (exclusion) {
          item.outcome = exclusion;
          continue;
        }
        try {
          await update(item.id, { version: item.version, [field.name]: chosen });
          item.outcome = t("Saved");
        } catch (error) {
          item.outcome = pending() ? t("Unknown outcome") : error.message;
        }
        render();
      }
      finished = true;
      progress(false);
      commit.hidden = back.hidden = true;
      inputs.hidden = true;
      status.textContent = t("Check the result for each record.");
      render();
      close.focus();
    },
    "primary",
  );
  back.hidden = commit.hidden = list.hidden = true;
  actions.append(back, review, commit);
  foot.append(status, actions);
  status.textContent = t("{count} selected", { count: ids.length });
  dialog.replaceChildren(heading, explanation, inputs, message, list, foot);
  inputFor(fields[0]);
  dialog.oncancel = (e) => {
    e.preventDefault();
    close.click();
  };
  dialog.onclose = () => dialog.replaceChildren();
  dialog.showModal();
}
