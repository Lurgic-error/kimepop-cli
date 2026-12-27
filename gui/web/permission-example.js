import { responsiveChoices, button, checkbox, el, modal } from "./ui.js";

// Closed, disposable examples. Never load a user, seed role or actual record.
export function permissionExample({ route, revision, trigger, signal, check }) {
  const { scope, required, action } = route.example;
  const assigned = scope === "assigned",
    dual = required.length === 2;
  const facts = {
    grants: "none",
    principal: "human",
    creator: false,
    assignment: "none",
    humanGrant: assigned,
  };
  const answer = el("div", { role: "status", "aria-live": "polite", "aria-atomic": "true" });
  const error = el("p", { role: "alert" });
  const run = button("Check example", null, explain, "primary");
  let version = 0;
  function update(key, value) {
    if (facts[key] === value) return;
    facts[key] = value;
    version++;
    run.removeAttribute("aria-disabled");
    answer.replaceChildren();
  }
  function choice(label, key, options) {
    const buttons = options.map(([value, text]) =>
      button(text, null, () => {
        update(key, value);
        draw();
      }),
    );
    function draw() {
      buttons.forEach((b, i) => {
        const active = facts[key] === options[i][0];
        b.setAttribute("aria-pressed", String(active));
        b.tabIndex = active ? 0 : -1;
      });
    }
    draw();
    const group = el("div", { class: "views", role: "group", "aria-label": label }, ...buttons);
    group.onkeydown = (e) => {
      if (!buttons.includes(e.target)) return;
      if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
      e.preventDefault();
      const n = buttons.length,
        step = ["ArrowLeft", "ArrowUp"].includes(e.key) ? -1 : 1;
      const i = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : (buttons.indexOf(e.target) + n + step) % n;
      buttons[i].click();
      buttons[i].focus();
    };
    return el("div", { class: "control" }, el("span", {}, label), responsiveChoices(group));
  }

  const reasons = {
    route: "The example includes the required route permissions. No record scope is declared.",
    creator: "The example meets the route requirements and the actor created the record.",
    assigned: "The actor meets the route and human requirements and has an exact assignment for this record.",
    register: "The route requirements are met. The shared register allows this read.",
    service: "Assigned access requires a human principal. A service cannot qualify.",
    human: "Assigned access needs an explicit workflow:human grant, even for the creator.",
    assignment: "Another creator’s record needs an assignment for this exact record.",
    owner:
      action === "create"
        ? "The actor must create the record as themselves."
        : "Only the creator meets this record policy.",
  };
  async function explain() {
    // Preserve keyboard focus while checking. Native disabled buttons lose
    // focus, so guard repeat activation explicitly on this read-only action.
    if (run.hasAttribute("aria-disabled")) return;
    const attempt = ++version;
    const current = () => dialog.open && !signal.aborted && attempt === version;
    run.setAttribute("aria-disabled", "true");
    answer.textContent = "Checking saved rules…";
    error.textContent = "";
    try {
      const result = await check({ ...facts }, dialog);
      if (!current()) return;
      if (result.route !== route.id || result.revision !== revision || typeof result.allowed !== "boolean")
        throw Error();
      const reason =
        result.reason === "missing"
          ? "Missing " + result.missing.join(" and ") + "."
          : reasons[result.reason];
      if (!reason) throw Error();
      answer.replaceChildren(
        el("strong", {}, result.allowed ? "Allowed in this example" : "Denied in this example"),
        el("p", {}, reason),
      );
      answer.scrollIntoView({ block: "nearest" });
    } catch {
      if (!current()) return;
      answer.replaceChildren();
      error.textContent =
        "Couldn’t check this route. Refresh API documentation. If the issue persists, compare the saved policy with generated source.";
      error.scrollIntoView({ block: "nearest" });
    } finally {
      if (current()) run.removeAttribute("aria-disabled");
    }
  }
  const dialog = modal(
    "Explain access",
    el(
      "div",
      { class: "body" },
      el(
        "div",
        { class: "control" },
        el("code", {}, route.id),
        el("p", {}, "Requires ", el("strong", {}, required.join(" and ")), "."),
      ),
      el(
        "p",
        {},
        "Try a fictional request against saved rules. This never reads accounts or records, sends an API request or changes access.",
      ),
      choice("Route grants", "grants", [
        ["none", "None"],
        ["exact", "Exact"],
        ...(dual
          ? [
              ["action", "Action only"],
              ["read", "Read only"],
            ]
          : [["wildcard", "Wildcard"]]),
      ]),
      assigned
        ? choice("Request type", "principal", [
            ["human", "Human"],
            ["service", "Service"],
          ])
        : null,
      scope
        ? choice("Who is making the request?", "creator", [
            [true, "Creator"],
            [false, "Someone else"],
          ])
        : null,
      assigned
        ? choice("Assignment", "assignment", [
            ["none", "None"],
            ["matching", "This record"],
            ["other", "Other record"],
          ])
        : null,
      assigned
        ? checkbox("Include workflow:human", facts.humanGrant, (v) => update("humanGrant", v), true)
        : null,
      el(
        "p",
        { class: "adm-note" },
        "Advisory only. Live access also depends on authentication, tenant, stored assignments, field rules, workflow checks and custom code.",
      ),
      answer,
      error,
    ),
    el(
      "footer",
      {},
      button("Close example", null, () => dialog.close()),
      run,
    ),
  );
  dialog.className = "adm permission-example";
  const leave = () => dialog.close();
  signal.addEventListener("abort", leave, { once: true });
  dialog.addEventListener(
    "close",
    () => {
      signal.removeEventListener("abort", leave);
      if (trigger.isConnected && !signal.aborted) trigger.focus({ preventScroll: true });
    },
    { once: true },
  );
}
