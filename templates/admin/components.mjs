// Register reviewed, service-owned controls here. Layouts can reference keys
// in this registry. They never supply code, arbitrary URLs or HTML.
import { input, node } from "./controls.mjs";
import { t } from "./i18n.mjs";

let counterNumber = 0;
export const components = new Map([
  [
    "Counted paragraph",
    {
      types: ["text", "string"],
      render(label, initial) {
        const wrapper = node("div", null, "counted");
        const caption = input(label, "textarea", initial);
        const control = caption.lastElementChild;
        const counter = node("small");
        counter.id = "character-count-" + ++counterNumber;
        control.setAttribute("aria-describedby", counter.id);
        const count = () =>
          (counter.textContent = t("{count} characters", { count: [...control.value].length }));
        control.addEventListener("input", count);
        count();
        wrapper.append(caption, counter);
        return { wrapper, control };
      },
    },
  ],
]);
