import { el, checkbox, panel, input, label } from "./ui.js";

const fields = {
  perUser: "Requests per user",
  perEndpoint: "Requests per endpoint",
  perTenant: "Requests per tenant",
};

const note = (text, attrs) => el("p", { class: "data-note", ...attrs }, text);

// Use the Environment editor's existing dirty-state guard, confirmation and
// receipt. Do not copy operator configuration into the browser.
export function requestLimitEditor({ source, limits }, update, mongo) {
  const controls = {};
  const body = el("div", { class: "body" });
  const view = panel("API request limits", "sliders", null, body);
  const existing = Object.keys(limits).length > 0;
  if (source === "external" || source === "upgrade" || source === "conflict") {
    const messages = {
      external: "The launch environment controls request limits for this service.",
      upgrade: "Upgrade this service to configure request limits. Saved limits require a compatible runtime.",
      conflict: "A launch policy and local limits both exist. Remove one before starting this service.",
    };
    body.append(note(messages[source]));
    let clear;
    if (existing) {
      for (const [key, value] of Object.entries(limits))
        body.append(note(fields[key] + " · " + value + " per minute saved locally"));
      const remove = checkbox("Remove local request limits", false, update, true);
      clear = remove.querySelector("input");
      body.append(remove);
    }
    return { view, patch: () => (clear?.checked ? {} : undefined), validate: () => true };
  }

  const grid = el("div", { class: "data-grid" });
  const error = el("p", { role: "alert", id: "request-limits-error" });
  let invalid;
  function clearError() {
    if (invalid) invalid.removeAttribute("aria-invalid");
    invalid = null;
    error.textContent = "";
  }
  for (const [key, title] of Object.entries(fields)) {
    const control = input(String(limits[key] ?? ""), {
      inputmode: "numeric",
      placeholder: "No limit",
      "aria-describedby": "request-limits-description request-limits-error",
      oninput: () => {
        if (invalid === control) clearError();
      },
    });
    grid.append(label(title, control));
    controls[key] = control;
  }
  body.append(
    note(
      "Set the number of requests allowed per minute on generated module routes. Leave a field blank for no limit.",
      { id: "request-limits-description" },
    ),
    grid,
    error,
    note(
      "The endpoint limit covers all record IDs for the same route. Without a tenant, the tenant limit applies to the whole service.",
    ),
  );
  if (mongo) body.append(note("MongoDB requires a replica set or a sharded cluster to enforce limits."));
  function patch() {
    const rows = Object.entries(controls);
    if (!rows.some(([key, control]) => control.value !== String(limits[key] ?? ""))) return;
    return Object.fromEntries(
      rows
        .filter(([, control]) => control.value !== "")
        .map(([key, control]) => [key, Number(control.value)]),
    );
  }
  function validate() {
    clearError();
    for (const [key, control] of Object.entries(controls)) {
      if (!control.value || (/^[1-9][0-9]{0,9}$/.test(control.value) && Number(control.value) <= 2 ** 30))
        continue;
      error.textContent =
        fields[key] + " must be a whole number from 1 to 1,073,741,824. Clear the field for no limit.";
      invalid = control;
      control.setAttribute("aria-invalid", "true");
      control.focus();
      return false;
    }
    return true;
  }
  return { view, patch, validate };
}

export function requestLimitReview(before, after, line) {
  return Object.entries(fields)
    .filter(([key]) => before[key] !== after[key])
    .map(([key, title]) =>
      line(
        title,
        !after[key]
          ? "Remove limit of " + before[key] + " per minute"
          : (before[key] ? before[key] + " → " : "") + after[key] + " per minute",
      ),
    );
}
