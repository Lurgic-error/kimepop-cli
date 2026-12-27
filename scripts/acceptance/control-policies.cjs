// Reviewed dispatch boundaries. These are test *targets*, not evidence that a
// test reached a particular branch. See gui/server.js for shared admission.
const policy = Object.create(null);
function boundary(paths, implementation, access, provider, unavailable, tests, modes) {
  for (const route of paths.split(" ")) {
    if (policy[route]) throw new Error("Duplicate route " + route);
    const actions = {};
    if (typeof modes === "object") for (const [mode, names] of Object.entries(modes)) {
      for (const name of names.split(" ")) {
        if (actions[name]) throw new Error("Duplicate dispatch " + route + " " + name);
        actions[name] = mode;
      }
    }
    policy[route] = {
      implementation, access, provider, unavailable, actions,
      mode: typeof modes === "string" ? modes : "multi",
      tests: tests.split(" ").map(n => "tests/browser/" + n + ".cjs"),
    };
  }
}
boundary("/choose", "server.js", "local chooser enabled",
  "folder picker", "cancellation keeps previous selection", "associate-services project-navigation", "session");
boundary("/cli-reference", "cli-reference.js", "local GUI request, exactly one supported runtime",
  "installed Go executable or local Node field definitions", "reject unsupported runtimes and show CLI failure",
  "cli-reference", "read");
boundary("/go-workspace", "go-workspace.js, go-workspace-command.js, go-workspace-profile.js",
  "opened Go manifest, bound member, reviewed revision and operator scope",
  "local Go workspace CLI and private launch profiles", "reject stale members, preserve the receipt for lookup",
  "go-workspace", { read:"member", preview:"review", write:"apply stop cancel", receipt:"status" });
boundary("/go-init", "go-init.js, folder-picker.js", "desktop chooser, empty local folder and one-time review",
  "native folder picker and Go initializer", "reject changed folders, check the original receipt before reopening",
  "go-init", { preview:"preview", write:"apply cancel", receipt:"status", session:"open" });
boundary("/associate", "service-association.js", "local chooser enabled, same ticket, reviewed revision",
  "local workspace sources", "cancel keeps earlier selection, resolve the ticket before retrying",
  "associate-services", { session: "select", preview: "preview", write: "apply", receipt: "status" });
boundary("/project", "project.js, service-workspace.js", "active session, same selection",
  "source files", "reopen on stale or missing source", "source-review-journey project-summary", "read");
boundary("/service", "service-workspace.js, workspace-operations.js", "workspace membership, active selection",
  "member sources and managed hosts", "refuse stale members or competing operations",
  "services workspace-directory service-activity workspace-operations workspace-action-controls", {
    read: "directory endpoints operations.setup operations.releaseSelection operations.evidence operations.activity operations.sourcePreview operations.dependencies operations.read",
    session: "open operations.openSetup operations.openRelease",
    preview: "operations.plan", receipt: "operations.status", export: "operations.download",
    write: "operations.commit operations.cancel operations.dismiss operations.profile",
  });
boundary("/architecture", "service-workspace.js", "selected workspace", "member sources and contracts",
  "refresh stale revision before change", "project-canvas architecture-impact implementation-map", "read");
boundary("/workspace-access", "workspace-access.js", "workspace issuer and member revision",
  "workspace IAM", "reopen affected service or resolve receipt", "workspace-access-live", {
    read: "list", preview: "review", write: "apply", receipt: "status",
  });
boundary("/identity", "project.js, server.js", "current service revision", "issuer generator",
  "fix invalid deployment or configuration", "issuer-choice admin-placement", "export");
boundary("/tenants", "tenant-deployments.js", "selected service, tenant scope and reviewed revision",
  "tenant deployment", "refuse wrong binding or stale review", "tenant-deployments tenant-iam-actions", {
    read: "list", session: "open", preview: "review", write: "commit cancel", receipt: "status",
  });
boundary("/settings", "settings.js", "project or isolated deployment scope",
  "private environment and credentials", "preserve fields on error, resolve attempt first", "configuration-recovery environment-overrides offline-recovery", {
    read: "read", write: "update bind-tenant cancel-change", receipt: "change-status",
  });
boundary("/archive-operator", "console.js, archive-operator.js", "local Go source, current review and approval",
  "operator-provisioned archive destination", "block tenant, remote or stale archive requests",
  "record-archive", { preview: "review", write: "put verify" });
policy["/archive-operator"].tests.push("tests/archive-operator.cjs");
boundary("/oidc-profile", "oidc-provision.js", "directly opened service, locally reviewed profile and matching scope",
  "host-provisioned OIDC profile", "reject unavailable or changed profiles, check the original receipt",
  "oidc-provision", { read:"inspect", preview:"review", write:"apply", receipt:"check" });
boundary("/api-keys", "api-key-operator.js", "local Go source, matching revision, reviewed registry",
  "private key registry", "refuse stale review, check the receipt before submitting another change",
  "api-key-operator", {read: "list", preview: "review", write: "apply", receipt: "check"});
boundary("/database", "database.js, enterprise-tenant-profile.js", "selected validated profile, tenant scope, current revision",
  "configured database or local copies", "do not infer connectivity, recheck profile or receipt",
  "database configuration-recovery connection-switch backup-recovery node-tenant-operations offline-recovery", {
    read: "read setup test inspect catalog migration-history verify-copy", preview: "prepare",
    write: "activate remove connect rename commit", receipt: "status", mixed: "tenant-operations",
  });
boundary("/index-preview", "index-preview.js", "draft or current main service",
  "index generator", "reject invalid columns or changed revision", "inspector-indexes index-preview", "preview");
boundary("/indexes", "indexes.js", "source revision and selected database",
  "index backend", "review conflicting columns or pending receipt", "indexes index-replay tenant-indexes", {
    preview: "plan", write: "apply", receipt: "status",
  });
boundary("/operations", "operations.js", "trusted project, operation scope, host configuration and confirmation",
  "launcher, CLI, local vault or provisioned integration", "inspect receipt before retrying, do not assume delivery",
  "operations operations-history operations-plugins operations-reload operations-restart operations-schedules offline-recovery " +
  "project-packages operation-actions operation-attachments operation-extension-controls operation-receipts operation-recovery", {
    read: "status projectOverview desktopStatus backupTarget integrationStatus integrationHealth integrationDeliveries extensionFields extensionRender extensionTest inspectBundle inspectResult",
    export: "download downloadMirror",
    preview: "reviewDeadlineRemoval reviewPackage reviewBinding reviewRemoval reviewToggle planRelease prepareApproval",
    receipt: "lookup integrationReceipt",
    write: "claimDesktop reserveOperation cancelUnreceived resolveResult cancel start restart stop release verifyRelease execute extension addBundle removeBundle bindBundle toggleBundle installPackages deadlineAutomation recoverBackupLock worker schedule dispatch pause unschedule notify read plugin storage upload retryMirror checkMirror recoverFile link unlink deleteFile checkBackup redriveIntegration",
    mixed: "run deadlines",
  });
boundary("/admin", "admin.js, service-archive.js", "current principal, grants, role, tenant, assignment and purpose",
  "running linked service, issuer or local source", "preserve access denial and resolve uncertain writes",
  "admin admin-account-reads admin-binding admin-access-review admin-mfa admin-passkeys admin-revocation api-studio record-scope", {
    read: "activity describe explainPermission permissionMatrix permitted-routes me report record-files review-access session-grants role-grants tenantShow verify-checkpoint readOpenAPI sessions login-history devices security",
    session: "login logout logout-all refresh bearer link disconnect unlink seed change-password end-session forget-device passkey-confirm passkey-enroll passkey-login passkey-remove passkey-start totp-confirm totp-replace totp-start",
    export: "record-download exportDocs exportClient contractTools",
    preview: "archive-review archive-service-review reference-review",
    receipt: "status archive-verify archive-service-verify",
    write: "archive-service archive-submit reference-save recover-events upload tenantConfig delegate approve-grant renew-grant revoke-grant",
    mixed: "studio studio-endpoint call",
  });
boundary("/scenario-run", "scenario-runner.js", "trusted service, allowed local cases", "scenario runtime",
  "report unavailable or cancelled execution", "http-scenarios", "execute");
boundary("/generate", "generation-archive.js, server.js", "valid design and matching runtime", "CLI and ZIP archive",
  "keep draft and check generation status", "archive-progress generation-scale", "export");
boundary("/generation/status", "generation-archive.js, server.js", "matching generation receipt", "generation state",
  "retain uncertainty if receipt cannot be confirmed", "archive-progress generation-scale", "receipt");
boundary("/review", "source-receipts.js, project.js", "saved source and matching revision",
  "local change plan", "resolve revision before publishing", "source-changes specification-review module-regeneration", "preview");
boundary("/apply /apply/copy", "source-receipts.js, source-copy.js", "approved plan and current source",
  "source or private folder chooser", "reconcile same operation before retry", "source-copy source-changes", "write");
boundary("/apply/status", "source-receipts.js", "same source attempt", "source receipt",
  "retain unconfirmed state", "source-changes module-regeneration", "receipt");
boundary("/apply/cancel", "source-receipts.js", "unreceived source attempt", "source receipt",
  "check applied state before cancelling", "source-history source-changes", "write");
boundary("/source/history", "source-history.js", "trusted revision", "source history",
  "reload changed source", "source-history", "read");
boundary("/source/recovery", "source-recovery.js", "main service with recovery enabled", "local recovery files",
  "reject stale or missing backup", "source-recovery source-recovery-copy", "mixed");
boundary("/source/compare", "module-compare.js", "main service with comparison support",
  "saved module revisions", "reopen the source before comparing", "module-compare", "read");
boundary("/source/privacy", "privacy-inventory.js", "main service with privacy inventory",
  "source classification", "reject stale scope or unavailable source", "privacy-inventory privacy-input", {
    read: "inventory", export: "fixtures",
  });
boundary("/source/graph", "source-graph.js", "current saved service and matching revision",
  "local graph exporter", "leave existing graph unchanged", "source-graph", "export");
boundary("/source/upgrade-report", "go-tools.js", "trusted main Go service and matching saved revision",
  "Go upgrade report on a private copy", "reject stale files, reopen the saved service and check again",
  "go-tools", "read");
boundary("/source/workflow", "workflow-files.js", "main service with workflow tools",
  "Go file compiler", "reject unsupported runtime or invalid file", "workflow-files", "export");
for (const [kind, tests] of [["fields", "migrations database-review"], ["numbers", "backfill"]]) {
  for (const [suffix, mode] of Object.entries({ preview: "preview", apply: "write", status: "receipt" })) {
    boundary("/" + kind + "/" + suffix, kind === "fields" ? "migrations.js" : "project.js",
      "reviewed project and database scope", "live database or supported offline plan",
      "reject stale previews and reconcile unconfirmed changes", tests, mode);
  }
}
boundary("/fields/revision", "migrations.js", "matching source and service profile",
  "schema revision plan", "distinguish offline plans from observed state",
  "database-review postgres-comparison migration-baseline", "preview");

function forSource(scope) {
  const rules = structuredClone(policy);
  rules["/go-init"].tests.push("tests/go-init.cjs");
  rules["/oidc-profile"].tests.push("tests/oidc-provision.cjs");
  rules["/source/upgrade-report"].tests.push("tests/go-tools.cjs");
  rules["/fields/revision"].tests.push("tests/browser/offline-rollback.cjs");
  const operations = rules["/operations"];
  operations.tests.push("tests/operations-requests.cjs", "tests/operations-storage.cjs", "tests/operations-transfer-controls.cjs");
  if (scope.actions.has("extensionDocs")) {
    operations.implementation += ", operation-extensions.js";
    operations.provider += ", Go CLI and trusted extension lock";
    operations.tests.push("tests/browser/extension-docs.cjs");
    operations.actions.extensionDocs = "export";
  }
  if (scope.host.has("operation-builds.js")) {
    operations.implementation += ", operation-builds.js";
    operations.provider += ", local Go cache and private developer artifacts";
    operations.access += ", directly opened saved Go source for builds";
    operations.unavailable += ", refuse stale source or altered output";
    operations.tests.push("tests/browser/developer-builds.cjs", "tests/developer-builds.cjs");
    Object.assign(operations.actions, { buildExport: "write", removeBuild: "write", downloadBuild: "export" });
  }
  if (scope.host.has("release-checks.js")) {
    operations.implementation += ", operation-release.js, release-checks.js";
    operations.provider += ", local database or operator-owned loopback release probe";
    operations.access += ", confirmed single-use review bound to signed artifact and target";
    operations.unavailable += ", renew an expired review or inspect the release receipt";
    operations.tests.push("tests/browser/release-checks.cjs", "tests/release-checks.cjs");
    Object.assign(operations.actions, { reviewReleaseCheck: "preview", checkRelease: "write" });
  }
  if (scope.host.has("privacy-report.js")) {
    const row = rules["/source/privacy"];
    row.implementation += ", privacy-report.js";
    row.provider += ", Go CLI for approved local file";
    for (const name of ["anonymize", "discover", "pseudonymize", "register", "release"])
      row.actions[name] = "export";
  }
  return rules;
}

module.exports = { forSource };
