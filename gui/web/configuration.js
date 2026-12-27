import { el, button } from "./ui.js";

// Only a random attempt ID is kept across reloads. Checks never resend
// credentials or the original request, even if the response went missing.
export function configurationChanges({ root, request, call, signal, resolved }) {
  const key = "kimepop.configuration." + location.hash;
  function pending() {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  }
  function forget(id) {
    if (pending() === id) sessionStorage.removeItem(key);
  }
  function recover(changeId, editor) {
    if (signal.aborted) return;
    const message = el("p", { role: "status" }, "Outcome unknown. Check this change before saving again.");
    const controls = el("div", { class: "data-actions" });
    const recovery = el(
      "div",
      { class: "configuration-recovery" },
      message,
      el("p", {}, "Attempt ID ", el("code", {}, changeId)),
      controls,
    );
    const lock = (locked) => {
      for (const section of root.querySelectorAll(":scope > section, :scope > form")) section.inert = locked;
    };
    const insert = () => {
      if (signal.aborted || pending() !== changeId) return;
      lock(true);
      root.prepend(recovery);
      lookup.focus();
    };
    let checking = false;
    async function check(cancel = false) {
      if (checking || pending() !== changeId) return;
      checking = true;
      for (const b of controls.children) b.disabled = true;
      message.textContent = cancel ? "Cancelling the unsent change…" : "Checking status…";
      let result;
      try {
        result = await request("/settings", {
          action: cancel ? "cancel-change" : "change-status",
          changeId,
          ...(cancel ? { confirmed: true } : {}),
        });
      } catch {
        message.textContent = "Status unavailable. Check again when the console is reachable.";
      } finally {
        checking = false;
        for (const b of controls.children) b.disabled = false;
      }
      if (signal.aborted || pending() !== changeId) return;
      if (!result) return lookup.focus();
      if (["saved", "newer", "rejected", "cancelled"].includes(result.status)) {
        forget(changeId);
        recovery.remove();
        lock(false);
        if (editor?.dialog.open && (result.status === "rejected" || result.status === "cancelled")) {
          editor.resume?.();
          editor.err.textContent =
            result.status === "cancelled"
              ? "Change cancelled. No settings were saved."
              : "The console rejected this change. Review the values before saving again.";
          editor.commit.hidden = false;
          editor.commit.disabled = false;
          editor.commit.focus();
          return;
        }
        editor?.dialog.close();
        return resolved(result);
      }
      message.textContent =
        result.status === "unreceived"
          ? "The console has not received this change. Check again or cancel it before editing."
          : result.status === "running"
            ? "Running. This change is still being processed."
            : "Outcome unknown. Check again before saving.";
      controls.replaceChildren(lookup);
      if (result.status === "unreceived")
        controls.append(button("Cancel unsent change", null, () => check(true)));
      lookup.focus();
    }
    const lookup = button("Check status", "refresh", () => check());
    controls.append(lookup);
    if (editor?.dialog.open) {
      editor.commit.hidden = true;
      editor.err.textContent = "";
      editor.err.before(recovery);
      editor.dialog.addEventListener("close", insert, { once: true });
      lookup.focus();
    } else insert();
  }
  function save(action, values, success) {
    return async (editor) => {
      const previous = pending();
      if (previous) {
        recover(previous, editor);
        return "unconfirmed";
      }
      const changeId = crypto.randomUUID();
      try {
        sessionStorage.setItem(key, changeId);
      } catch {
        throw Object.assign(Error("Enable session storage to verify this change."), { httpStatus: 422 });
      }
      let data;
      const fields = [...editor.dialog.querySelectorAll("input:not([readonly])")];
      editor.resume = () => {
        for (const field of fields) field.readOnly = false;
      };
      for (const field of fields) field.readOnly = true;
      try {
        data = await call(action, { ...values(), confirmed: true, changeId });
      } catch (e) {
        if ([403, 409, 422].includes(e.httpStatus)) {
          forget(changeId);
          editor.resume();
          throw e;
        }
        recover(changeId, editor);
        return "unconfirmed";
      }
      forget(changeId);
      if (!signal.aborted) await resolved({ status: "saved", action }, success(data));
    };
  }
  return { save, pending, recover };
}
