import { el, button, label, input, picker, panel } from "./ui.js";
import { choices, confirmChange, copyId, detail, form, keyValue } from "./admin.js";

function problem(message, invalidControl) {
  throw Object.assign(Error(message), { invalidControl });
}

export function rolePolicy({ saved, update, permissions, note, group, line, entries, confirmTask }) {
  const initial = saved.temporaryRoles || {};
  const roles = new Map(Object.entries(initial));
  const interval = input(String(saved.reviewDays || 0), {
    type: "number",
    min: 0,
    max: 90,
    step: 1,
    required: "",
  });
  const rows = entries();
  const add = button("Add temporary role", "plus", () => edit());
  const review = label("Review interval (days)", interval);
  const view = panel("Temporary roles", "timeOnly", add, rows);
  const empty = note(
    permissions.length
      ? "No temporary roles."
      : "Add a module with business permissions before setting up delegation.",
  );
  const introduction = el(
    "div",
    { class: "data-row" },
    el(
      "div",
      { class: "stack" },
      note(
        "A second person approves each request. Temporary access can last up to 90 days. Set the review interval to 0 to require approval only once.",
      ),
      review,
      empty,
    ),
  );
  function effective(key, pending = roles, stack = new Set(), memo = new Map()) {
    if (memo.has(key)) return memo.get(key);
    if (stack.has(key) || !pending.has(key)) throw Error("Remove the circular or unknown parent role.");
    const role = pending.get(key);
    stack.add(key);
    const grants = new Set(role.permissions || []);
    for (const parent of role.inherits || [])
      for (const grant of effective(parent, pending, stack, memo)) grants.add(grant);
    stack.delete(key);
    if (grants.size > 128) throw Error("Use at most 128 permissions per temporary role.");
    memo.set(key, [...grants].sort());
    return memo.get(key);
  }
  function edit(key) {
    const current = roles.get(key);
    const name = input(key || "", { required: "", maxlength: 64 });
    name.disabled = !!current;
    const access = choices("Permissions", permissions, current?.permissions);
    const parents = [...roles.keys()].filter((k) => k !== key);
    const inherits = choices("Parent roles", parents, current?.inherits);
    form(
      current ? "Edit temporary role" : "Add temporary role",
      [
        label("Role name", name),
        note(
          "Choose exact business permissions or inherit them from other temporary roles. IAM permissions and wildcards are unavailable.",
        ),
        access.control,
        ...(parents.length ? [inherits.control] : []),
      ],
      current ? "Update role" : "Add role",
      async () => {
        const id = name.value.trim();
        if (!/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(id) || Object.hasOwn(Object.prototype, id))
          problem("Start with a letter. Use up to 64 letters, numbers, underscores or hyphens.", name);
        if (!current && roles.has(id)) problem("Choose an unused temporary role name.", name);
        const role = { permissions: access.values(), inherits: inherits.values() };
        if (!role.permissions.length && !role.inherits.length)
          throw Error("Select a permission or a parent role.");
        if (role.permissions.some((grant) => !permissions.includes(grant)))
          throw Error("Remove permissions that no longer exist in this project.");
        const next = new Map(roles).set(id, role);
        const memo = new Map();
        for (const k of next.keys()) effective(k, next, new Set(), memo);
        roles.set(id, role);
        draw();
        update();
      },
      { drawer: true },
    );
  }
  function remove(key) {
    confirmTask(
      "Remove 1 temporary role",
      [
        note(
          "Remove " +
            key +
            " from the draft. After saving and restarting the issuer, this role will no longer provide temporary permissions.",
        ),
      ],
      "Remove role",
      async () => {
        roles.delete(key);
        draw();
        update();
      },
    );
  }
  function draw() {
    rows.replaceChildren(introduction);
    add.disabled = !permissions.length || roles.size >= 64;
    review.hidden = interval.disabled = !roles.size;
    empty.hidden = !!roles.size;
    for (const [key, role] of roles) {
      const used = [...roles.keys()].filter((k) => roles.get(k).inherits?.includes(key));
      const discard = button("Remove", "trash", () => remove(key));
      discard.setAttribute("aria-label", "Remove " + key);
      discard.disabled = !!used.length;
      const configure = button("Edit", "sliders", () => edit(key));
      configure.setAttribute("aria-label", "Edit " + key);
      rows.append(
        line(
          key,
          [
            effective(key).join(", "),
            role.inherits?.length ? "Inherits " + role.inherits.join(", ") : "",
            used.length ? "Used by " + used.join(", ") + ". Remove that link first." : "",
          ]
            .filter(Boolean)
            .join(" · "),
          group(configure, discard),
        ),
      );
    }
  }
  draw();
  const days = () => (roles.size ? interval.valueAsNumber : 0);
  return {
    view,
    changed: () =>
      days() !== (saved.reviewDays || 0) ||
      JSON.stringify(Object.fromEntries(roles)) !== JSON.stringify(initial),
    values: () => ({ temporaryRoles: Object.fromEntries(roles), reviewDays: days() }),
    review: () => [
      ...[...roles.keys()].map((key) =>
        line(
          key + " · " + effective(key).join(", "),
          roles.get(key).inherits?.length
            ? "Inherits " + roles.get(key).inherits.join(", ")
            : "Explicit permissions",
        ),
      ),
      ...Object.keys(initial)
        .filter((key) => !roles.has(key))
        .map((key) => line("Remove " + key, "This role will stop providing temporary access.")),
      line(
        "Temporary role review",
        days() ? "Every " + days() + (days() === 1 ? " day" : " days") : "No periodic review",
      ),
    ],
  };
}

const note = (text) => el("p", { class: "adm-note" }, text);
const group = (...controls) => el("div", { class: "adm-actions" }, ...controls);
const datetime = (value) => new Date(value).toLocaleString();
const identifier = (name, id) => el("div", { class: "adm-value" }, el("small", {}, name), copyId(id));
const caseInput = () => input("", { maxlength: 80, required: "", placeholder: "CASE-123" });
function caseReason(field) {
  const value = field.value.trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.\/-]{2,79}$/.test(value))
    problem(
      "Enter a case reference of 3–80 letters, numbers or separators. Leave out personal details.",
      field,
    );
  return value;
}

export function userGrants({ row, record, access, account, request, commit, signal }) {
  const userId = row.userId;
  const canRequest = access.actor !== userId && access.requestable.length;
  if (!access.review && !canRequest) return;
  const trigger = button("Temporary access", "timeOnly", open);
  record.querySelector("footer").prepend(trigger);
  function open() {
    const identity = row.fullName || userId;
    const status = el("p", { role: "status" });
    const list = el("div", { class: "adm-main" });
    const actions = group();
    const drawer = detail("Temporary access", [
      keyValue("User", identity),
      identifier("User ID", userId),
      actions,
      status,
      list,
    ]);
    drawer.addEventListener(
      "close",
      () => {
        if (trigger.isConnected) trigger.focus({ preventScroll: true });
      },
      { once: true },
    );
    const active = () => drawer.open && record.open && !signal.aborted;
    const reload = button("Reload assignments", "refresh", () => load());
    if (canRequest) actions.append(button("Request access", "plus", propose));
    if (access.review) actions.append(reload);
    async function load(message = "") {
      list.replaceChildren();
      status.textContent = message;
      if (!access.review) {
        list.append(note("Only an access reviewer can inspect submitted requests."));
        return;
      }
      reload.disabled = true;
      list.append(note("Checking current assignments…"));
      try {
        const result = await request({ action: "review-access", userId, account }, drawer);
        if (!active()) return;
        if (result.userId !== userId) throw Error("The selected user changed. Reopen Users.");
        list.replaceChildren();
        if (!result.assignments.length) list.append(note("No current assignments."));
        for (const entry of result.assignments) showGrant(entry);
      } catch (e) {
        if (active()) list.replaceChildren(el("p", { role: "alert" }, e.message));
      } finally {
        reload.disabled = false;
      }
    }
    function scope(role, from, until, heading = true) {
      return [
        ...(heading ? [keyValue("Role", role)] : []),
        keyValue("Permissions", access.roles[role]?.join(", ") || "Role unavailable"),
        group(keyValue("Starts", datetime(from)), keyValue("Expires", datetime(until))),
      ];
    }
    async function submit(action, data, message) {
      if (!active()) throw Error("Reopen the active user before continuing.");
      const response = await commit({ action, account, userId, ...data });
      if (!response) {
        drawer.close();
        record.close();
        return;
      }
      if (active()) await load(message);
    }
    function propose() {
      let role = access.requestable[0];
      const summary = note(access.roles[role].join(", "));
      const roles = picker(
        "Temporary role",
        Object.fromEntries(access.requestable.map((name) => [name, name])),
        role,
        (name) => {
          role = name;
          summary.textContent = access.roles[name].join(", ");
        },
      );
      const hours = input("24", { type: "number", min: 1, max: 2160, step: 1, required: "" });
      const delay = input("0", { type: "number", min: 0, max: 2159, step: 1, required: "" });
      const reason = caseInput();
      form(
        "Request temporary access",
        [
          keyValue("User", identity),
          label("Temporary role", roles),
          summary,
          label("Start in (hours)", delay),
          label("Duration (hours)", hours),
          label("Case reference", reason),
          note("Use a case number without personal details. Another person must approve this request."),
        ],
        "Review request",
        async () => {
          if (hours.valueAsNumber + delay.valueAsNumber > 2160)
            problem("Choose an end time within the next 90 days.", hours);
          const reference = caseReason(reason);
          const start = Date.now() + delay.valueAsNumber * 3600000;
          const from = new Date(start).toISOString(),
            until = new Date(start + hours.valueAsNumber * 3600000).toISOString();
          if (
            !(await confirmChange(
              "Review 1 request",
              [
                keyValue("User", identity),
                keyValue("User ID", userId),
                ...scope(role, from, until),
                keyValue("Case", reference),
                note("Access stays pending until an independent reviewer approves it."),
              ],
              "Submit request",
            ))
          )
            return false;
          await submit("delegate", { role, from, until, reason: reference }, "Request submitted.");
        },
      );
    }
    function showGrant(entry) {
      const { role, state, assignmentId, stamp, reason, from, until, requestedBy } = entry;
      const independent = access.actor !== requestedBy && access.actor !== userId;
      const tools = group();
      const details = (heading = true) => [
        identifier("Assignment", assignmentId),
        ...scope(role, from, until, heading),
        identifier("Requested by", requestedBy),
        keyValue("Case", reason),
      ];
      const decision = (action, verb, message) => {
        tools.append(
          button(verb + " access", null, () => {
            const review = action === "renew-grant" ? caseInput() : undefined;
            form(
              verb + " temporary access",
              [
                keyValue("User", identity),
                keyValue("User ID", userId),
                ...details(),
                ...(review ? [label("Case reference", review)] : []),
                note(message),
              ],
              verb + " 1 grant",
              async () =>
                submit(
                  action,
                  {
                    assignmentId,
                    stamp,
                    ...(review ? { reason: caseReason(review) } : {}),
                  },
                  {
                    "approve-grant": "Access approved.",
                    "renew-grant": "Review recorded.",
                    "revoke-grant": "Access revoked.",
                  }[action],
                ),
            );
          }),
        );
      };
      if (state === "pending" && independent && access.approve && access.roles[role])
        decision(
          "approve-grant",
          "Approve",
          "The user must refresh the session after approval. Record and field rules still apply.",
        );
      if (
        state === "approved" &&
        independent &&
        access.renew &&
        !entry.emergency &&
        entry.reviewBy &&
        access.roles[role]
      )
        decision(
          "renew-grant",
          "Review",
          "A review keeps the original expiry time. It cannot extend this grant.",
        );
      if (access.revoke)
        decision(
          "revoke-grant",
          "Revoke",
          "This removes one assignment immediately. Permanent roles and other grants stay unchanged.",
        );
      list.append(
        panel(
          role,
          "timeOnly",
          el("span", { class: "adm-badge" }, state === "approved" ? "Approved" : "Pending"),
          el(
            "div",
            { class: "body" },
            ...details(false),
            entry.approvedBy ? identifier("Approved by", entry.approvedBy) : null,
            entry.reviewedBy ? identifier("Reviewed by", entry.reviewedBy) : null,
            entry.reviewReason ? keyValue("Review case", entry.reviewReason) : null,
            entry.reviewedAt ? keyValue("Last review", datetime(entry.reviewedAt)) : null,
            entry.reviewBy
              ? keyValue(entry.reviewDue ? "Review overdue" : "Review by", datetime(entry.reviewBy))
              : null,
            entry.reviewDue ? note("Access is paused until an independent review.") : null,
            state === "approved" && Date.parse(from) > Date.now()
              ? note("Access is scheduled to start later.")
              : null,
            state === "pending" && !independent
              ? note("The requester and recipient cannot approve this grant.")
              : null,
            tools.childElementCount ? tools : null,
          ),
        ),
      );
    }
    load();
  }
}
