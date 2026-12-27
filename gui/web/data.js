import {
  el,
  workflowState,
  button,
  panel,
  modal,
  guardDialog,
  guardEditor,
  input,
  picker,
  label,
  notify,
  checkbox,
} from "./ui.js";
import { databases } from "./design.mjs";
import { configurationChanges } from "./configuration.js";
import { requestLimitEditor, requestLimitReview } from "./request-limits.js";
import { oidcEditor, oidcReview, oidcSummary } from "./oidc-access.js";
import { databaseInspector, dictionaryFields, profileFacts, versionComparison } from "./db-review.js";

const note = (text) => el("p", { class: "data-note" }, text);
const group = (...controls) => el("div", { class: "data-actions" }, ...controls);
const block = (...children) => el("div", { class: "body" }, ...children);
const entries = (...rows) => el("div", { class: "data-list" }, ...rows);
const line = (title, detail, actions) =>
  el("div", { class: "data-row" }, el("div", {}, el("strong", {}, title), note(detail)), actions);

function restoreVersion(job, historical = false, live = false) {
  const { state, source, snapshot, project, first } = job.versionCheck || {};
  let title = "Migration history not verified";
  let guidance = (source === "changed" ? "The project changed after this backup. " : "") +
    "Check the restored copy with the original service and migration files before use.";
  const subject = live ? "Copy" : "Snapshot";
  const explanation = {
    "no-source": ["No migration files", "Open the project version that created this backup. Older releases may have no migration files. Verify the copy with the original service before use."],
    "invalid-source": ["Migration files need review", "Recover the full, unedited sequence of revisions before comparing."],
    "no-history": ["No applied history", "Confirm which service initialized this copy before starting a migration."],
    "invalid-history": ["History cannot be verified", "Check the project identity and the order of applied revisions. Keep the copy offline."],
    "in-use": ["Copy changed during the check", "Close other connections to this copy and check again."],
    limit: ["Review limit reached", "Use the matching service’s migration tools to inspect this copy separately."],
    denied: ["Read access denied", "Ask the database administrator for permission to read migration history."],
    unavailable: ["Copy unavailable", "Check the restored database and saved connection, then try again."],
  };
  if (live && Object.hasOwn(explanation, state)) [title, guidance] = explanation[state];
  if (Number.isSafeInteger(snapshot) && Number.isSafeInteger(project)) {
    const counts = subject + " revision " + snapshot + " · Project revision " + project + ". ";
    if (state === "match") {
      title = "Revision files match";
      guidance = (source === "changed" ? "Project files changed since backup. " : "") +
        "Both reach revision " + project + ". Verify the restored schema and data before use.";
    } else if (state === "behind") {
      title = subject + " is behind";
      guidance = counts + "Review missing revisions in order, starting with revision " + (snapshot + 1) + ".";
    } else if (state === "ahead") {
      title = subject + " is ahead";
      guidance = counts + "Open the matching project version before using this copy.";
    } else if (state === "diverged" && Number.isSafeInteger(first)) {
      title = "Revision " + first + " differs";
      guidance = counts + "Keep the copy offline until you recover the original migration files.";
    }
  }
  return el("div", { class: "restore-version" },
    el("strong", {}, (historical ? "At restore review · " : "") + title), note(guidance));
}

const envLabels = {
  AUTH_MODE: "Authentication",
  TENANT_ID: "Tenant ID",
  JWT_ISSUER: "JWT issuer",
  JWT_AUDIENCE: "JWT audience",
  SERVICE_PURPOSE: "Service purpose",
  SERVICE_SUBJECTS: "Service subjects",
  API_PREFIX: "API prefix",
  PORT: "Port",
  LOG_LEVEL: "Log level",
  JWT_SECRET: "JWT signing secret",
  JWT_REFRESH_SECRET: "Refresh secret",
  ENCRYPTION_KEY: "Encryption key",
  KIMEPOP_FIELD_KEY: "Field encryption key",
};
const secrets = ["JWT_SECRET", "JWT_REFRESH_SECRET", "ENCRYPTION_KEY", "KIMEPOP_FIELD_KEY"];
// Match the encodings used by tenant-deployments. The draft stays in the
// password input until the existing review-and-save flow submits it.
function privateValue(key) {
  const encoded = key === "ENCRYPTION_KEY" || key === "KIMEPOP_FIELD_KEY";
  const bytes = crypto.getRandomValues(new Uint8Array(encoded ? 32 : 48));
  const value = btoa(String.fromCharCode(...bytes));
  return encoded ? value : value.replaceAll("+", "-").replaceAll("/", "_");
}
function validFieldKey(value) {
  try {
    const bytes = atob(value);
    return bytes.length === 32 && btoa(bytes) === value;
  } catch {
    return false;
  }
}
const replacementEffect = {
  JWT_SECRET:
    "Existing tokens may stop working. Users may need to sign in again. Update connected services together.",
  JWT_REFRESH_SECRET: "Applications using this secret may reject older refresh tokens.",
  ENCRYPTION_KEY:
    "Keep a secure backup of the old key. Replacing it can make existing encrypted data unreadable.",
};
const idKey = "kimepop.database.";
function confirmTask(title, content, verb, fn) {
  const err = el("p", { role: "alert" });
  const dialog = content[0]?.classList.contains("data-list")
    ? modal(title, content[0], block(...content.slice(1), err))
    : modal(title, block(...content, err));
  dialog.classList.add("data-confirm");
  const back = button("Cancel", null, () => dialog.close());
  const close = dialog.querySelector("header button");
  const commit = button(
    verb,
    "check",
    async () => {
      close.disabled = back.disabled = commit.disabled = true;
      const cancel = dialog.oncancel;
      dialog.oncancel = (e) => e.preventDefault();
      err.textContent = "Running…";
      try {
        const result = await fn({ dialog, commit, err });
        if (result === "unconfirmed") return;
        if (result === false) {
          commit.disabled = false;
          err.textContent = "";
          return;
        }
        dialog.close();
      } catch (e) {
        err.textContent = e.message;
        commit.disabled = !e.httpStatus;
        if (!e.httpStatus) err.textContent += " Check saved state before trying again.";
        err.tabIndex = -1;
        err.focus({ preventScroll: true });
        err.scrollIntoView({ block: "center" });
      } finally {
        back.disabled = close.disabled = false;
        dialog.oncancel = cancel;
      }
    },
    "primary",
  );
  dialog.append(el("footer", {}, back, commit));
  return dialog;
}
export async function renderData(ctx) {
  const { root, view, request, go, signal, workspace, design } = ctx;
  root.classList.add("data-page");
  const policyOnly = view === "account-policy";
  const environment = view === "environment" || policyOnly;
  const api = (action, params = {}) =>
    request(environment ? "/settings" : "/database", { action, ...params });
  let state, rolePolicy,
    dirty = false;
  const alert = el("div", { role: "alert" });
  const notice = el("div", { role: "status" });
  const key = idKey + location.hash + (new URLSearchParams(location.search).get("service") || "");
  const pending = () => {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  };
  const read = async (message = "") => {
    notice.replaceChildren(workflowState("loading","Loading project settings…",design.name+" · Reading saved configuration."));
    alert.replaceChildren();
    try {
      state = await api("read");
      if (environment && state.temporaryPermissions)
        ({ rolePolicy } = await import("./temporary-access.js"));
      if (signal.aborted) return;
      root.replaceChildren(notice, alert);
      notice.textContent = message;
      if (environment) settings();
      else {
        const identity = state.profiles.find((p) => p.id === state.active)?.name || "Project environment";
        if (view !== "connections") root.append(
          el(
            "div",
            { class: "data-identity" },
            el("strong", {}, databases[state.driver]),
            el("span", {}, identity),
            view === "connections" ? null : button("Connections", "db", () => go("connections"), "plain"),
          ),
        );
        if (view === "connections") connections();
        if (view === "backups") backups();
        if (view === "migrations") await migrations();
        if (pending()) await lookup(pending());
      }
    } catch (e) {
      if(signal.aborted)return;
      notice.textContent = "";
      if (!environment && pending() && e.httpStatus === 409) return lookup(pending());
      alert.replaceChildren(
        workflowState("error","Settings unavailable", e.httpStatus?e.message:"Check the local builder connection and reload the saved settings.",[
          button("Reload settings", "refresh", () => read())]),
      );
    }
  };
  root.append(notice, alert);
  const call = (action, params = {}) => api(action, { revision: state.revision, ...params });
  const changes = configurationChanges({
    root,
    request,
    call,
    signal,
    async resolved(result, text) {
      if (result.status === "rejected" || result.status === "cancelled") {
        const message =
          result.status === "cancelled"
            ? "Change cancelled. No settings were saved."
            : "The console rejected this change. Review the values before saving again.";
        if (state) notice.textContent = message;
        else await read(message);
      } else {
        dirty = false;
        await read(
          text ||
            (result.status === "newer"
              ? "Change saved. A later edit is shown."
              : result.action === "update"
                ? "Settings saved"
                : "Connection change saved"),
        );
      }
      notice.tabIndex = -1;
      notice.focus();
    },
  });
  const guarded = (fn) => async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    alert.replaceChildren();
    try {
      await fn();
    } catch (err) {
      alert.textContent = err.message;
      alert.scrollIntoView({ block: "nearest" });
    } finally {
      btn.disabled = false;
    }
  };
  function settings() {
    const controls = {},
      values = state.values;
    const keyStatus = state.fieldProtection;
    const secretLabel = (key) =>
      keyStatus && key === "ENCRYPTION_KEY" ? "Application encryption key" : envLabels[key];
    const keyHints = {
      required: "Use the original field key for existing data. For a new database, generate a key or enter 32 random bytes encoded as Base64.",
      configured: "Keep a secure backup of your field key. Changing it requires a separate data migration.",
      external: "This service manages field keys through its launch configuration. Check the key provider before starting it.",
      invalid: "The configured field key is invalid. Restore the original Base64 key at its source before starting the service.",
    };
    const keyError = el("p", { id: "field-key-error", role: "alert", hidden: "" });
    const privateKeys = secrets.filter((key) => {
      if (state.oidcAccess && key.startsWith("JWT_")) return false;
      if (key === "JWT_SECRET" && state.binding?.isolated) return false;
      if (key === "KIMEPOP_FIELD_KEY") return keyStatus === "required" || keyStatus === "configured";
      if (key === "ENCRYPTION_KEY" && keyStatus) return state.secrets.includes(key);
      return true;
    });
    const form = el("form", { class: "data-settings" });
    const provider = !policyOnly && state.oidcAccess ? oidcEditor(state.oidcAccess, update) : null;
    const traffic = !policyOnly && state.requestLimits
      ? requestLimitEditor(state.requestLimits, update,
          (design.runtime === "go" ? design.database : design.nodeDatabase) === "mongodb")
      : null;
    const refreshRemoval =
      !policyOnly && !provider && !state.binding && !workspace.deployment && state.overrides.includes("JWT_REFRESH_SECRET")
        ? checkbox("Remove refresh secret override", false, update, true)
        : null;
    const removeRefresh = refreshRemoval?.querySelector("input");
    if (removeRefresh) removeRefresh.setAttribute("aria-describedby", "refresh-removal-effect");
    const generated = new Set();
    const generators = new Map();
    const generation = el("p", { role: "status", class: "private-status" });
    const signingNote = () =>
      state.signing === "mounted"
        ? note("The signing key comes from a mounted file. Manage it at the source.")
        : state.signing === "shared" && !design.enterprise
          ? note(
              "Use the same signing secret for your identity service and its consumers. Enter it from your secret manager.",
            )
          : null;
    const effect = (key) =>
      (state.overrides.includes(key)
        ? "This replaces the saved value for "
        : "This overrides the inherited value for ") +
      design.name +
      ". " +
      replacementEffect[key];
    function privateField(key, field) {
      const name = secretLabel(key);
      const saved = state.secrets.includes(key);
      const id = "private-" + key;
      field.id = id;
      field.placeholder = saved
        ? state.overrides.includes(key)
          ? "Configured"
          : "Inherited"
        : "Not configured";
      const pair = el("div", { class: "private-actions" }, field);
      const control = el("div", { class: "control private-control" }, el("label", { for: id }, name), pair);
      if (key === "KIMEPOP_FIELD_KEY") {
        field.setAttribute("aria-describedby", "field-key-hint field-key-error");
        control.append(keyError);
        if (saved) {
          field.readOnly = true;
          return control;
        }
        field.addEventListener("input", () => {
          keyError.hidden = true;
          keyError.textContent = "";
          field.removeAttribute("aria-invalid");
        });
      }
      if (key === "JWT_SECRET" && state.signing === "mounted") {
        field.readOnly = true;
        field.placeholder = "Mounted file";
      }
      if (state.binding || (key === "JWT_SECRET" && state.signing !== "local")) return control;
      function generate() {
        if (field.disabled || field.value || changes.pending()) return;
        try {
          field.value = privateValue(key);
        } catch {
          alert.textContent =
            "Could not generate a value in this browser. Enter a value from your secret manager.";
          alert.tabIndex = -1;
          alert.focus();
          return;
        }
        generated.add(key);
        update();
      }
      const action = button("Generate", null, () => {
        if (generated.has(key)) {
          field.value = "";
          generated.delete(key);
          update();
        } else if (saved) {
          confirmTask(
            "Replace " + name + "?",
            [
              note(effect(key)),
              note("Generate a private draft now. You’ll review the change before saving."),
            ],
            "Generate replacement",
            generate,
          );
        } else generate();
      });
      pair.append(action);
      field.addEventListener("input", () => generated.delete(key));
      generators.set(key, () => {
        const draft = generated.has(key);
        const verb = draft ? "Clear" : saved ? "Replace" : "Generate";
        const subject = key === "JWT_SECRET" ? name : name.toLowerCase();
        action.querySelector("span").textContent = verb;
        action.setAttribute("aria-label", verb + (draft ? " generated " : " ") + subject);
        action.disabled = field.disabled || (!!field.value && !draft);
      });
      return control;
    }
    const groupFields = (keys) =>
      el(
        "div",
        { class: "data-grid" },
        ...keys.map((k) => {
          if (
            state.binding?.isolated &&
            ["AUTH_MODE", "TENANT_ID", "SERVICE_PURPOSE", "JWT_ISSUER", "JWT_AUDIENCE"].includes(k)
          ) {
            return label(envLabels[k], input(values[k], { readonly: "", title: "Fixed for this tenant" }));
          }
          const secret = secrets.includes(k);
          const choices =
            k === "AUTH_MODE"
              ? { "": "Inherit", jwt: "JWT" }
              : k === "LOG_LEVEL"
                ? Object.fromEntries(
                    ["", "error", "warn", "info", "debug", "trace", "silent"].map((v) => [v, v || "Inherit"]),
                  )
                : null;
          const current = values[k] || "";
          const selected = choices && Object.hasOwn(choices, current) ? current : "";
          controls[k] = choices
            ? { value: selected }
            : input(secret ? "" : current, {
                maxlength: 2048,
                ...(secret
                  ? {
                      type: "password",
                      autocomplete: "new-password",
                    }
                  : { placeholder: "Inherit" }),
              });
          if (secret) return privateField(k, controls[k]);
          if (k === "PORT") controls[k].setAttribute("aria-describedby", "managed-port-note");
          const field = choices
            ? picker(envLabels[k], choices, selected, (v) => {
                controls[k].value = v;
                update();
              })
            : controls[k];
          return label(envLabels[k], field);
        }),
      );
    let policyPatch = () => undefined, temporary;
    const policyLabels = {
      sessionLimit: "Concurrent sessions",
      idleMinutes: "Idle timeout (minutes)",
      passwordLength: "Minimum password length",
      passwordHistory: "Previous passwords blocked",
      enableMfa: "Authenticator enrollment",
      passkeyOrigin: "Passkey origin",
    };
    function policyPanel() {
      const saved = state.policy;
      if (saved.external)
        return panel(
          "Account policy",
          "secret",
          null,
          block(
            note(
              "Managed through KIMEPOP_ACCOUNT_POLICY in the launch environment. Update the policy at its source.",
            ),
          ),
        );
      const fields = {};
      let enabled = saved.enabled,
        enableMfa = !!saved.enableMfa;
      const limits = el("div", { class: "data-grid" });
      for (const [k, min, max, initial] of [
        ["sessionLimit", 1, 100, 3],
        ["idleMinutes", 1, 43200, 30],
        ["passwordLength", 12, 256, 14],
        ["passwordHistory", 0, 10, 3],
      ]) {
        const v = input(String(saved[k] ?? initial), { type: "number", min, max, step: 1, required: "" });
        limits.append(label(policyLabels[k], v));
        fields[k] = v;
      }
      const factor = checkbox(
        "Enable authenticator enrollment",
        enableMfa,
        (v) => {
          enableMfa = v;
          update();
        },
        true,
      );
      factor.querySelector("input").disabled = enableMfa;
      let passkeyOrigin = saved.passkeyOrigin;
      const secure = location.protocol === "https:" && location.hostname === "localhost";
      const current = saved.passkeyOrigin === location.origin;
      const passkeys = checkbox(
        saved.passkeyOrigin && !current ? "Move passkeys to this console" : "Enable passkeys",
        current,
        (v) => {
          passkeyOrigin = v ? location.origin : saved.passkeyOrigin;
          update();
        },
        true,
      );
      passkeys.querySelector("input").disabled = !secure || current;
      const details = block(
        limits,
        factor,
        note(
          enableMfa
            ? "The encryption key stays in private local settings. Keep a protected backup with your recovery plan."
            : "Enabling enrollment creates a private encryption key. Back up the private console directory before users enroll. The key cannot be replaced here.",
        ),
        passkeys,
        note(
          !secure
            ? "Open this project with a trusted HTTPS localhost certificate to manage passkeys." +
                (saved.passkeyOrigin ? " Current origin · " + saved.passkeyOrigin : "")
            : current
              ? "Users can register a passkey in My account at " + location.origin + "."
              : saved.passkeyOrigin
                ? "Moving from " +
                  saved.passkeyOrigin +
                  " to " +
                  location.origin +
                  " stops passkey access at the old origin."
                : "Use " +
                  location.origin +
                  " for passkey registration and sign-in. Keep the same port when reopening the console.",
        ),
      );
      if (rolePolicy && state.temporaryPermissions) {
        temporary = rolePolicy({
          saved, update, permissions: state.temporaryPermissions, note, group, line, entries, confirmTask,
        });
        temporary.view.hidden = !enabled;
      }
      details.hidden = !enabled;
      const toggle = checkbox(
        "Enable account policy",
        enabled,
        (v) => {
          enabled = v;
          details.hidden = !v;
          if (temporary) temporary.view.hidden = !v;
          update();
        },
        true,
      );
      toggle.querySelector("input").disabled = enabled;
      policyPatch = () => {
        if (!enabled) return;
        const policy = { enableMfa };
        if (passkeyOrigin && passkeyOrigin !== saved.passkeyOrigin) policy.passkeyOrigin = passkeyOrigin;
        for (const [k, v] of Object.entries(fields))
          policy[k] = v.value.trim() === "" ? null : Number(v.value);
        if (temporary?.changed()) Object.assign(policy, temporary.values());
        if (Object.keys(policy).some((k) => policy[k] !== saved[k])) return policy;
      };
      return panel(
        policyOnly ? "Sessions & passwords" : "Account policy",
        "secret",
        toggle,
        block(
          note(
            design.runtime === "node"
              ? (design.nodeDatabase === "mongodb"
                  ? "Use a MongoDB replica set."
                  : "SQL issuers require account policy before startup.") +
                  " Install the Node.js dependencies before activation. Back up the private policy securely. Removing it prevents the issuer from starting."
              : "Limit signed-in sessions and password reuse for this Go IAM service. Once enabled, the policy remains active.",
          ),
          details,
        ),
      );
    }
    function edits() {
      return Object.fromEntries(
        Object.keys(controls).flatMap((k) => {
          if (k === "JWT_REFRESH_SECRET" && removeRefresh?.checked) return [[k, ""]];
          const value = controls[k].value;
          if (
            (secrets.includes(k) && !value) ||
            (k === "AUTH_MODE" && value === "" && values[k] !== "jwt") ||
            value === (values[k] || "")
          )
            return [];
          return [[k, value]];
        }),
      );
    }
    function update() {
      if (removeRefresh) {
        const refresh = controls.JWT_REFRESH_SECRET;
        removeRefresh.disabled = !!refresh.value;
        refresh.disabled = removeRefresh.checked;
        refresh.placeholder = removeRefresh.checked ? "Removal pending" : "Configured";
      }
      for (const render of generators.values()) render();
      generation.textContent = generated.size
        ? "Generated locally. Review settings to save the new " +
          (generated.size === 1 ? "value." : "values.")
        : "";
      dirty = Object.keys(edits()).length > 0 || !!policyPatch() || !!traffic?.patch() || !!provider?.patch();
      review.disabled = !dirty;
      reset.disabled = !dirty;
    }
    const reset = button("Reset", null, () => {
      dirty = false;
      read();
    });
    const review = button(
      "Review settings",
      "check",
      () => {
        const patch = edits();
        if (patch.KIMEPOP_FIELD_KEY && !validFieldKey(patch.KIMEPOP_FIELD_KEY)) {
          keyError.textContent = "Enter a standard Base64 key containing exactly 32 bytes.";
          keyError.hidden = false;
          controls.KIMEPOP_FIELD_KEY.setAttribute("aria-invalid", "true");
          controls.KIMEPOP_FIELD_KEY.focus();
          return;
        }
        if (traffic && !traffic.validate()) return;
        if (provider && !provider.validate()) return;
        const oidcPermissions = provider?.patch();
        const requestLimits = traffic?.patch();
        const policy = policyPatch();
        if (policy) {
          const invalid = [...form.querySelectorAll('input[type="number"]')].find(
            (el) => !el.checkValidity(),
          );
          if (invalid) {
            invalid.reportValidity();
            return;
          }
        }
        const removingRefresh = patch.JWT_REFRESH_SECRET === "";
        const replacements = secrets.filter((k) => patch[k] && state.secrets.includes(k));
        const rotations = replacements.filter((k) => generated.has(k)).length;
        const content = Object.entries(patch).map(([k, v]) => {
          if (k === "JWT_REFRESH_SECRET" && removingRefresh)
            return line(envLabels[k], "Remove local override");
          if (secrets.includes(k)) {
            const verb = replacements.includes(k) ? "Replace" : "Set";
            return line(secretLabel(k), verb + (generated.has(k) ? " generated secret" : " secret"));
          }
          return line(envLabels[k], v || "Inherit");
        });
        if (requestLimits) content.push(...requestLimitReview(state.requestLimits.limits, requestLimits, line));
        if (oidcPermissions)
          content.push(...oidcReview(design.name, state.oidcAccess.selected, oidcPermissions, line, state.oidcAccess.machines));
        if (policy)
          for (const [key, value] of Object.entries(policy)) {
            if (key === "reviewDays") continue;
            if (key === "temporaryRoles") {
              content.push(...temporary.review());
              continue;
            }
            content.push(
              line(
                policyLabels[key],
                typeof value === "boolean" ? (value ? "Enabled" : "Off") : String(value),
              ),
            );
          }
        confirmTask(
          "Review " + content.length + (content.length === 1 ? " setting" : " settings"),
          [
            entries(...content),
            ...(oidcPermissions
              ? [note("OpenID Connect will accept " + oidcSummary(oidcPermissions) +
                " on the next start of " + design.name + ". The provider must still grant access.")]
              : []),
            ...(patch.KIMEPOP_FIELD_KEY
              ? [note("Set the field key for " + design.name + ". Existing records need their original key. Back up the key securely before moving this database.")]
              : []),
            ...replacements.map((k) => note(secretLabel(k) + ". " + effect(k))),
            ...(removingRefresh
              ? [
                  note(
                    "Remove the saved refresh secret for " +
                      design.name +
                      ". On next launch, the service will inherit the host or .env value if present. Otherwise this variable will be unset.",
                  ),
                ]
              : []),
            ...(policy
              ? [
                  note(
                    "Policy changes affect all accounts in " +
                      design.name +
                      ". Enabling session checks requires users to sign in again.",
                  ),
                ]
              : []),
            removingRefresh && content.length === 1
              ? null
              : note("These local overrides apply the next time the console starts a process."),
          ],
          removingRefresh
            ? content.length === 1
              ? "Remove override"
              : "Save settings and remove override"
            : rotations
              ? "Save settings and replace " + rotations + (rotations === 1 ? " secret" : " secrets")
              : "Save settings",
          changes.save(
            "update",
            () => ({ values: patch, policy, requestLimits, oidcPermissions }),
            () => "Settings saved",
          ),
        );
      },
      "primary",
    );
    form.oninput = update;
    form.onsubmit = (e) => e.preventDefault();
    if (policyOnly) {
      if (!state.policy) {
        root.append(
          panel(
            "Identity provider",
            "encrypted",
            null,
            block(
              note(
                "Manage account policy in the service that owns users, roles and sessions. An external provider manages its own policies.",
              ),
              button("Users & authentication", "actor", () => go("users")),
              !workspace.deployment ? button("Service architecture", "layers", () => go("services")) : null,
            ),
          ),
        );
        return;
      }
      if (!state.policy.external) {
        form.append(
          panel(
            "Issuer settings",
            "encrypted",
            group(reset, review),
            block(
              note(
                "Policy applies to every account in " +
                  design.name +
                  ". Restart the managed server after saving.",
              ),
              state.binding?.isolated
                ? note("This tenant has its own signing key. Manage key rotation under Tenants.")
                : groupFields(["AUTH_MODE", "JWT_SECRET"]),
              signingNote(),
              generation,
            ),
          ),
        );
      }
    } else
      form.append(
        panel(
          "Service configuration",
          "sliders",
          group(reset, review),
          block(
            note(
              state.binding?.isolated
                ? "These overrides apply only to " +
                    state.binding.tenant +
                    ". This deployment ignores project credentials and environment files."
                : "Overrides stay in a private local file outside your source tree. Clear a public setting to inherit the launch environment. Blank secret fields keep their saved values.",
            ),
            el(
              "p",
              { class: "data-note", id: "managed-port-note" },
              "Servers started here use a temporary port. Open Server to see the address.",
            ),
            groupFields(["PORT", "API_PREFIX", "LOG_LEVEL", ...(provider ? [] : ["AUTH_MODE"])]),
            provider ? null : el("h3", {}, "Identity & tenant"),
            provider ? null : groupFields(["TENANT_ID", "JWT_ISSUER", "JWT_AUDIENCE", "SERVICE_PURPOSE", "SERVICE_SUBJECTS"]),
            provider ? note("Your operator manages the sign-in provider and tenant. Review the permissions below.") : note(
              state.binding?.isolated
                ? "Authentication, tenant, issuer, audience and purpose are fixed for this deployment."
                : "Authentication can be set to JWT. Development mode is controlled only at launch.",
            ),
          ),
        ),
        ...(provider ? [provider.view] : []),
        panel(
          "Private values",
          "encrypted",
          null,
          block(
            note(
              "Stored locally with owner-only permissions. Values are never loaded into this form. Use at least 32 random bytes per secret.",
            ),
            groupFields(privateKeys),
            keyStatus
              ? el("p", { class: "data-note", id: "field-key-hint" }, keyHints[keyStatus])
              : null,
            signingNote(),
            generation,
            refreshRemoval,
            refreshRemoval
              ? el(
                  "p",
                  { id: "refresh-removal-effect", class: "data-note" },
                  "Removal uses the launch value if available. Clear any replacement text before selecting removal.",
                )
              : null,
            state.binding?.isolated ? button("Manage signing key", "secret", () => go("tenants")) : null,
          ),
        ),
      );
    if (traffic) form.append(traffic.view);
    if (state.policy) form.append(policyPanel());
    if (temporary) form.append(temporary.view);
    root.append(form);
    update();
    const before = (e) => {
      if (dirty && !changes.pending()) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", before, { signal });
    ctx.guard?.(
      () => dirty,
      () => {
        dirty = false;
      },
    );
  }
  function connections() {
    function editProfile(id, savedName = "") {
      const sqlite = state.driver === "sqlite";
      const name = input(savedName, { maxlength: 48, required: "" });
      const uri = id
        ? null
        : input("", {
            type: sqlite ? "text" : "password",
            autocomplete: "new-password",
            maxlength: 4096,
            required: "",
          });
      const hint = sqlite
        ? "Enter an existing .db or .sqlite file in this project."
        : state.driver === "mysql" && state.runtime === "go"
          ? "Use user:password@tcp(host:port)/database?parseTime=true."
          : "Use a " + databases[state.driver] + " URL including the database name.";
      const dialog = confirmTask(
        id ? "Rename " + savedName : "Add connection",
        [
          label("Connection name", name),
          ...(id
            ? [note("The database and credentials stay the same. Review backup schedules after renaming.")]
            : [
                label(sqlite ? "Database file" : "Connection URL", uri),
                note(hint),
                note(
                  "This tests the connection and makes it active for this project. Credentials stay in a private local file outside the source tree.",
                ),
              ]),
        ],
        id ? "Save name" : "Test and activate",
        changes.save(
          id ? "rename" : "connect",
          () => (id ? { id, name: name.value } : { name: name.value, uri: uri.value }),
          (data) => {
            if (id) return "Renamed connection to " + name.value;
            uri.value = "";
            return "Connected to " + data.database;
          },
        ),
      );
      guardDialog(
        dialog,
        () => (id ? "the name of " + savedName : "this new connection"),
        () => !changes.pending() && (name.value !== savedName || !!uri?.value),
      );
      name.focus();
      if (id) name.select();
    }
    const add = button("Add connection", "plus", () => editProfile(), "primary");
    const profiles = state.binding
      ? state.profiles.filter((p) => p.id === state.active)
      : [{ id: "", name: "Project environment" }, ...state.profiles];
    const selectedName = profiles.find((p) => p.id === state.active)?.name || "Missing selection";
    const evidence = el("div", { "aria-live": "polite" }, profileFacts(selectedName, state.connection));
    const unconfigured = state.connection?.state === "unconfigured";
    let retest, testAction;
    let generation = 0;
    const rows = profiles.map(({ id, name }) => {
      const active = id === state.active;
      const test = button(
        "Test " + name,
        "db",
        guarded(async () => {
          const attempt = ++generation;
          // Row checks can overlap. Only the latest owns the shared notice,
          // but the selected row still needs its own result in this view.
          const current = () => !signal.aborted && evidence.isConnected;
          if (active) {
            if (testAction) {
              testAction.disabled = true;
              testAction.setAttribute("aria-label", "Test again");
              testAction.querySelector("span").textContent = "Test again";
            }
            evidence.replaceChildren(profileFacts(selectedName, {
              ...state.connection, state: "testing", reason: "", read: "unchecked", apply: "unchecked",
            }));
          }
          notice.textContent = "Testing " + name + "…";
          try {
            const result = await call("test", { id });
            if (!current()) return;
            if (active) {
              state.connection = { ...state.connection, ...result.connection, reason: "",
                comparison: state.connection?.comparison };
              evidence.replaceChildren(profileFacts(selectedName, state.connection));
            }
            if (attempt === generation)
              notice.textContent = (active ? "" : name + " · ") + "Connected to " + result.database;
          } catch (e) {
            if (!current()) return;
            if (active) {
              const { database, testedAt, comparison, comparedAt } = state.connection || {};
              // Ask the builder for its classified, credential-free outcome.
              // Reading settings never retries a connection or compares a schema.
              const checked = e.httpStatus === 422 && await api("read").catch(() => null);
              if (!current()) return;
              state.connection = checked?.revision === state.revision && checked?.active === id &&
                checked.connection?.state === "failed" && checked.connection.profile === id
                ? checked.connection
                : { database, testedAt, comparison, comparedAt,
                    state: unconfigured ? "unconfigured" : e.httpStatus ? "failed" : "unchecked" };
              evidence.replaceChildren(profileFacts(selectedName, state.connection));
            }
            if (attempt !== generation) return;
            notice.textContent = "";
            if (active) throw e;
            throw new Error(name + " · " + e.message);
          } finally {
            if (active && testAction && current()) testAction.disabled = false;
          }
        }),
      );
      test.querySelector("span").textContent = "Test";
      if (active) retest = test;
      const rename =
        id && !state.binding ? button("Rename " + name, null, () => editProfile(id, name)) : null;
      if (rename) rename.querySelector("span").textContent = "Rename";
      const change = (verb, action) =>
        button(verb, null, () =>
          confirmTask(
            verb + " " + name + "?",
            [
              note(
                action === "activate"
                  ? "Further database operations use " + name + "."
                  : "Remove the saved connection only. Its database and backups will stay in place.",
              ),
            ],
            verb + " connection",
            changes.save(
              action,
              () => ({ id }),
              () => (action === "activate" ? "Connection activated" : "Connection removed"),
            ),
          ),
        );
      return line(
        name,
        active ? "Selected" : id ? "Saved locally" : "Launch configuration or project defaults",
        group(
          test,
          rename,
          active ? null : change("Activate", "activate"),
          id && !active ? change("Remove", "remove") : null,
        ),
      );
    });
    if (!unconfigured || state.binding)
      testAction = button(state.connection?.state === "untested" ? "Test connection" : "Test again", "db", () => retest?.click());
    const controls = group(
      testAction || button("Configure connection", "sliders", () => editProfile()),
      state.binding?.isolated
        ? button("Review schema", "workflow", () => ctx.schemaMigration(false, "revision"))
        : button("Prepare offline revision", "document", () => ctx.schemaMigration(false, "source")),
    );
    root.append(
      panel("Connection status", "db", controls, evidence),
      panel("Connection profiles", "db", state.binding ? null : add, entries(...rows), rows.length),
      group(
        ["schema", "fields", "migrations", "indexes"].includes(history.state?.fromView)
          ? button("Back to " + history.state.fromView, null, () => history.back()) : null,
        button("Review migrations", "db", () => go("migrations")),
      ),
    );
    if (state.binding)
      root.append(
        note(
          "This deployment uses a dedicated connection for " +
            state.binding.tenant +
            (state.binding.isolated
              ? ". Testing checks the database and its access rules."
              : ". Only the bound database can be tested here."),
        ),
      );
  }
  const attempt = (id) => el("code", {}, id);
  const copyAttempt = (id) =>
    button(
      "Copy ID",
      "copy",
      async () => {
        try {
          await navigator.clipboard.writeText(id);
          notify("Attempt ID copied");
        } catch {
          notify("Select and copy the attempt ID.");
        }
      },
      "plain",
    );
  const locked = () => !!(pending() || state?.interrupted);
  function checkLater(id, message, manual = false) {
    if (signal.aborted) return;
    for (const b of root.querySelectorAll("[data-backup-write]")) b.disabled = true;
    alert.replaceChildren(
      note(message),
      note("Attempt"),
      attempt(id),
      group(
        button("Check status", "refresh", () => lookup(id)),
        copyAttempt(id),
        manual
          ? button(
              "Review unresolved attempt",
              null,
              () => {
                confirmTask(
                  "Leave this attempt unresolved?",
                  [
                    note(
                      "Inspect the private files, active database and recovery target first. Only continue after checking for running tools and partial results.",
                    ),
                    note("Attempt"),
                    attempt(id),
                    note(
                      "This clears the reminder in this tab. It keeps all saved history and files. No database action will run.",
                    ),
                  ],
                  "Keep history and dismiss",
                  () => {
                    if (pending() === id) sessionStorage.removeItem(key);
                    read("Reminder dismissed. Use a new target if a recovery destination already exists.");
                  },
                );
              },
              "plain",
            )
          : null,
      ),
    );
    alert.tabIndex = -1;
    alert.focus();
  }
  async function result(job) {
    if (signal.aborted || (pending() && pending() !== job.id)) return;
    if (job.status === "running" || job.status === "unconfirmed") {
      checkLater(
        job.id,
        job.status === "running"
          ? "Running · " + job.operation
          : "Outcome unknown · " +
              (job.message || "Inspect the selected database and recovery target before continuing."),
        job.status === "unconfirmed",
      );
      return;
    }
    if (job.status !== "complete") return checkLater(job.id, "Outcome unknown. Check the saved status.");
    try {
      if (pending() === job.id) sessionStorage.removeItem(key);
    } catch {}
    if (job.operation === "initialize") {
      notice.textContent = "Loading the saved project…";
      alert.replaceChildren();
      let updated;
      try {
        updated = await request("/project");
      } catch {
        // The write was confirmed. A failed read must not offer another write.
      }
      if (signal.aborted) return;
      const current =
        updated?.revision &&
        updated.revision === job.initializedSource &&
        [job.source, job.initializedSource].includes(workspace.revision) &&
        JSON.stringify(updated.design) === JSON.stringify(workspace.design) &&
        JSON.stringify(updated.membership) === JSON.stringify(workspace.membership);
      if (!current) {
        notice.replaceChildren();
        const message = updated
          ? "Database initialized. The project changed during setup."
          : "Database initialized. The saved project could not be loaded.";
        alert.replaceChildren(
          group(
            el("span", {}, message),
            ctx.persisted
              ? button("Reload project", "refresh", () => location.reload())
              : note("Save a copy of your design before reopening this project."),
          ),
        );
        return;
      }
      workspace.revision = updated.revision;
      notice.replaceChildren(
        group(
          el("span", {}, "Database initialized"),
          button("Continue setup", "arrow", () => go("setup")),
        ),
      );
    } else
      read(
        job.operation === "backup"
          ? "Backup verified"
          : "Restored " + job.target + ". Your original connection is still active.",
      );
  }
  let checking = false;
  async function lookup(id) {
    if (checking || signal.aborted || (pending() && pending() !== id)) return;
    checking = true;
    alert.replaceChildren(note("Checking status…"), attempt(id));
    try {
      const job = await api("status", { id });
      if (job.id !== id) throw Error("Unknown attempt");
      await result(job);
    } catch (e) {
      checkLater(
        id,
        "Outcome unknown · Status unavailable. Inspect the saved database before retrying.",
        e.httpStatus === 422,
      );
    } finally {
      checking = false;
    }
  }
  async function prepare(operation, backup, target, uri, source) {
    if (pending())
      throw Object.assign(Error("Check the previous attempt before continuing."), { httpStatus: 409 });
    const plan = await call("prepare", { operation, backup, target, uri });
    if (signal.aborted || (source && !source.open)) return;
    const verb =
      operation === "backup"
        ? "Back up " + plan.database
        : operation === "initialize"
          ? "Initialize " + plan.database
          : "Restore " + plan.target;
    const message =
      operation === "restore"
        ? plan.isolated
          ? "Restore one snapshot from " +
            state.binding.tenant +
            " to " +
            plan.target +
            ". This separate copy will stay offline. The service keeps its original database."
          : "Restore one snapshot into a new database. Your current database stays active."
        : operation === "backup"
          ? state.binding?.isolated
            ? "Save one private snapshot of " +
              state.binding.tenant +
              ". Stop other writers for a consistent recovery point."
            : "Save a private snapshot of the whole database. Stop writers first for a consistent recovery point."
          : "Apply the initial schema to this empty database. This may create a baseline migration in your project.";
    const connection = state.profiles.find((p) => p.id === plan.profile)?.name || "Project environment";
    const fact = (label, value) =>
      el("div", { class: "db-fact" }, el("dt", {}, label), el("dd", {}, value));
    const review = confirmTask(
      verb + "?",
      [
        note(message),
        ...(plan.backup
          ? [
              restoreVersion(plan),
              el("dl", { class: "db-facts restore-facts" },
                fact("Database", plan.database),
                fact("Connection", connection),
                fact("Destination", plan.target),
                fact("Captured", new Date(plan.captured).toLocaleString()),
                fact("Size", plan.bytes.toLocaleString() + " bytes"),
                fact("Snapshot ID", attempt(plan.backup)),
                fact("SHA-256", attempt(plan.sha256)),
              ),
            ]
          : [note("Database · " + plan.database), note("Connection · " + connection)]),
      ],
      verb,
      async () => {
        try {
          sessionStorage.setItem(key, plan.id);
        } catch {
          throw Object.assign(Error("Enable session storage before starting."), { httpStatus: 422 });
        }
        try {
          const confirmed = await call("commit", { id: plan.id, confirmed: true, uri });
          if (confirmed.id !== plan.id) throw Error("Unknown attempt");
          source?.close();
          await result(confirmed);
        } catch (e) {
          if ([422, 409].includes(e.httpStatus)) {
            if (pending() === plan.id) sessionStorage.removeItem(key);
            if (source) {
              review.close();
              showError(source, e.message);
              return;
            }
            if (operation === "backup") {
              review.close();
              alert.replaceChildren(
                note(e.message),
                button("Reload settings", "refresh", () => read()),
              );
              alert.tabIndex = -1;
              alert.focus();
              return;
            }
            throw e;
          }
          source?.close();
          await lookup(plan.id);
        }
      },
    );
    review.classList.add("backup-task");
  }
  function showError(dialog, message) {
    const error = dialog.querySelector("[role=alert]");
    error.textContent = message;
    error.focus({ preventScroll: true });
    error.scrollIntoView({ block: "center" });
  }
  function writeButton(...args) {
    const b = button(...args);
    b.dataset.backupWrite = "";
    b.disabled = locked();
    return b;
  }
  const restore = (job, beforeOpen) =>
    writeButton("Restore copy", "copy", () => {
      beforeOpen?.();
      const field = input("", {
        maxlength: 46,
        placeholder: "rehearsal",
        required: "",
        autofocus: "",
        "aria-describedby": "recovery-name",
      });
      const connection =
        state.binding?.isolated && state.driver !== "sqlite"
          ? input("", {
              type: "password",
              autocomplete: "new-password",
              maxlength: 4096,
              required: "",
              "aria-describedby": "recovery-connection",
            })
          : null;
      const hint =
        state.driver === "postgres"
          ? "Choose a dedicated PostgreSQL login with CREATE on an empty recovery database."
          : state.driver === "mysql"
            ? "Use an account restricted to an empty MySQL database. Use letters and digits for its name."
            : "Use a readWrite login restricted to an empty MongoDB database.";
      const form = el(
        "form",
        { class: "body" },
        note("Snapshot · " + job.database + " · " + new Date(job.time).toLocaleString()),
        label("New database name", field),
        el(
          "p",
          { class: "data-note", id: "recovery-name" },
          "Start with a letter and use up to 46 letters, numbers and underscores.",
        ),
        ...(connection
          ? [
              label("Recovery connection", connection),
              el(
                "p",
                { class: "data-note", id: "recovery-connection" },
                hint +
                  " Use the same host and port as the original deployment. The login is used once and discarded.",
              ),
            ]
          : []),
        ...(!connection && state.binding?.isolated
          ? [note("The copy will stay in the tenant’s private recovery folder.")]
          : []),
        el("p", { role: "alert", tabindex: -1 }),
      );
      const dialog = modal("Restore a separate copy", form);
      dialog.classList.add("backup-task");
      const back = button("Cancel", null, () => dialog.close());
      form.id = "review-restore-" + job.id;
      const next = button("Review restore", "check", undefined, "primary");
      next.type = "submit";
      next.setAttribute("form", form.id);
      dialog.append(el("footer", {}, back, next));
      guardEditor(dialog, () => "the restore from " + job.database);
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (next.disabled) return;
        field.readOnly = next.disabled = true;
        if (connection) connection.readOnly = true;
        form.querySelector("[role=alert]").textContent = "Checking the snapshot and destination…";
        try {
          await prepare("restore", job.id, field.value, connection?.value, dialog);
          form.querySelector("[role=alert]").textContent = "";
        } catch (e) {
          if (dialog.open)
            showError(
              dialog,
              e.httpStatus
                ? e.message
                : "Review unavailable. Check the connection and review again. No restore started.",
            );
        } finally {
          field.readOnly = next.disabled = false;
          if (connection) connection.readOnly = false;
        }
      });
      dialog.addEventListener(
        "close",
        () => {
          if (connection) connection.value = "";
        },
        { once: true },
      );
    });
  function backups() {
    function checkCopy(job) {
      const outcome = el("div", { class: "copy-result", role: "status", "aria-live": "polite", "aria-atomic": "true" });
      const dialog = modal("Check restored copy", block(
        el("strong", {}, job.target),
        note("Compare applied revisions with the saved project. This read-only check keeps your connection unchanged."),
        outcome,
      ));
      dialog.classList.add("backup-task");
      const retry = button("Check again", "refresh", check);
      dialog.append(el("footer", {}, retry, button("Done", null, () => dialog.close(), "primary")));
      async function check() {
        // A native disabled button loses keyboard focus as soon as it is
        // activated. Keep focus on the trigger and reject duplicate checks.
        if (retry.getAttribute("aria-disabled") === "true") return;
        retry.setAttribute("aria-disabled", "true");
        outcome.replaceChildren(note("Reading the restored copy…"));
        try {
          const result = await call("verify-copy", { id: job.id, source: workspace.revision });
          if (signal.aborted || !dialog.open) return;
          if (result.id !== job.id || result.target !== job.target) throw Error();
          outcome.replaceChildren(
            restoreVersion(result, false, true),
            note(result.bytes === "match" ? "Copy bytes match the backup." :
              result.bytes === "changed" ? "Copy bytes differ from the backup." :
              job.driver === "sqlite" ? "Copy bytes could not be checked." :
              "Native dumps cannot be compared byte for byte. Verify business records separately."),
          );
        } catch (error) {
          if (signal.aborted || !dialog.open) return;
          outcome.replaceChildren(el("strong", {}, "Copy check unavailable"),
            note(error.httpStatus ? error.message : "Check your connection to the local builder and try again."));
        } finally {
          retry.removeAttribute("aria-disabled");
        }
      }
      check();
    }
    const history = state.history.filter((r) => r.operation !== "initialize");
    const rows = history.map((job) => {
      const complete = job.status === "complete";
      // The history read may finish while this tab is still waiting for
      // confirmation of a lost reply. Keep one status until lookup succeeds.
      const awaiting = complete && pending() === job.id;
      const status = awaiting
        ? "Receipt pending"
        : complete
          ? "Complete"
          : job.status === "running"
            ? "Running"
            : "Outcome unknown";
      const label = job.operation === "backup" ? "Backup" : "Restore";
      const row = line(
        job.database + (job.target ? " → " + job.target : ""),
        [
          new Date(job.time).toLocaleString(),
          label + " · " + status,
          job.destination ? "Scheduled · " + job.destination : null,
          job.localFile,
          job.bytes != null ? job.bytes.toLocaleString() + " bytes" : null,
          job.operation === "backup" && complete && !job.restorable
            ? "Select the original connection to restore"
            : "",
          job.operation === "restore" && complete && !job.isolated && job.verifiable === false
            ? "Check from the original connection with the saved copy profile."
            : "",
        ]
          .filter(Boolean)
          .join(" · "),
        group(
          button("Details", null, () => {
            const d = modal(
              "Snapshot details",
              block(
                note(label + " · " + status),
                note("Database · " + job.database),
                job.target ? note("Destination · " + job.target) : null,
                job.operation === "restore" ? restoreVersion(job, true) : null,
                note("Attempt ID"),
                attempt(job.id),
                job.backup ? note("Snapshot ID") : null,
                job.backup ? attempt(job.backup) : null,
                job.sha256 ? note("SHA-256") : null,
                job.sha256 ? attempt(job.sha256) : null,
                note(
                  awaiting
                    ? "History records completion. Use Check status to confirm this attempt before starting another operation."
                    : job.message ||
                      (!complete
                        ? "Inspect this attempt before starting another action."
                        : job.operation === "backup"
                          ? "Stored in your private console directory."
                          : "The original connection stayed active."),
                ),
              ),
            );
            d.classList.add("backup-task");
            d.append(
              el(
                "footer",
                {},
                copyAttempt(job.id),
                button("Done", null, () => d.close()),
              ),
            );
          }),
          !complete && !pending() ? button("Check status", "refresh", () => lookup(job.id)) : null,
          job.verifiable && !pending() ? button("Check copy", "check", () => checkCopy(job)) : null,
          job.restorable ? restore(job) : null,
        ),
      );
      row.dataset.returnKey = "snapshot-" + job.id;
      return row;
    });
    if (state.interrupted)
      root.append(
        line(
          "Interrupted database operation",
          "Review the lock and check for surviving database tools or temporary files before continuing.",
          button("Review in Jobs", null, () => go("jobs")),
        ),
      );
    root.append(
      panel(
        "Recovery history",
        "save",
        writeButton(
          "Create backup",
          "plus",
          guarded(() => prepare("backup")),
          "primary",
        ),
        rows.length
          ? entries(...rows)
          : block(note("No backups yet. Create a snapshot before changing field rules.")),
        rows.length,
      ),
      note(
        state.binding?.isolated
          ? "Snapshots include only this tenant. Restore into a separate database to inspect a recovery point. The active profile will stay unchanged."
          : "Restore creates an isolated copy. A checksum verifies the file, and a restore rehearsal checks that your database can read it. Stop writes and use a dedicated database account.",
      ),
    );
  }
  function dictionary() {
    const fields = dictionaryFields(design);
    const scope = ctx.persisted ? "Saved source" : "Draft · not applied";
    const editable = ctx.allowedView("fields");
    const list = el("div", { class: "data-list" });
    const paging = el("div", { class: "dictionary-controls" });
    const previous = button("Previous fields", null, () => show(page - 1, true));
    const next = button("Next fields", null, () => show(page + 1, true));
    const count = el("span", { "aria-live": "polite" });
    const saved = history.state?.dictionary;
    const restore = typeof saved?.query === "string" && saved.source === workspace.revision &&
      saved.project === workspace.projectScope;
    const query = input(restore ? saved.query : "", {
      type:"search", maxlength:128, placeholder:"Search fields", title:"Module, field path, type or reference", "aria-label":"Search dictionary",
    });
    const size = 25;
    let page = 0;
    function open(name, trigger, dialog) {
      if (signal.aborted || !editable) return;
      const [moduleName, ...parts] = name.split(".");
      const matches = design.modules.filter((m) =>
        m.name === moduleName && (m.service || design.name) === design.name);
      const changed = () => ctx.notify("This field changed. Return to the dictionary and search again.");
      if (matches.length !== 1) return changed();
      const [m] = matches;
      let children = m.fields, index;
      const parents = [];
      for (const part of parts) {
        if (children?.filter((f) => f.name === part).length !== 1) return changed();
        index = children.findIndex((f) => f.name === part);
        const field = children[index];
        parents.push(field);
        children = field.properties;
      }
      dialog?.close();
      // WebKit pointer activation does not focus a button. Set the exact
      // return key before the shell snapshots this page's scroll position.
      trigger.focus({preventScroll:true});
      if (!parts.length) go("fields", m.name, ctx.moduleParams(m));
      else ctx.openField(m, parents.slice(0, -1), index);
    }
    function inspect(row, trigger) {
      if (signal.aborted) return;
      trigger.focus({preventScroll:true});
      const content = el("div", { class:"dictionary-stack" });
      const drawer = modal("Field dependencies", el("div", {class:"dictionary-detail"}, content));
      drawer.classList.add("domain-form", "domain-drawer", "dictionary-drawer");
      const stop = () => drawer.close();
      signal.addEventListener("abort", stop, {once:true});
      drawer.addEventListener("close", () => {
        signal.removeEventListener("abort", stop);
        // The register may have reflowed while the drawer covered it.
        if (!signal.aborted && document.activeElement === trigger)
          trigger.scrollIntoView({ block:"nearest", inline:"nearest" });
      }, {once:true});
      const jump = (target, description = target) => {
        if (!editable) return null;
        const control = button("Open", "arrow", () => open(target, trigger, drawer));
        control.setAttribute("aria-label", "Open " + description);
        return control;
      };
      content.append(
        el("div", {class:"dictionary-context"}, el("h3", {}, row.name), note(row.detail),
          note(scope + " · Public declarations in this service. Database records and live constraints are not inspected.")),
      );
      function section(title, links, render) {
        if (!links.length) return;
        const rows = entries();
        const header = el("div", {class:"dictionary-heading"}, el("h3", {}, title));
        content.append(el("section", { "aria-label": title }, header, rows));
        function showLinks(start, direction) {
          rows.replaceChildren(...links.slice(start, start + size).map(render));
          if (links.length <= size) return;
          const previous = button("Previous", null, () => showLinks(start - size, "previous"));
          const next = button("Next", null, () => showLinks(start + size, "next"));
          previous.disabled = !start;
          next.disabled = start + size >= links.length;
          header.querySelector(".data-actions")?.remove();
          header.append(group(previous, el("span", { "aria-live":"polite" },
            (start + 1) + "–" + Math.min(start + size, links.length) + " of " + links.length), next));
          if (direction) (next.disabled || (direction === "previous" && !previous.disabled) ? previous : next).focus();
        }
        showLinks(0);
      }
      const link = ({name, detail}) => line(name, detail, jump(name));
      section("Reference targets", row.targets, (name) =>
        line("References " + name, "Links to a record in this module.", jump(name, name + " module")));
      section("Nested properties", row.nested, link);
      section("Uses", row.uses, link);
      section("Used by", row.usedBy, link);
      section("Index membership", row.indexes, ({name, detail}) => line(name, detail));
      section("References to the " + row.module + " module", row.incoming, link);
      if (!content.querySelector("section")) content.append(block(note("No public dependencies found for this field.")));
    }
    function show(requested = 0, focus = false) {
      const text = query.value.trim().toLowerCase();
      let total = 0;
      const rows = [];
      page = requested;
      for (const field of fields) {
        if (text && !(field.name + " " + field.detail).toLowerCase().includes(text)) continue;
        if (total++ < page * size || rows.length === size) continue;
        const details = button("Dependencies", "workflow", () => inspect(field, details));
        details.setAttribute("aria-label", "Dependencies for " + field.name);
        details.dataset.returnKey = "dependencies:" + field.name;
        const edit = button("Open", "arrow", () => open(field.name, edit));
        edit.setAttribute("aria-label", "Open " + field.name);
        edit.dataset.returnKey = "dictionary:" + field.name;
        rows.push(line(field.name, field.detail, group(details, editable ? edit : null)));
      }
      if (page && !rows.length) return show(0);
      list.replaceChildren(...rows);
      if (!total) list.append(el("div", { class:"body" },
        note(text ? "No matching fields. Try another module or field." : "No public fields in this service.")));
      previous.disabled = !page;
      next.disabled = (page + 1) * size >= total;
      count.textContent = total > size
        ? (page*size + 1) + "–" + (page*size + rows.length) + " of " + total + " fields"
        : total === 1 ? "1 field" : total + " fields";
      paging.replaceChildren(el("span", {}, scope), ...(total > size ? [group(previous, count, next)] : [count]));
      if (focus) list.querySelector("button")?.focus();
      history.replaceState({ ...history.state, dictionary: {
        source:workspace.revision, project:workspace.projectScope, query:query.value, page,
      } }, "");
    }
    query.oninput = () => show();
    show(restore && Number.isSafeInteger(saved.page) && saved.page > 0 && saved.page * size < fields.length ? saved.page : 0);
    root.append(panel("Data dictionary", "table", query, el("div", {}, paging, list)));
  }
  async function migrations() {
    root.append(
      panel(
        "Database changes",
        "db",
        button("Review schema", "workflow", () => ctx.schemaMigration(false, "revision"), "primary"),
        entries(
          state.canCompareVersions && design.modules.length ? line(
            "Schema comparison",
            "Check saved source, revision history and " + databases[state.driver] +
              (state.driver === "postgres" ? " records." : " storage and indexes.") + " Draft edits stay separate. Read-only.",
            versionComparison(ctx, state),
          ) : null,
          state.binding?.isolated
            ? null
            : line(
                "Shared revision file",
                "Save a migration in the project without opening a database. Apply the file separately to each deployment.",
                button("Prepare revision", "document", () => ctx.schemaMigration(false, "source")),
              ),
          state.binding?.isolated
            ? null
            : line(
                "Initial schema",
                "Prepare an empty project database.",
                button(
                  "Initialize database",
                  null,
                  guarded(() => prepare("initialize")),
                ),
              ),
          line(
            "Field changes",
            "Check saved rules, repair invalid values or fill missing data.",
            button("Review fields", "table", () => ctx.schemaMigration()),
          ),
          line(
            "Number register",
            "Check previous numbers before enabling gapless numbering or reservations.",
            button("Backfill numbers", "sequence", ctx.backfill),
          ),
          state.canMaintain ? line(
            "Database maintenance",
            "Inspect lookup plans, refresh statistics and review eligible repairs.",
            button("Inspect database", "search", () => ctx.schemaMigration(false, {
              kind: "maintenance", settings: state.revision,
              connection: state.profiles.find(p => p.id === state.active)?.name || "Project environment",
              refresh: async id => {
                if (signal.aborted || !id) return;
                await loadHistory();
                if (signal.aborted) return;
                const item = [...history.querySelectorAll("[data-return-key]")]
                  .find(row => row.dataset.returnKey === "receipt-" + id);
                (item || history).querySelector("button")?.focus();
              },
            })),
          ) : null,
          state.canReviewReceipts === undefined ? null : line(
            "Retry receipts",
            state.canReviewReceipts
              ? "Check how many request retries are still protected and remove expired receipts."
              : "Use the deployment’s migration tools for a tenant, identity provider or enterprise connection.",
            state.canReviewReceipts ? button("Review receipts", "document", () => ctx.schemaMigration(false, {
              kind: "receipts",
              settings: state.revision,
              connection: state.profiles.find(p => p.id === state.active)?.name || "Project environment",
              driver: databases[state.driver],
              refresh: async (id) => {
                if (signal.aborted) return;
                await loadHistory();
                if (!id || signal.aborted) return;
                const item = [...history.querySelectorAll("[data-return-key]")]
                  .find(row => row.dataset.returnKey === "receipt-" + id);
                (item || history).querySelector("button")?.focus();
              },
            })) : null,
          ),
          (!state.binding?.isolated ||
            (workspace?.deployment && workspace.deployment.tenant === state.binding.tenant)) &&
            (design.runtime === "go"
              ? ["mysql", "mongodb"].includes(design.database)
              : ["sqlite", "mysql", "postgres"].includes(design.nodeDatabase))
            ? line(
                "Database indexes",
                "Check for duplicates and review physical index changes.",
                button("Review indexes", "table", () => go("indexes")),
              )
            : null,
          line(
            "Latest revision",
            "Check which additions are safe to reverse before changing the database.",
            el(
              "div",
              { class: "data-actions data-rollback-actions" },
              !state.binding?.isolated && !workspace?.deployment &&
                button("Offline rollback plan", "document", () => ctx.schemaMigration(false, "offline-rollback")),
              button("Plan rollback", "sequence", () => ctx.schemaMigration(false, "rollback")),
            ),
          ),
          line(
            "Recovery points",
            "Back up the current database before applying changes.",
            button("Manage backups", "save", () => go("backups")),
          ),
        ),
      ),
    );
    const history = el("div", {}, note("Loading migration history…"));
    root.append(history);
    if (state.inspectable) root.append(databaseInspector({ design, signal, workspace, state, call, go }));
    dictionary();
    let version = 0;
    async function loadHistory() {
      const requestId = ++version;
      try {
        const { entries: items } = await api("migration-history");
        if (signal.aborted || version !== requestId) return;
        const kind = {
          numbers: "Number backfill",
          fields: "Field migration",
          revision: "Schema revision",
          source: "Revision file",
          rollback: "Schema rollback",
          indexes: "Physical indexes",
          references: "Foreign keys",
          receipts: "Retry cleanup",
          maintain: "Statistics refresh",
          repair: "Database repair",
          backfill: "Default backfill",
          "tenant-export": "Tenant export",
          "tenant-import": "Tenant import",
          "tenant-provision": "Tenant schema",
        };
        const status = {
          pending: "Running",
          complete: "Completed",
          unconfirmed: "Outcome unknown",
          rejected: "Checks failed · no changes",
        };
        const lines = items.map((item) => {
          const when = new Date(item.completedAt || item.time).toLocaleString();
          const detail = [when, status[item.status]];
          if (item.database) detail.push(item.database);
          if (Number.isInteger(item.applied))
            detail.push(
              item.kind === "indexes"
                ? item.applied + (item.applied === 1 ? " index change" : " index changes")
                : item.kind === "receipts" ? item.applied + " removed"
                : item.applied + " updated",
            );
          if (Number.isInteger(item.skipped)) detail.push(item.skipped + " unchanged");
          const name = kind[item.kind] + " · " + item.target;
          const row = line(
            name,
            detail.join(" · "),
            button("View receipt", "document", () => {
              const backup = state.history.find(
                (job) => job.id === item.backup && job.operation === "backup" && job.status === "complete",
              );
              const ref = el("code", {}, item.id);
              const copy = button("Copy ID", "copy", async () => {
                try {
                  await navigator.clipboard.writeText(item.id);
                  notify("Receipt ID copied");
                } catch {
                  window.getSelection()?.selectAllChildren(ref);
                  notify("Select and copy the receipt ID.");
                }
              });
              const details = block(
                note(detail.join(" · ")),
                workspace.deployment ? note("Tenant · " + workspace.deployment.tenant) : null,
                el("div", {}, note("Receipt ID"), ref),
                el("div", {}, note("Source revision"), el("code", {}, item.revision)),
                item.file ? el("div", {}, note("Migration file"), el("code", {}, item.file)) : null,
                item.checksum
                  ? el("div", {}, note("Migration SHA-256"), el("code", {}, item.checksum))
                  : null,
                Number.isInteger(item.count) ? note(item.count + " records checked") : null,
                item.status === "unconfirmed" ? messageUnknown() : null,
                el("h3", {}, "Recovery point"),
                backup
                  ? note(backup.database + " · " + new Date(backup.time).toLocaleString())
                  : note(
                      "No prior console snapshot matched the connection settings. Check independent backups before recovery.",
                    ),
                backup ? el("div", {}, note("SHA-256"), el("code", {}, backup.sha256)) : null,
                backup
                  ? note(
                      "This is the latest matching snapshot before the attempt. Restore a separate copy, verify its source revision and reconcile later writes before switching connections.",
                    )
                  : null,
                backup && !backup.restorable
                  ? note("Activate the original connection to restore this snapshot.")
                  : null,
              );
              const dialog = modal(name, details);
              dialog.className = "migration-receipt";
              const foot = el("footer", {}, copy);
              if (backup?.restorable) foot.append(restore(backup, () => dialog.close()));
              if (["pending", "unconfirmed"].includes(item.status))
                foot.append(
                  button("Check status", null, () => {
                    dialog.close();
                    loadHistory();
                  }),
                );
              dialog.append(foot);
            }),
          );
          row.dataset.returnKey = "receipt-" + item.id;
          return row;
        });
        history.replaceChildren(
          panel(
            "Migration history",
            "workflow",
            button("Refresh history", null, loadHistory),
            lines.length
              ? entries(...lines)
              : block(
                  note(
                    "No migration attempts yet. Applied reviews appear here, including interrupted attempts.",
                  ),
                ),
            items.length,
          ),
        );
      } catch (e) {
        if (!signal.aborted && version === requestId)
          history.replaceChildren(
            el("p", { role: "alert" }, e.message),
            button("Retry history", null, loadHistory),
          );
      }
    }
    function messageUnknown() {
      return note(
        "The host could not confirm completion. Verify the database and audit trail before retrying.",
      );
    }
    await loadHistory();
    document.addEventListener(
      "close",
      (e) => {
        if (e.target.matches?.("dialog.backfill")) loadHistory();
      },
      { capture: true, signal },
    );
  }
  const currentChange = (environment || view === "connections") && changes.pending();
  if (currentChange) changes.recover(currentChange);
  else await read();
}
