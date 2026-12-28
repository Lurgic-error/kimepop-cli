export function node(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}
export function button(label, action, cls) {
  const b = node("button", label, cls);
  b.type = "button";
  b.onclick = action;
  return b;
}
export function input(label, type, value) {
  const wrapper = node("label", label);
  const field = node(type === "textarea" ? "textarea" : "input");
  if (type !== "textarea") field.type = type;
  if (type === "checkbox") field.checked = value;
  else field.value = value ?? "";
  wrapper.append(field);
  return wrapper;
}
// Both record and batch editors use these bindings. Restore the control's
// existing description (for example a character counter) after correction.
export function describeError(control, message) {
  const field = control.querySelector("button") || control;
  const previous = field.getAttribute("aria-describedby");
  field.setAttribute("aria-describedby", [previous, message.id].filter(Boolean).join(" "));
  field.setAttribute("aria-invalid", "true");
  field.focus();
  return () => {
    field.removeAttribute("aria-invalid");
    if (previous) field.setAttribute("aria-describedby", previous);
    else field.removeAttribute("aria-describedby");
  };
}
let serial = 0;
// Keep focus inside the containing dialog. A shift to the scrollbar or
// another control inside the list must not close it before a click fires.
export function picker(label, options, value, onChange) {
  const id = "picker-" + ++serial;
  const wrapper = node("div", null, "picker");
  const title = node("span", label);
  const trigger = button("", () => (list.hidden ? open() : close()));
  const list = node("div", null, "pick-list");
  title.id = id + "-label";
  trigger.id = id;
  trigger.setAttribute("aria-labelledby", title.id + " " + id);
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", id + "-list");
  list.id = id + "-list";
  list.role = "listbox";
  list.setAttribute("aria-labelledby", title.id);
  list.hidden = true;
  wrapper.append(title, trigger, list);
  const items = options.map(({ label, value: item }) => {
    const row = button(label, () => {
      value = item;
      sync();
      close();
      onChange?.(item);
    });
    row.role = "option";
    row.tabIndex = -1;
    list.append(row);
    return row;
  });
  function sync() {
    trigger.textContent = options.find((o) => o.value === value)?.label ?? "Choose";
    items.forEach((n, i) => n.setAttribute("aria-selected", String(options[i].value === value)));
  }
  function open() {
    const rect = trigger.getBoundingClientRect();
    const area = wrapper.closest("dialog")?.getBoundingClientRect();
    const below = Math.min(area?.bottom ?? innerHeight, innerHeight) - rect.bottom;
    const above = rect.top - (area?.top || 0);
    const flip = below < 260 && above > below;
    list.classList.toggle("above", flip);
    if (flip) list.style.bottom = rect.height + "px";
    else list.style.removeProperty("bottom");
    list.style.maxHeight = Math.min(300, Math.max(44, (flip ? above : below) - 8)) + "px";
    trigger.setAttribute("aria-expanded", "true");
    list.hidden = false;
    items[
      Math.max(
        0,
        options.findIndex((o) => o.value === value),
      )
    ]?.focus();
  }
  function close(restore = true) {
    list.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    if (restore) trigger.focus();
  }
  wrapper.onfocusout = (event) => {
    if (event.relatedTarget && !wrapper.contains(event.relatedTarget)) close(false);
  };
  wrapper.onkeydown = (event) => {
    const { key } = event;
    if (key === "Tab" && !list.hidden) return close();
    if (!["ArrowUp", "ArrowDown", "Home", "End", "Escape"].includes(key) || (key === "Escape" && list.hidden))
      return;
    event.preventDefault();
    event.stopPropagation();
    if (key === "Escape") return close();
    if (list.hidden) return open();
    const index = items.indexOf(document.activeElement);
    const next =
      key === "Home"
        ? 0
        : key === "End"
          ? items.length - 1
          : (index + (key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  };
  sync();
  Object.defineProperty(wrapper, "value", { get: () => value });
  wrapper.setValue = (next) => {
    value = next;
    sync();
  };
  wrapper.closeList = () => close(false);
  wrapper.focus = () => trigger.focus();
  return wrapper;
}
globalThis.document?.addEventListener(
  "pointerdown",
  (event) => {
    for (const list of document.querySelectorAll(".pick-list:not([hidden])")) {
      if (list.parentNode.contains(event.target)) continue;
      list.hidden = true;
      list.previousElementSibling.setAttribute("aria-expanded", "false");
    }
  },
  true,
);

// A drawer can stay the same width while the viewport crosses the breakpoint.
const reflowChoices = new WeakMap();
globalThis.matchMedia?.("(max-width: 480px)").addEventListener("change", () => {
  for (const field of document.querySelectorAll(".choice-field")) reflowChoices.get(field)?.();
});

// Both layouts share one value. Reflow must never fire an edit or a data request.
export function choiceGroup(label, options, initial, onChange, showLabel = false) {
  const field = node("div", null, "choice-field");
  const pills = node("div", null, "query-match");
  pills.role = "group";
  pills.setAttribute("aria-label", label);
  const select = picker(label, options, initial, choose);
  const caption = node("span", label);
  field.append(caption, pills, select);
  select.hidden = true;
  caption.hidden = !showLabel;
  const controls = options.map(({ label, value }) => button(label, () => choose(value)));
  pills.append(...controls);
  function sync(value) {
    controls.forEach((el, i) => el.setAttribute("aria-pressed", String(options[i].value === value)));
    select.setValue(value);
  }
  function choose(value) {
    sync(value);
    onChange(value);
  }
  sync(initial);
  function reflow() {
    if (!field.clientWidth) return;
    const compact = innerWidth <= 480 || !labelsFit();
    if (pills.hidden === compact) return;
    const focused = field.contains(document.activeElement);
    select.closeList();
    pills.hidden = compact;
    caption.hidden = compact || !showLabel;
    select.hidden = !compact;
    if (focused) (compact ? select : pills.querySelector("[aria-pressed=true]")).focus();
  }
  function labelsFit() {
    const hidden = pills.hidden;
    pills.classList.add("measure-choices");
    pills.hidden = false;
    const width = pills.offsetWidth;
    pills.hidden = hidden;
    pills.classList.remove("measure-choices");
    return width <= field.clientWidth;
  }
  reflowChoices.set(field, reflow);
  const observer = new ResizeObserver(reflow);
  observer.observe(field);
  field.setValue = sync;
  return field;
}
