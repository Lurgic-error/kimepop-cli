import { activeLanguage, t, formatValue } from "./i18n.mjs";
import { components as registry } from "./components.mjs";
import { node, input, button, picker } from "./controls.mjs";

const defaults = (f) => ({
  name: f.name,
  label: f.name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase()),
  column: true,
  component: f.type === "text" ? "Paragraph" : "Standard",
  when: "",
});
const components = (f) => [
  "Standard",
  "Full width",
  ...Array.from(registry)
    .filter(([, v]) => v.types.includes(f.type) && !choices(f).length)
    .map(([key]) => key),
  ...(["text", "string"].includes(f.type) ? ["Paragraph"] : []),
];
const choices = (f) => (f.type === "boolean" ? ["true", "false"] : f.values || []);
const option = (value, label = value) => ({ value, label });
const triggers = (m, f) =>
  f.required || choices(f).length
    ? []
    : m.fields.flatMap((source) =>
        choices(source).map((v) =>
          option(source.name + "=" + v, t("{field} is {value}", { field: source.name, value: v })),
        ),
      );

// Re-bind presentation metadata to trusted field declarations. An old or
// edited layout cannot grant an endpoint, introduce inputs or remove required fields.
export function layout(m, settings = m.fields.map(defaults)) {
  if (!Array.isArray(settings) || settings.length !== m.fields.length)
    throw Error(t("Match the layout to this module’s fields."));
  const names = new Set(),
    labels = new Set(),
    translated = new Set();
  let step = 1;
  const result = settings.map(
    ({ name, label, column, component, when, sw = "", breakBefore = false }, pos) => {
      if (typeof breakBefore !== "boolean" || (breakBefore && pos === 0))
        throw Error(t("Keep the first field on step one."));
      if (breakBefore) step++;
      const f = m.fields.find((entry) => entry.name === name);
      if (
        !f ||
        names.has(name) ||
        typeof column !== "boolean" ||
        !components(f).includes(component) ||
        (when !== "" && !triggers(m, f).some((o) => o.value === when))
      )
        throw Error(t("Check the field order, control type and visibility rules."));
      if (
        typeof label !== "string" ||
        typeof sw !== "string" ||
        sw.length > 80 ||
        translated.has((sw.trim() || label.trim()).toLowerCase()) ||
        !label.trim() ||
        label.length > 80 ||
        labels.has(label.trim().toLowerCase())
      )
        throw Error(t("Use a distinct label of up to 80 characters for each field."));
      names.add(name);
      labels.add(label.trim().toLowerCase());
      translated.add((sw.trim() || label.trim()).toLowerCase());
      return {
        ...f,
        defaultLabel: label.trim(),
        sw: sw.trim(),
        label: activeLanguage === "sw" && sw.trim() ? sw.trim() : label.trim(),
        column,
        component,
        when,
        step,
        breakBefore,
      };
    },
  );
  for (const f of result) {
    if (f.when && result.find((x) => x.name === f.when.split("=")[0]).step > f.step)
      throw Error(t("Place a condition before the step that depends on it."));
  }
  if (!result.some((f) => f.column)) throw Error(t("Keep at least one register column."));
  return result;
}
export const settingsFor = (fields) =>
  fields.map(({ name, label, defaultLabel, column, component, when, sw, breakBefore }) => ({
    name,
    label: defaultLabel ?? label,
    column,
    component,
    when,
    ...(sw ? { sw } : {}),
    ...(breakBefore ? { breakBefore } : {}),
  }));

// One implementation serves the preview, create and versioned edit paths.
export function formFields(container, fields, record, onChange, readonly = false, samples = {}) {
  const controls = new Map();
  let currentStep = null;
  const visible = (f) =>
    !f.when || controls.get(f.when.split("=")[0]).control.value === f.when.slice(f.when.indexOf("=") + 1);
  function display() {
    for (const f of fields) {
      const { wrapper, control, locked } = controls.get(f.name);
      const shown = visible(f);
      wrapper.hidden = !shown || (currentStep !== null && f.step !== currentStep);
      control.disabled = locked || !shown;
    }
  }
  const read = (f) => String(controls.get(f.name).control.value);
  function changed() {
    display();
    onChange();
  }
  container.replaceChildren();
  for (const f of fields) {
    const initial = String(record?.[f.name] ?? samples[f.name] ?? "");
    const label =
      f.label + (f.currency ? " (" + f.currency + ")" : "") + (f.required ? " " + t("(required)") : "");
    const locked = readonly || Boolean(record && !f.writable);
    let wrapper, control;
    if (choices(f).length) {
      wrapper = picker(
        label,
        [
          option("", t("Choose")),
          ...choices(f).map((value) =>
            option(
              value,
              f.type === "boolean" ? (value === "true" ? t("Yes") : t("No")) : formatValue(f, value),
            ),
          ),
        ],
        initial,
        changed,
      );
      wrapper.querySelector("button").disabled = locked;
      control = wrapper;
    } else {
      const type =
        f.component === "Paragraph"
          ? "textarea"
          : { email: "email", url: "url", phone: "tel", integer: "number", number: "number" }[f.type] ||
            "text";
      if (registry.has(f.component))
        ({ wrapper, control } = registry.get(f.component).render(label, initial, Object.freeze({ ...f })));
      else {
        wrapper = input(label, type, initial);
        control = wrapper.lastElementChild;
      }
      if (type === "number") control.step = f.type === "integer" ? "1" : "any";
      if (f.type === "timestamp") control.placeholder = "YYYY-MM-DDTHH:mm:ssZ";
      if (f.type === "dateOnly") {
        control.placeholder = "YYYY-MM-DD";
        control.pattern = "[0-9]{4}-[0-9]{2}-[0-9]{2}";
      }
      for (const k of ["min", "max", "minLength", "maxLength"]) if (f[k] !== undefined) control[k] = f[k];
      control.autocomplete = "off";
      control.required = f.required;
      control.disabled = locked;
      control.oninput = changed;
    }
    if (f.component !== "Standard") wrapper.classList.add("wide");
    controls.set(f.name, { wrapper, control, initial, locked });
    container.append(wrapper);
  }
  changed();
  return {
    samples: () => Object.fromEntries(fields.map((f) => [f.name, read(f)])),
    dirty: () => fields.some((f) => read(f) !== controls.get(f.name).initial),
    steps: () => Array.from(new Set(fields.filter(visible).map((f) => f.step))),
    show(step) {
      currentStep = step;
      display();
    },
    review() {
      const list = node("dl", null, "review");
      for (const f of fields.filter(visible)) {
        const raw = read(f);
        const value =
          raw === ""
            ? null
            : f.type === "boolean"
              ? raw === "true"
              : f.type === "integer" || f.type === "number"
                ? Number(raw)
                : raw;
        const row = node("div");
        row.append(node("dt", f.label), node("dd", formatValue(f, value, f.currency)));
        list.append(row);
      }
      return list;
    },
    values(step) {
      const body = {};
      for (const f of fields) {
        const { wrapper, control, initial, locked } = controls.get(f.name);
        if (locked || !visible(f) || (step != null && step !== f.step)) continue;
        const value = read(f);
        const fail = (message) => {
          throw Object.assign(Error(message), { step: f.step, control });
        };
        if (control.checkValidity && !control.checkValidity())
          fail(t("Check {field} and its limits.", { field: f.label }));
        if (!value.trim() && (f.required || initial)) {
          fail(t("Enter {field}. Existing values cannot be cleared in this form.", { field: f.label }));
        }
        if (!value || value === initial) continue;
        if (f.type === "integer" && !Number.isSafeInteger(Number(value))) {
          fail(t("Enter a whole number within the safe integer range for {field}.", { field: f.label }));
        }
        body[f.name] = ["integer", "number"].includes(f.type)
          ? Number(value)
          : f.type === "boolean"
            ? value === "true"
            : value;
      }
      return body;
    },
  };
}

export function editLayout(dialog, m, fields, all, apply) {
  const start = settingsFor(fields);
  let draft = structuredClone(start);
  const heading = node("div", null, "bar"),
    title = node("h2", t("Design {name}", { name: m.title }));
  title.id = "layout-title";
  const rows = node("div"),
    preview = node("div", null, "fields"),
    feedback = node("p");
  preview.id = "preview";
  feedback.role = "alert";
  feedback.tabIndex = -1;
  const footer = node("footer"),
    actions = node("div", null, "actions");
  const output = input(t("Reusable layout for layout.json"), "textarea", "");
  output.lastElementChild.readOnly = true;
  output.className = "fields";
  const cancel = () => {
    if (JSON.stringify(start) === JSON.stringify(draft) || confirm(t("Discard these layout changes?")))
      dialog.close();
  };
  const reset = button(t("Defaults"), () => {
    draft = m.fields.map(defaults);
    render();
    reset.focus();
  });
  const use = button(
    t("Apply layout"),
    () => {
      try {
        apply(layout(m, draft));
        dialog.close();
      } catch (error) {
        feedback.textContent = error.message;
        feedback.focus();
      }
    },
    "primary",
  );
  let example;
  function refresh() {
    try {
      const result = layout(m, draft);
      feedback.hidden = true;
      example = formFields(preview, result, null, () => {}, false, example?.samples());
      if (result.at(-1).step > 1) {
        const inputs = Array.from(preview.children);
        result.forEach((f, index) => {
          if (index === 0 || f.breakBefore)
            inputs[index].before(node("h3", t("Step {number}", { number: f.step }), "wide"));
        });
      }
      output.lastElementChild.value = JSON.stringify({ ...all, [m.name]: settingsFor(result) }, null, 2);
    } catch (error) {
      preview.replaceChildren();
      output.lastElementChild.value = "";
      feedback.hidden = false;
      feedback.textContent = error.message;
    }
  }
  function render(index) {
    rows.replaceChildren();
    draft.forEach((item, pos) => {
      const f = m.fields.find((entry) => entry.name === item.name);
      const row = node("div", null, "layout-row");
      const label = input(t("Label for {name}", { name: f.name }), "text", item.label);
      label.lastElementChild.maxLength = 80;
      label.oninput = (e) => {
        item.label = e.target.value;
        refresh();
      };
      const sw = input(t("Kiswahili · {name}", { name: f.name }), "text", item.sw);
      sw.lastElementChild.maxLength = 80;
      sw.oninput = (e) => {
        item.sw = e.target.value;
        refresh();
      };
      const split = input(t("Start new step"), "checkbox", item.breakBefore);
      split.lastElementChild.disabled = !pos;
      split.onchange = (e) => {
        item.breakBefore = e.target.checked;
        refresh();
      };
      const column = input(t("Show column"), "checkbox", item.column);
      column.onchange = (e) => {
        item.column = e.target.checked;
        refresh();
      };
      row.append(
        label,
        sw,
        column,
        split,
        picker(
          t("Component"),
          components(f).map((v) => option(v, t(v))),
          item.component,
          (value) => {
            item.component = value;
            refresh();
          },
        ),
      );
      const conditions = triggers(m, f);
      if (conditions.length)
        row.append(
          picker(t("Show input"), [option("", t("Always")), ...conditions], item.when, (value) => {
            item.when = value;
            refresh();
          }),
        );
      const move = (by) => {
        const boundaries = draft.map((d) => d.breakBefore);
        draft.splice(pos + by, 0, ...draft.splice(pos, 1));
        draft.forEach((d, i) => (d.breakBefore = boundaries[i]));
        render(pos + by);
      };
      const order = node("div", null, "actions");
      const up = button(t("Up"), () => move(-1)),
        down = button(t("Down"), () => move(1));
      up.disabled = pos === 0;
      down.disabled = pos === draft.length - 1;
      up.setAttribute("aria-label", t("Move {name} up", { name: f.name }));
      down.setAttribute("aria-label", t("Move {name} down", { name: f.name }));
      order.append(up, down);
      row.append(order);
      rows.append(row);
    });
    refresh();
    if (index != null) rows.children[index].querySelector("input").focus();
  }
  heading.append(title, button(t("Cancel"), cancel));
  actions.append(reset, use);
  footer.append(node("span", t("Changes last until sign-out. Copy the layout above to reuse it.")), actions);
  dialog.replaceChildren(
    heading,
    rows,
    feedback,
    node("h3", t("Preview · Sample values stay here"), "bar"),
    preview,
    output,
    footer,
  );
  dialog.oncancel = (e) => {
    e.preventDefault();
    cancel();
  };
  dialog.onclose = () => dialog.replaceChildren();
  render();
  dialog.showModal();
}
