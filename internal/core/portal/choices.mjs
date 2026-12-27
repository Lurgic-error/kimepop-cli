// Enhance the buttons supplied by the caller. Only an explicit user choice
// delegates to the original action, which owns authorization and loading.
export function choiceGroup(group, placeholder) {
  const wrapper = document.createElement("div");
  wrapper.className = "kp-choices";
  group.before(wrapper);
  const field = document.createElement("label");
  const menu = document.createElement("select");
  menu.setAttribute("aria-label", group.getAttribute("aria-label"));
  field.hidden = true;
  field.append(menu);
  wrapper.append(group, field);
  const buttons = () => Array.from(group.children);
  function current() {
    return group.querySelector("[aria-pressed=true], [aria-current=page], [aria-current=true]");
  }
  function sync() {
    menu.value = String(buttons().indexOf(current()));
  }
  function layout() {
    if (!wrapper.clientWidth) return;
    const compact = window.innerWidth <= 480 || wrapper.clientWidth < minimum;
    if (group.hidden === compact) return;
    const transfer = wrapper.contains(document.activeElement);
    group.hidden = compact;
    field.hidden = !compact;
    if (transfer) (compact ? menu : current() || group.firstElementChild)?.focus({ preventScroll: true });
  }
  menu.onchange = () => {
    const target = group.children[Number(menu.value)];
    if (target && !target.disabled && current() !== target) target.click();
    sync();
  };
  let minimum = 0;
  matchMedia("(max-width: 480px)").addEventListener("change", layout);
  const observer = new ResizeObserver(() => {
    // Measure each label at its intrinsic size. The offscreen measurement
    // is synchronous, does not move focus and adds no duplicate controls.
    if (!wrapper.clientWidth) return;
    const wasHidden = group.hidden;
    group.hidden = false;
    group.classList.add("measure");
    minimum = group.scrollWidth + 2;
    group.classList.remove("measure");
    group.hidden = wasHidden;
    layout();
  });
  function rebuild() {
    const items = buttons();
    observer.disconnect();
    menu.replaceChildren();
    wrapper.hidden = !items.length;
    if (!items.length) return;
    if (placeholder) {
      const prompt = new Option(placeholder, "-1");
      prompt.disabled = true;
      menu.add(prompt);
    }
    for (const [index, button] of items.entries()) {
      const option = new Option(button.textContent, String(index));
      option.disabled = button.disabled;
      menu.add(option);
    }
    sync();
    observer.observe(wrapper);
  }
  return { rebuild, sync };
}
