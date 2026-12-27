import { button, el, icon, panel } from "./ui.js";
import { databases } from "./design.mjs";

// Each link opens an existing tool. Only those tools can request a change.
// The status endpoint checks the saved service, never an uncommitted design.
function steps(ctx, state) {
  const design = ctx.workspace.design;
  const deployment = ctx.workspace.deployment;
  const database = databases[design.runtime === "go" ? design.database : design.nodeDatabase];
  const owner = state.iam;
  const membership = state.membership;
  const oidc = state.auth === "oidc" || state.auth === "oidc-review";
  const issuer = !oidc && !owner && !state.connected && membership?.owner;
  const policy = owner && state.policy !== "unavailable";
  const online = state.server === "Running";
  const signedIn = online && state.authenticated;
  const local = owner || state.connected;
  const configured = state.auth === "jwt" || state.auth === "oidc";
  const mounted = state.signing === "mounted";
  const present = state.database === "present";
  const firstAccount = owner && (state.accounts === "empty" || ["new", "empty"].includes(state.database));
  const missing = ["missing", "unavailable"].includes(state.database);
  const manual = state.database === "manual";
  const pending = ["Starting", "Stopping", "Changed"].includes(state.server);
  const rows = [];
  function row(id, view, glyph, name, value, ready = false) {
    rows.push({ id, view, glyph, name, value, ready });
  }
  const packages = state.packages?.status;
  if (packages && packages !== "ready")
    row("packages", "server", "cube", "Node.js dependencies", packages === "missing" ? "Install" : "Review");
  const canChoose = !oidc && !owner && !deployment && !design.enterprise;
  if (canChoose)
    row(
      "identity",
      "services",
      "layers",
      "Where accounts live",
      state.connected
        ? "Issuer configured"
        : membership?.invalid
          ? "Check workspace"
          : issuer || (membership ? "Workspace" : "Choose IAM"),
      state.connected || !!issuer,
    );
  if (!manual)
    row(
      "connection",
      "connections",
      "db",
      database + " connection",
      missing ? "Check connection" : state.database === "new" ? "Not created" : "Connected",
      !missing && state.database !== "new",
    );
  row(
    "environment",
    "environment",
    "sliders",
    "Sign-in settings",
    oidc
      ? configured ? "OIDC permissions saved" : "Review OIDC"
      : mounted
      ? "Mounted file"
      : configured
        ? "JWT configured"
        : design.enterprise
          ? "External"
          : state.auth === "development"
            ? "Development"
            : "Review",
    configured && !mounted,
  );
  if (policy)
    row(
      "policy",
      "account-policy",
      "secret",
      "Account policy",
      state.policy === "configured" ? "Configured" : state.policy === "required" ? "Required" : "Optional",
      state.policy === "configured",
    );
  if (state.fieldProtection) {
    const label = { required: "Required", invalid: "Invalid", configured: "Configured", external: "External" };
    row(
      "protection",
      "environment",
      "encrypted",
      "Field encryption key",
      label[state.fieldProtection] || "Review",
      state.fieldProtection === "configured",
    );
  }
  if (!manual)
    row(
      "schema",
      "migrations",
      "table",
      database === "MongoDB" ? "Database collections" : "Database tables",
      present ? "Found" : missing ? "Unchecked" : state.database === "review" ? "Review" : "Set up",
      present,
    );
  if (owner && (state.accounts !== "present" || state.needsUpgrade))
    row(
      "accounts",
      "users",
      "actor",
      state.accounts === "empty" ? "First administrator" : "User accounts",
      state.needsUpgrade
        ? "Upgrade"
        : state.accounts === "empty"
          ? "Set up"
          : state.accounts === "review"
            ? "Review"
            : "Unchecked",
    );
  row("server", "server", "terminal", "Application server", state.server, online);
  if (online || !owner || state.accounts === "present")
    row(
      "login",
      "users",
      "encrypted",
      signedIn && owner ? "User accounts" : "Application sign-in",
      signedIn ? oidc ? "Token attached" : "Signed in" : owner && !online ? "Accounts found" : oidc ? "Use token" : "Sign in",
      signedIn,
    );
  if (signedIn && owner) row("roles", "roles", "secret", "Roles & permissions", "Manage");
  if (signedIn && state.records) row("records", "records", "table", "Records", "Open");
  const action = (id, title, detail, label) => ({
    rows,
    id,
    title,
    detail,
    label,
    view: rows.find((row) => row.id === id).view,
  });
  if (state.server === "Other console")
    return action(
      "server",
      "Another console is managing this project",
      "Finish the task or stop the server in that console, then refresh this checklist. You can still review run history here.",
      "Open server",
    );
  if (pending)
    return action(
      "server",
      "Check the server",
      state.server === "Changed"
        ? "The running service uses an earlier version of this project. Review your changes and migrations before restarting."
        : "Wait for the server to finish, then refresh this checklist.",
      "Open server",
    );
  if (state.auth === "oidc-review")
    return action(
      "environment",
      "Review OpenID Connect",
      "Check this service’s provider profile and choose the permissions it can accept before starting it.",
      "Review OIDC permissions",
    );
  if (packages && packages !== "ready" && !online)
    return action(
      "packages",
      "Prepare your Node.js service",
      packages === "missing"
        ? "This service needs its packages before you can initialize the database or start the server. Review the install in Server."
        : "Some packages could not be found. Check this service’s package files, run the project’s installer and reopen the folder if the lock file changes.",
      "Review dependencies",
    );
  if (canChoose && membership?.invalid && !state.connected)
    return action(
      "identity",
      "Check the workspace",
      "Open the workspace folder and check this service in services.json before setting up sign-in.",
      "Review IAM",
    );
  if (canChoose && !issuer && !manual && !local && !mounted && !state.canConnect && !configured && !online)
    return action(
      "identity",
      "Choose where to manage accounts",
      membership
        ? "Choose Set up IAM in the workspace to select the service that will manage accounts. If you use an external provider, open Sign-in settings below."
        : "Choose Add IAM module to create users here, or Export standalone IAM to manage them in a separate service. Already have an identity provider? Open Sign-in settings below.",
      "Choose account setup",
    );
  if (missing)
    return action(
      "connection",
      state.database === "missing" ? "Connect your database" : "Check your connection",
      "Test the " +
        database +
        " connection for this project. The database login lets the service store data. Your application account is separate.",
      "Open connections",
    );
  if (
    mounted &&
    !design.enterprise &&
    (state.auth === "development" || !present || state.accounts === "empty")
  )
    return action(
      "environment",
      "Check the mounted signing key",
      "This service gets its signing key from a mounted file. Ask the service operator to verify the mount and prepare the first account. Keep the local signing secret blank.",
      "Open environment",
    );
  if (!configured && !design.enterprise && !mounted) {
    if (online)
      return action(
        "server",
        "Review the running service",
        "Stop the server before changing sign-in settings. Use JWT to manage accounts and grant access.",
        "Open server",
      );
    if (ctx.localSignIn && membership?.owner && state.key === "missing" && !deployment && !state.connected)
      return {
        ...action(
          "environment",
          "Set up local sign-in",
          "Before starting services, approve " +
            membership.owner +
            " and each service you trust on this computer. To manage credentials separately, choose Sign-in settings below.",
          "Review local sign-in",
        ),
        open: ctx.localSignIn,
      };
    const key =
      state.key === "configured"
        ? "Keep your signing secret by leaving the field blank."
        : state.signing !== "local"
          ? "Enter the same signing secret, issuer and audience used by the identity service."
          : state.key === "short"
            ? "Replace the signing secret with at least 32 random bytes."
            : "Choose Generate beside JWT signing secret or enter a key of at least 32 random bytes.";
    const instructions =
      (issuer ? "Set up the administrator in " + issuer + " first. " : "") +
      "Set Authentication to JWT. " +
      key;
    const title = firstAccount ? "Set up sign-in for the first administrator" : "Set up sign-in";
    if (policy && state.policy === "required" && state.signing === "local")
      return action(
        "policy",
        title,
        instructions + " Enable account policy, then review and save.",
        "Set account policy",
      );
    return action("environment", title, instructions + " Review and save the settings.", "Open environment");
  }
  if (state.needsUpgrade && (owner || state.connected || state.canConnect))
    return action(
      owner ? "accounts" : "login",
      "Review the IAM upgrade",
      "This project uses an older version of account management. Back up your project and database before reviewing the upgrade.",
      "Review account setup",
    );
  if (state.policy === "required" && policy)
    return action(
      "policy",
      "Set your password and session rules",
      "This Node.js service needs an account policy before you can create the first administrator. Enable the policy, review the defaults and save.",
      "Set account policy",
    );
  if (["required", "invalid"].includes(state.fieldProtection)) {
    if (online)
      return action(
        "server",
        "Check the running service",
        "Stop this service before correcting the field encryption key.",
        "Open server",
      );
    const invalid = state.fieldProtection === "invalid";
    return action(
      "protection",
      invalid ? "Restore the field encryption key" : "Set up field encryption",
      invalid
        ? "The current key is invalid. Restore the original 32-byte Base64 key at its source before migrating or starting this service."
        : "Use the original field key for existing records. Only generate a new key for a new database. Keep a secure backup with your recovery plan.",
      "Open environment",
    );
  }
  if (!present && !manual) {
    if (online)
      return action(
        "server",
        "Review the running service",
        "Stop the server before preparing the database.",
        "Open server",
      );
    if (state.database === "review" || deployment)
      return action(
        "schema",
        "Review the database",
        "Check the connection and review migrations. Back up existing data before making changes.",
        "Review migrations",
      );
    return action(
      "schema",
      "Prepare your database",
      (state.database === "new"
        ? "The SQLite file hasn’t been created yet."
        : "The selected database is empty.") +
        " Choose Initialize database and review the destination before confirming." +
        (firstAccount ? " Next, create the first administrator." : ""),
      "Prepare database",
    );
  }
  if (owner && state.accounts === "review")
    return action(
      "accounts",
      "Review existing accounts",
      "The directory is partly populated. Check the previous setup with your project owner before creating any accounts.",
      "Review account setup",
    );
  if (owner && state.accounts === "empty" && !signedIn)
    return action(
      "accounts",
      "Create the first administrator",
      "Choose Set up administrator and enter the email and password you’ll use to manage this application. Keep your database login separate.",
      "Open account setup",
    );
  if (!online)
    return action(
      "server",
      "Start your application",
      (manual
        ? "Check your external identity provider and database first. "
        : owner
          ? "This database already has accounts. "
          : "") + "Choose Start server, then return here to sign in.",
      "Open server",
    );
  if (!signedIn) {
    if (oidc)
      return action("login", "Use a provider access token",
        "Choose Use token and supply a current access token issued for this API. Your provider manages accounts and sign-in.",
        "Open sign-in");
    if (state.linkedElsewhere)
      return action(
        "login",
        "Use the connected session",
        "Another open console manages the identity connection. Sign in there or disconnect it before switching.",
        "Open sign-in",
      );
    if (!local && state.canConnect)
      return action(
        "login",
        "Connect to your identity service",
        "Choose Connect IAM and select " +
          (issuer || "the running issuer") +
          ". The first administrator belongs to that service.",
        "Open sign-in",
      );
    if (issuer)
      return action(
        "login",
        "Check the IAM service",
        "Start " +
          issuer +
          " and check the signing settings on both services. Then choose Check again in Users & authentication.",
        "Review connection",
      );
    return action(
      "login",
      "Sign in to your application",
      owner
        ? "Use the email and password of an existing account. Your database login is separate."
        : state.connected
          ? "Use an account from the connected identity service. Manage users and roles in that service."
          : "Choose Use token for an external provider. For standalone IAM, start the identity service first and choose Connect IAM.",
      "Open sign-in",
    );
  }
  if (state.records)
    return action(
      "records",
      "Manage your data",
      "Choose a module to view or add records. Your signed-in account determines which actions are available.",
      "Open records",
    );
  if (owner)
    return action(
      "roles",
      "Grant access to your application",
      "Create roles with the permissions people need, then assign them in Users & authentication.",
      "Open roles",
    );
  return action(
    "login",
    "Review your account",
    "This project has no editable record modules yet.",
    "Open account",
  );
}

export async function setupGuide(ctx) {
  const { root, workspace, go, request, signal } = ctx;
  root.classList.add("setup-guide");
  const refresh = button("Refresh status", "refresh", load);
  const lead = el("div", { class: "setup-next", "data-return-key": "setup-next" });
  const title = panel("Next step", "workflow", refresh, lead);
  const list = el("ol", { class: "setup-list", "aria-label": "Setup checklist" });
  const checklist = panel("Setup checklist", "check", null, list);
  root.replaceChildren(title);

  async function load() {
    if (signal.aborted || refresh.disabled) return;
    const restore = document.activeElement === refresh;
    refresh.disabled = true;
    root.setAttribute("aria-busy", "true");
    checklist.remove();
    lead.replaceChildren(el("p", { role: "status" }, "Checking the saved project…"));
    try {
      const state = await request("/database", { action: "setup", revision: workspace.revision });
      if (signal.aborted) return;
      // The owner can change without changing this consumer's source.
      // Follow the same placement when opening the architecture page.
      if (state.membership) workspace.membership = state.membership;
      const next = steps(ctx, state);
      const summary = el("div", { role: "status" }, el("h3", {}, next.title), el("p", {}, next.detail));
      if (!ctx.persisted)
        summary.append(el("p", {}, "This check uses your saved project. Your draft is unchanged."));
      lead.replaceChildren(
        summary,
        button(next.label, "arrow", next.open || (() => go(next.view)), "primary"),
      );
      list.replaceChildren();
      for (const row of next.rows) {
        if (!ctx.allowedView(row.view)) continue;
        const item = el("li", { "data-return-key": "setup-" + row.id });
        const link = el(
          "button",
          {
            type: "button",
            class: "setup-row",
            "data-state": row.ready ? "ready" : undefined,
            "aria-current": row.id === next.id ? "step" : undefined,
            onclick: () => go(row.view),
          },
          icon(row.glyph),
          el("span", { class: "setup-label" }, row.name),
          el("small", {}, row.value),
          icon("down"),
        );
        item.append(link);
        list.append(item);
      }
      root.append(checklist);
    } catch (error) {
      if (signal.aborted) return;
      const reopen = [403, 422].includes(error.httpStatus);
      lead.replaceChildren(
        el(
          "div",
          { role: "alert" },
          el("h3", {}, "Couldn’t check setup"),
          el(
            "p",
            {},
            reopen
              ? "Check the selected project and its saved settings. Reopen the project if the source has changed."
              : "Check the local console connection and refresh the status. No setup changes were requested.",
          ),
        ),
        ...(reopen ? [button("Open project", "folder", ctx.openHelp, "primary")] : []),
      );
    } finally {
      if (!signal.aborted) {
        root.removeAttribute("aria-busy");
        refresh.disabled = false;
        if (restore && document.activeElement === document.body) refresh.focus({ preventScroll: true });
      }
    }
  }
  await load();
}
