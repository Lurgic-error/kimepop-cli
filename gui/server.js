// The Node CLI hosts the same offline editor embedded by kimepop-go.
const http = require("node:http");
const https = require("node:https");
const { X509Certificate } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { UserError } = require("../utils/project");

const assets = {
  ...Object.fromEntries(
    ["domain", "operations", "admin", "archive-operator", "api-key-operator", "data", "field-catalog", "setup-guide", "inspector", "service-map"].flatMap((file) =>
      ["js", "css"].map((ext) => ["/" + file + "." + ext, file + "." + ext]),
    ),
  ),
  "/console.js": "console.js",
  "/api-studio.js": "api-studio.js",
  "/api-diff.mjs": "api-diff.mjs",
  "/api-comparison.js": "api-comparison.js",
  "/client-export.js": "client-export.js",
  "/client-export.css": "client-export.css",
  "/contract-tools.js": "contract-tools.js",
  "/contract-tools.css": "contract-tools.css",
  "/contract-json.mjs": "contract-json.mjs",
  "/permission-example.js": "permission-example.js",
  "/permission-example.css": "permission-example.css",
  "/permission-matrix.js": "permission-matrix.js",
  "/permission-matrix.css": "permission-matrix.css",
  "/api-review-worker.mjs": "api-review-worker.mjs",
  "/grant-inspector.js": "grant-inspector.js",
  "/module-compare.js": "module-compare.js",
  "/review-tasks.js": "review-tasks.js",
  "/temporary-access.js": "temporary-access.js",
  "/api-studio.css": "api-studio.css",
  "/workbench.css": "workbench.css",
  "/workbench.js": "workbench.js",
  "/create-resource.js": "create-resource.js",
  "/create-resource.css": "create-resource.css",
  "/project-form.js": "project-form.js",
  "/project-switcher.js": "project-switcher.js",
  "/configuration.js": "configuration.js",
  "/request-limits.js": "request-limits.js",
  "/oidc-access.js": "oidc-access.js",
  "/service-workspace.js": "service-workspace.js",
  "/go-workspace.js": "go-workspace.js",
  "/go-workspace.css": "go-workspace.css",
  "/go-tools.js": "go-tools.js",
  "/go-tools.css": "go-tools.css",
  "/source-history.js": "source-history.js",
  "/source-graph.js": "source-graph.js",
  "/workflow-files.js": "workflow-files.js",
  "/source-history.css": "source-history.css",
  "/workspace-access.js": "workspace-access.js",
  "/workspace-operations.js": "workspace-operations.js",
  "/workspace-operations.css": "workspace-operations.css",
  "/service-workspace.css": "service-workspace.css",
  "/domain.mjs": "domain.mjs",
  "/workflow-editor.js": "workflow-editor.js",
  "/rule-library.mjs": "rule-library.mjs",
  "/project-model.mjs": "project-model.mjs",
  "/implementation-map.mjs": "implementation-map.mjs",
  "/implementation-links.js": "implementation-links.js",
  "/project-catalogue.js": "project-catalogue.js",
  "/project-report.mjs": "project-report.mjs",
  "/project-catalogue.css": "project-catalogue.css",
  "/module-transfer.js": "module-transfer.js",
  "/module-transfer.mjs": "module-transfer.mjs",
  "/design-import.mjs": "design-import.mjs",
  "/design-import.js": "design-import.js",
  "/project-links.mjs": "project-links.mjs",
  "/integration-documents.mjs": "integration-documents.mjs",
  "/openapi-import.mjs": "openapi-import.mjs",
  "/openapi-review.js": "openapi-review.js",
  "/architecture.js": "architecture.js",
  "/architecture-export.mjs": "architecture-export.mjs",
  "/map-views.mjs": "map-views.mjs",
  "/map-views.js": "map-views.js",
  "/architecture.css": "architecture.css",
  "/migrations.js": "migrations.js",
  "/database-care.js": "database-care.js",
  "/db-review.js": "db-review.js",
  "/public-field-name.mjs": "public-field-name.mjs",
  "/privacy.js": "privacy.js",
  "/privacy.css": "privacy.css",
  "/tenants.js": "tenants.js",
  "/tenant-transfer.js": "tenant-transfer.js",
  "/report-designer.js": "report-designer.js",
  "/schema.js": "schema.js",
  "/field-options.mjs": "field-options.mjs",
  "/": "index.html",
  "/kimepop.svg": "kimepop.svg",
  "/style.css": "style.css",
  "/app.js": "app.js",
  "/archive-job.js": "archive-job.js",
  "/drafts.js": "drafts.js",
  "/ui.js": "ui.js",
  "/design.mjs": "design.mjs",
};
const valid = require("./generation-input");

const generate = require("./generate");

// Only the local operator may select a certificate. Project files and browser
// requests have no influence over this listener or the expected browser origin.
async function editorListener() {
  const { KIMEPOP_GUI_TLS_CERT_FILE: certFile, KIMEPOP_GUI_TLS_KEY_FILE: keyFile } = process.env;
  if (certFile === undefined && keyFile === undefined) return http.createServer();
  if (!certFile || !keyFile) throw new UserError("Provide both a localhost certificate and private key.");
  let key;
  try {
    const stat = await fs.lstat(keyFile);
    if (!stat.isFile() || (process.platform !== "win32" && (stat.mode & 0o077) !== 0)) throw new Error();
    const cert = await fs.readFile(certFile);
    const leaf = new X509Certificate(cert);
    if (
      !leaf.checkHost("localhost", { subject: "never" }) ||
      Date.parse(leaf.validFrom) > Date.now() ||
      Date.parse(leaf.validTo) <= Date.now()
    )
      throw new Error();
    key = await fs.readFile(keyFile);
    return https.createServer({ key, cert, minVersion: "TLSv1.2" });
  } catch {
    throw new UserError(
      "Use a valid localhost certificate and matching private key readable only by its owner.",
    );
  } finally {
    key?.fill(0);
  }
}

module.exports = async function gui(options) {
  const {
    port, project, chooseFolder = require("./folder-picker")(),
    chooseCopyParent = Object.hasOwn(options, "chooseFolder") ? null : require("./folder-picker")({ purpose: "source-copy" }),
  } = options;
  const chooseImport = !project && chooseFolder && (Object.hasOwn(options, "chooseFolder")
    ? chooseFolder : require("./folder-picker")({ purpose: "node-import" }));
  require("./deadline-profile").capture(process.env);
  require("./oidc-access").checkHost(process.env);
  const sessions = new Map();
  // Keep a single member console and journal. Each reviewed environment
  // gets its own stable navigation handle so two open tabs stay independent.
  const releaseHandles = new Map(), handlesByMember = new Map();
  function releaseHandle(member, target) {
    if (!sessions.has(member) || !["staging", "production"].includes(target))
      throw new UserError("Review the service and release target again.");
    let handles = handlesByMember.get(member);
    if (!handles) handlesByMember.set(member, handles = new Map());
    if (!handles.has(target)) {
      const token = require("node:crypto").randomUUID();
      handles.set(target, token);
      releaseHandles.set(token, { member, target });
    }
    return handles.get(target);
  }
  const canonical = token => releaseHandles.get(token)?.member || token;
  const receipts = require("./generation-status")();
  const generationCache = require("./generation-archive").cache();
  function prepareProject(directory, member = false) {
    const cli = require("node:fs").existsSync(path.join(directory, "kimepop.json"))
      ? [process.env.KIMEPOP_GO || "kimepop-go"]
      : [process.execPath, require.resolve("../bin/cli")];
    const files = require("node:fs");
    const root = files.realpathSync(directory);
    const reference = files.lstatSync(root, { bigint: true });
    const group =
      !member &&
      !files.existsSync(path.join(directory, ".kimepop/state.json")) &&
      files.existsSync(path.join(directory, "services.json"));
    if (!member && !group && !files.existsSync(path.join(root, "kimepop.json")) &&
        !files.existsSync(path.join(root, ".kimepop/state.json"))) {
      const manifest = require("./go-workspace")(root, Boolean(project));
      if (manifest) return manifest;
    }
    const children = new Map();
    function managedServer(dir, revision) {
      const child = sessions.get(children.get(dir));
      if (!child) return null;
      try {
        child.assertSelection();
        return child.console.managedServer(revision);
      } catch {
        return { status: "Reopen" };
      }
    }
    const workspace = group
      ? require("./service-workspace")(directory, generate, managedServer)
      : require("./project")(directory, cli, undefined, member);
    workspace.read();
    // Keep the process and account of a previously opened member reachable
    // through its operator's session. Never hand its token to another picker.
    workspace.children = children;
    workspace.assertSelection = () => {
      try {
        const entry = files.lstatSync(root, { bigint: true });
        if (
          entry.isDirectory() &&
          entry.dev === reference.dev &&
          entry.ino === reference.ino &&
          files.realpathSync(root) === root
        )
          return;
      } catch {
        /* The original folder is no longer available. */
      }
      throw new UserError("The selected folder was moved or replaced. Reopen the trusted project.");
    };
    if (!group) workspace.runScenarios = (data, signal) => require("./scenario-runner")(root, workspace, data, signal);
    if (!group) workspace.compareModule = (data, signal) => require("./module-compare")({ root, cli, signal }, data);
    if (!group) workspace.privacy = (data, signal) => require("./privacy-inventory")({ root, cli, signal }, data);
    if (!group) workspace.sourceGraph = (data, signal) => require("./source-graph")({ root, cli, signal }, data);
    if (!group) workspace.upgradeReport = (data, signal) => require("./go-tools").upgradeReport({ root, cli, signal }, data);
    if (!group) workspace.workflowFiles = (data, signal) => require("./workflow-files")({ root, signal }, data);
    workspace.sourceHistory = require("./source-history")(root);
    if (!member && chooseCopyParent) {
      workspace.sourceRecovery = workspace.sourceHistory.desktopRecovery(chooseCopyParent, () => {
        workspace.assertSelection();
        if (workspace.operations?.active() || workspace.workspaceActivity?.())
          throw new UserError("Wait for the workspace operation to finish before recovering source files.");
      });
    }
    workspace.sourceReceipts = require("./source-receipts")(workspace, member ? null : chooseCopyParent,
      !member && !group && chooseImport ? async () => {
        const source = await chooseImport();
        workspace.assertSelection();
        return source;
      } : null);
    return workspace;
  }
  function registerProject(workspace) {
    const session = require("node:crypto").randomUUID();
    sessions.set(session, workspace);
    return session;
  }
  function open(directory, member = false) {
    return registerProject(prepareProject(directory, member));
  }
  if (!/^\d+$/.test(port) || Number(port) > 65535) throw new UserError("Choose a port between 0 and 65535.");
  const server = await editorListener();
  const secure = server instanceof https.Server;
  const authority = ({ port }) => {
    const name = secure ? "localhost" : "127.0.0.1";
    return name + (port === (secure ? 443 : 80) ? "" : ":" + port);
  };
  const editorOrigin = (host) => (secure ? "https://" : "http://") + host;
  const session = project ? open(project) : null;
  const canChoose = !project && !!chooseFolder;
  const associate = canChoose && require("./service-association")(chooseFolder, open);
  const initFolder = canChoose && (Object.hasOwn(options, "chooseFolder")
    ? chooseFolder : require("./folder-picker")({ purpose: "go-init" }));
  const initGo = initFolder && require("./go-init")(initFolder, open);
  const cliReference = require("./cli-reference")();
  let busy = false;
  server.on("request", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Kimepop-Host", "console");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
    );
    const fail = (code, message) => res.writeHead(code, { "Content-Type": "text/plain" }).end(message);
    // Existing connections can dispatch after close(). Snapshot the trusted
    // listener for accepted requests before any asynchronous work begins.
    const address = server.address();
    if (!address) return fail(503, "Local console is shutting down.");
    const host = authority(address);
    if (req.headers.host !== host) return fail(403, "Local requests only.");
    const origin = editorOrigin(host);
    try {
      const resource = req.url.split("?")[0];
      if (req.method === "GET" && resource === "/service-examples.json") {
        // Only bundled designs. Never read from the selected project or a URL-supplied path.
        const examples = {};
        try {
          for (const id of [
            "mixed-services",
            "go-embedded",
            "go-standalone",
            "node-embedded",
            "node-standalone",
            "go-with-node-iam",
            "node-with-go-iam",
          ]) {
            const file = path.join(__dirname, "..", "docs", "designs", id + ".kimepop.json");
            examples[id] = JSON.parse(await fs.readFile(file, "utf8"));
          }
        } catch {
          return fail(500, "Service examples unavailable.");
        }
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify(examples));
      }
      if (req.method === "GET" && resource === "/templates/core/utils/workflow-policy.mjs") {
        const code = await fs.readFile(path.join(__dirname, "../templates/core/utils/workflow-policy.mjs"));
        res.setHeader("Content-Type", "text/javascript");
        return res.end(code);
      }
      if (req.method === "GET" && (resource === "/templates/core/utils/fieldValues.js" || resource === "/templates/core/utils/inflection.js")) {
        // Only trusted, bundled helpers. Never resolve a path supplied by the caller.
        const helper = resource === "/templates/core/utils/fieldValues.js"
          ? require.resolve("../templates/core/utils/fieldValues.js")
          : require.resolve("../templates/core/utils/inflection.js");
        const source = await fs.readFile(helper, "utf8");
        res.setHeader("Content-Type", "text/javascript");
        return res.end(
          "const module = {}, Buffer = {byteLength: value => new TextEncoder().encode(value).length};\n" +
            source +
            "\nexport default module.exports;",
        );
      }
      if (req.method === "GET" && Object.hasOwn(assets, resource)) {
        if (canChoose) {
          res.setHeader("X-Kimepop-Folder", "available");
          if (initGo) res.setHeader("X-Kimepop-Go-Init", "available");
          if (chooseImport) res.setHeader("X-Kimepop-Node-Import", "available");
          res.setHeader("X-Kimepop-Association", "available");
        }
        const file = assets[resource];
        res.setHeader(
          "Content-Type",
          file.endsWith(".html") ? "text/html" : file.endsWith(".css") ? "text/css" :
            file.endsWith(".svg") ? "image/svg+xml" : "text/javascript",
        );
        return res.end(await fs.readFile(path.join(__dirname, "web", file)));
      }
      if (
        req.method !== "POST" ||
        ![
          "/service",
          "/go-workspace",
          "/architecture",
          "/workspace-access",
          "/identity",
          "/indexes",
          "/index-preview",
          "/cli-reference",
          "/tenants",
          "/settings",
          "/database",
          "/archive-operator",
          "/oidc-profile",
          "/api-keys",
          "/operations",
          "/admin",
          "/generate",
          "/generation/status",
          "/choose",
          "/go-init",
          "/associate",
          "/scenario-run",
          "/project",
          "/review",
          "/apply",
          "/apply/copy",
          "/apply/status",
          "/apply/cancel",
          "/source/history",
          "/source/recovery",
          "/source/compare",
          "/source/privacy",
          "/source/graph",
          "/source/upgrade-report",
          "/source/workflow",
          "/numbers/preview",
          "/numbers/apply",
          "/numbers/status",
          "/fields/preview",
          "/fields/revision",
          "/fields/status",
          "/fields/apply",
        ].includes(req.url)
      )
        return fail(404, "Not found.");
      if (req.headers.origin !== origin || req.headers["content-type"] !== "application/json")
        return fail(403, "Use the local editor.");
      if (req.url === "/cli-reference") return await cliReference(req, res, fail);
      const associating = req.url === "/associate";
      const initializing = req.url === "/go-init";
      const choosing = req.url === "/choose" || associating || initializing;
      if (initializing && !initGo) return fail(403, "Use the desktop builder to initialize a Go service.");
      if (choosing && !canChoose) return fail(403, "Use the terminal to select a project.");
      const status = req.url === "/generation/status";
      const previewIndex = req.url === "/index-preview";
      const editing = !choosing && !status && !previewIndex && req.url !== "/generate";
      const token = req.headers["x-kimepop-session"];
      const binding = releaseHandles.get(token);
      const workspace = sessions.get(canonical(token));
      if (editing && !workspace)
        return fail(403, "Start a trusted project session and use its private link.");
      if ((req.url === "/go-workspace" && (!workspace?.goWorkspace || binding)) ||
          (editing && workspace.goWorkspace && !["/go-workspace", "/project"].includes(req.url)))
        return fail(403, "Open the matching Go manifest workspace on this computer.");
      if (
        editing &&
        workspace.isWorkspace &&
        ![
          "/project",
          "/architecture",
          "/service",
          "/workspace-access",
          "/review",
          "/apply",
          "/apply/copy",
          "/apply/status",
          "/apply/cancel",
          "/source/history",
          "/source/recovery",
        ].includes(req.url)
      )
        return fail(403, "Open a service to use its project tools.");
      if (["/service", "/workspace-access", "/architecture"].includes(req.url) && !workspace?.isWorkspace)
        return fail(403, "Open a service workspace.");
      // Only the authenticated file tools accept base64 uploads. A privacy
      // action can carry one 8 MiB file and a workflow can carry two 1 MiB files.
      const designRequest = req.url === "/generate" || req.url === "/review";
      const limit = designRequest ? (await import("./web/design.mjs")).designBytes
        : req.url === "/oidc-profile" ? 1024
        : req.url === "/api-keys" ? 32 << 10
        : req.url === "/source/privacy" ? 12 << 20
        : req.url === "/source/workflow" ? 3 << 20 : previewIndex ? 8192 : editing ? 1 << 20 : 1 << 18;
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > limit)
          return fail(413, designRequest ? "Choose a design up to 16 MiB." : "Request too large.");
        chunks.push(chunk);
      }
      let d;
      try {
        if (initializing || ["/api-keys", "/oidc-profile", "/source/compare", "/source/privacy", "/source/recovery", "/source/graph", "/source/workflow", "/source/upgrade-report"].includes(req.url)) {
          if (initializing && size > 1024) return fail(400, "Check the Go project options.");
          const text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
          d = req.url === "/source/privacy" ? await require("./privacy-inventory").decode(text)
            : (await import("./web/api-diff.mjs")).readComparisonJSON(text);
        } else {
          const body = Buffer.concat(chunks);
          d = JSON.parse(body);
          if (req.url === "/fields/revision" && Object.hasOwn(d || {}, "offlineRollback")) {
            if (size > 1024) return fail(400, "Choose a saved project revision.");
            d = (await import("./web/api-diff.mjs")).readComparisonJSON(new TextDecoder("utf-8", { fatal: true }).decode(body));
          }
          if (req.url === "/operations" && (Object.hasOwn(d || {}, "watch") ||
              require("./operation-requests").privateAction(d || {}))) {
            if (size > 1024) return fail(400, "Choose a saved development service.");
            d = (await import("./web/api-diff.mjs")).readComparisonJSON(new TextDecoder("utf-8", { fatal: true }).decode(body));
          }
          // Saved-source actions require a single unambiguous identity.
          if (req.url === "/review" && (d?.task === "regenerate-module" || Object.hasOwn(d || {}, "module") ||
              require("./specification-review").isSpecificationTask(d?.task))) {
            if (size > 1024) return fail(400, "Check the saved service and its revision.");
            d = (await import("./web/api-diff.mjs")).readComparisonJSON(new TextDecoder("utf-8", { fatal: true }).decode(body));
          }
        }
      } catch {
        return fail(400, "Invalid JSON.");
      }
      if (status) {
        if (!receipts.valid(d?.id) || Object.keys(d).length !== 1) return fail(400, "Invalid generation id.");
        const receipt = receipts.get(d.id);
        if (!receipt) return fail(404, "Unknown generation.");
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(receipt));
      }
      const generation = req.url === "/generate" ? req.headers["x-kimepop-generation"] : undefined;
      if (generation !== undefined && !receipts.valid(generation)) return fail(400, "Invalid generation id.");
      if (generation && receipts.get(generation)) return fail(409, "This generation id is already in use.");
      if (!associating && !initializing && choosing && (!d || typeof d !== "object" || Array.isArray(d) || Object.keys(d).length))
        return fail(400, "Select the folder on this computer.");
      if (!choosing && !editing && !previewIndex && !(await valid(d))) return fail(400, "Invalid project design.");
      if (!d || typeof d !== "object" || Array.isArray(d)) return fail(400, "Invalid request.");
      if (req.url === "/go-workspace") {
        if (size > (64 << 10) || !require("./enterprise-tenant-profile").unambiguous(Buffer.concat(chunks).toString("utf8"), d))
          return fail(400, "Supply each workspace field once.");
        const result = await workspace.commands(d);
        res.setHeader("Content-Type", "application/json");
        return res.end(JSON.stringify(result));
      }
      const copy = req.url === "/apply/copy";
      if (copy && (Object.keys(d).length !== 1 || typeof d.id !== "string"))
        return fail(400, "Use a reviewed change and choose the destination on this computer.");
      if (editing) workspace.assertSelection();
      if (req.url === "/operations" && Object.hasOwn(d, "watch") && (binding || workspace.deployment))
        return fail(403, "Open a standalone development project for automatic reload.");
      if (binding && req.url === "/review" && d.task === "regenerate-module")
        return fail(403, "Open the saved service directly to regenerate its modules.");
      if (req.url === "/review" && require("./specification-review").isSpecificationTask(d.task) &&
          (binding || workspace.deployment))
        return fail(403, "Open the Go service directly to review its saved specifications.");
      if (req.url === "/source/recovery" && (binding || workspace.deployment || !workspace.sourceRecovery))
        return fail(403, "Open the source project directly on this computer to recover a separate copy.");
      if (req.url === "/source/compare" && (binding || workspace.deployment || !workspace.compareModule))
        return fail(403, "Open the saved service in its source project to compare specifications.");
      if (req.url === "/source/privacy" && (binding || workspace.deployment || !workspace.privacy))
        return fail(403, "Open the saved service in its source project to review field privacy.");
      if (req.url === "/source/graph" && (binding || workspace.deployment || !workspace.sourceGraph))
        return fail(403, "Open the saved service in its source project to validate declarations.");
      if (req.url === "/source/upgrade-report" && (binding || workspace.deployment || !workspace.upgradeReport))
        return fail(403, "Open the Go service directly to check framework compatibility.");
      if (req.url === "/source/workflow" && (binding || workspace.deployment || !workspace.workflowFiles))
        return fail(403, "Open the saved service in its source project to work with approval files.");
      if (req.url === "/api-keys" && (binding || workspace.deployment))
        return fail(403, "Open the saved Go service directly on this computer to manage API keys.");
      if (req.url === "/oidc-profile" && (binding || workspace.deployment))
        return fail(403, "Open the saved service directly on this computer to review its provider.");
      if (req.url === "/operations" && (binding || workspace.deployment) &&
          require("./operation-requests").privateAction(d))
        return fail(403, "Open the saved Go project directly on this computer.");
      if (req.url === "/archive-operator") {
        if (binding || workspace.deployment)
          return fail(403, "Open the saved service directly on this computer to manage archives.");
        if (size > 512 || !require("./enterprise-tenant-profile").unambiguous(Buffer.concat(chunks).toString("utf8"), d))
          return fail(400, "Supply each archive operation field once.");
      }
      if (binding && req.url === "/database" && d.action === "tenant-operations")
        return fail(403, "Open the trusted local project to review a tenant operation.");
      if (req.url === "/database" && d.action === "tenant-operations" &&
          (size > 512 || !require("./enterprise-tenant-profile").unambiguous(Buffer.concat(chunks).toString("utf8"), d)))
        return fail(400, "Supply each tenant operation field once.");
      if (binding && req.url === "/operations" &&
          ["prepareApproval", "planRelease", "execute"].includes(d.action) &&
          d.workspaceTarget !== binding.target)
        return fail(409, "The target differs from the workspace review. Reopen Releases from Workspace operations.");
      if (editing && (copy || ["/review","/apply","/source/recovery"].includes(req.url)) &&
          (workspace.operations?.active() || workspace.workspaceActivity?.())) {
        if (copy || req.url === "/apply") workspace.sourceReceipts.busy(d.id);
        return fail(409, "Wait for the workspace operation to finish before reviewing source changes.");
      }
      if (
        workspace?.deployment &&
        ["/tenants", "/review", "/apply", "/apply/copy", "/apply/status", "/apply/cancel", "/source/history", "/identity"].includes(req.url)
      )
        return fail(422, "Use the main project to edit shared source or open a different tenant.");
      if (
        workspace?.deployment &&
        [
          "/fields/preview",
          "/fields/revision",
          "/fields/apply",
          "/numbers/preview",
          "/numbers/apply",
          "/indexes",
        ].includes(req.url)
      )
        await workspace.console.verifyDeployment();
      if (req.url === "/architecture") {
        const view = workspace.graph(d);
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(view));
      }
      if (req.url === "/workspace-access") {
        const result = await workspace.access(d);
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
      }
      if (req.url === "/service") {
        if (d.action === "directory" || d.action === "endpoints") {
          const result = workspace.memberDirectory(d, (dir, token) => {
            if (workspace.children.get(dir) !== canonical(token) || !sessions.has(canonical(token)))
              throw new UserError("Reopen this service from the selected workspace.");
            sessions.get(canonical(token)).assertSelection();
          });
          return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
        }
        const memberSession = (directory, prepared) => {
          workspace.assertSelection();
          let session = workspace.children.get(directory);
          if (session) sessions.get(session).assertSelection();
          else {
            prepared?.assertSelection();
            session = prepared ? registerProject(prepared) : open(directory, true);
            sessions.get(session).workspaceActivity = workspace.operations.active;
            workspace.children.set(directory, session);
          }
          return session;
        };
        if (d.action === "operations") {
          if (busy && !["read", "status"].includes(d.verb))
            return fail(409, "Wait for the active source or project update before continuing.");
          // A local setup review cannot add unopened children to the active
          // roster. Publish only the reviewed service the operator chooses.
          const inspectOnly = ["setup", "openSetup", "releaseSelection", "openRelease"].includes(d.verb);
          const owner = dir => inspectOnly && !workspace.children.has(dir)
            ? prepareProject(dir, true) : sessions.get(memberSession(dir));
          const result = await workspace.operations.handle(d, owner, memberSession);
          if (d.verb === "openRelease")
            result.session = releaseHandle(result.session, result.workspaceTarget);
          if (Buffer.isBuffer(result)) return res.writeHead(200, {
            "Content-Type":"application/zip",
            "Content-Disposition":'attachment; filename="workspace.zip"',
          }).end(result);
          return res.writeHead(200, { "Content-Type":"application/json" }).end(JSON.stringify(result));
        }
        const session = memberSession(workspace.service(d));
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ session }));
      }
      if (req.url === "/tenants" && d.action === "status") {
        const data = await workspace.tenants.handle(d);
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data));
      }
      if (req.url === "/settings" && d.action === "change-status") {
        const receipt = await workspace.console.handle("settings", d);
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(receipt));
      }
      if (req.url === "/database" && d.action === "status") {
        const status = await workspace.console.handle("database", d);
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(status));
      }
      if (req.url === "/source/history") {
        const result = workspace.sourceHistory.read(d);
        if (!binding && workspace.sourceRecovery && result.item?.state === "unconfirmed" && !Object.hasOwn(d, "page"))
          result.recovery = workspace.sourceRecovery.status(result.item.id);
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
      }
      if (req.url === "/apply/status" || req.url === "/apply/cancel") {
        const result =
          req.url === "/apply/cancel"
            ? workspace.sourceReceipts.cancel(d.id)
            : workspace.sourceReceipts.status(d.id);
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
      }
      if (req.url === "/indexes" && d.action === "status") {
        const result = await workspace.indexes(d);
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
      }
      if (req.url === "/fields/status") {
        const result = workspace.migrations.status(d);
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
      }
      if (req.url === "/numbers/status" || req.url === "/project") {
        const data = req.url === "/project"
          ? binding ? { ...workspace.read(), workspaceTarget: binding.target } : workspace.read()
          : workspace.numberStatus(d);
        return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data));
      }
      // Navigating away can leave a catalogue read finishing on the host.
      // One same-session action, including the next page's operations status,
      // may follow it. The desktop watcher already retries a busy response.
      // Never queue behind a write, replay a request or skip revision checks.
      if (
        busy.describing && busy.workspace === workspace && !busy.following &&
        ["/settings", "/operations", "/database", "/archive-operator", "/api-keys", "/oidc-profile", "/admin", "/review"].includes(req.url) &&
        !["describe", "activity", "lookup"].includes(d.action) &&
        (req.url === "/operations" ? d.action !== "desktopStatus" : d.action !== "status")
      ) {
        const reading = busy;
        await new Promise((resolve) => {
          const timeout = setTimeout(resolve, 5000);
          reading.following = () => {
            clearTimeout(timeout);
            resolve();
          };
        });
        if (res.destroyed) return;
        if (!server.listening) return fail(503, "Local console is shutting down.");
        if (sessions.get(canonical(token)) !== workspace)
          return fail(403, "Reopen the selected project.");
        workspace.assertSelection();
      }
      if (busy) {
        // Check an existing attempt while this project's write is in flight.
        // Reserving, cancelling and submitting work still use the write lock.
        if (req.url === "/operations" && busy.workspace === workspace && d.action === "lookup") {
          const result = await workspace.console.handle("operations", d);
          return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
        }
        // A reload during a credential change needs the same project's page
        // receipt and read-only activity log. Keep all writes serialized and run normal tenant checks.
        if (
          req.url === "/admin" &&
          busy.route === "/admin" &&
          busy.workspace === workspace &&
          (["describe", "status", "activity"].includes(d.action) ||
            (d.action === "studio" && ["library", "receipt"].includes(d.operation)))
        ) {
          d.consoleOrigin = origin;
          const result = await workspace.console.handle("admin", d);
          return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
        }
        if (req.url === "/admin" && busy.route === "/admin" && busy.workspace === workspace && d.action === "call") {
          return fail(
            409,
            d.confirmed
              ? "The console is busy. This request was not sent. Check the latest record before trying again."
              : "The console is busy. This request was not sent. Wait for the current task to finish.",
          );
        }
        if (copy || req.url === "/apply") workspace.sourceReceipts.busy(d.id);
        return fail(409, busy.route === "/generate"
          ? "Another project is generating. Try again shortly."
          : "The console is busy. Wait for the current task to finish before trying again.");
      }
      busy = { route: req.url, workspace, describing: req.url === "/admin" && d.action === "describe" };
      const controller = new AbortController();
      res.once("close", () => controller.abort());
      try {
        if (req.url === "/source/recovery") {
          const result = await workspace.sourceRecovery.handle(d, controller.signal);
          return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
        }
        if (["/source/compare", "/source/privacy", "/source/graph", "/source/workflow", "/source/upgrade-report"].includes(req.url)) {
          const inspect = req.url === "/source/compare" ? workspace.compareModule
            : req.url === "/source/upgrade-report" ? workspace.upgradeReport
            : req.url === "/source/privacy" ? workspace.privacy
            : req.url === "/source/workflow" ? workspace.workflowFiles : workspace.sourceGraph;
          const result = await inspect(d, controller.signal);
          workspace.assertSelection();
          return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
        }
        if (previewIndex) {
          const preview = require("./index-preview");
          if (!preview.valid(d)) return fail(400, "Choose a service and one to eight distinct index columns.");
          if (d.revision !== undefined && (!workspace || workspace.isWorkspace || workspace.deployment))
            return fail(403, "Open the main service to preview this index.");
          const result = await preview.compile(d, workspace, controller.signal);
          if (!result) return fail(409, "The service or its source changed. Reopen the module and preview again.");
          return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
        }
        if (req.url === "/scenario-run") {
          const result = await workspace.runScenarios(d, controller.signal);
          return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
        }
        if (initializing) {
          const result = await initGo(d, token, controller.signal);
          if (!result) return fail(403, "Check the original Go folder review in this browser session.");
          return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
        }
        if (associating) {
          const receipt = await associate(d, controller.signal);
          return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(receipt));
        }
        if (choosing) {
          const dir = await chooseFolder();
          const session = dir && !controller.signal.aborted ? open(dir) : null;
          return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ session }));
        }
        if (req.url === "/tenants") {
          let data = await workspace.tenants.handle(d);
          if (d.action === "open") {
            let token = workspace.children.get(data.id);
            if (!token) {
              const child = workspace.child(data);
              child.assertSelection = workspace.assertSelection;
              child.read();
              child.console.env();
              child.sourceReceipts = new Map();
              token = require("node:crypto").randomUUID();
              sessions.set(token, child);
              workspace.children.set(data.id, token);
            }
            data = { session: token };
          }
          return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(data));
        }
        if (req.url === "/indexes") {
          const result = await workspace.indexes(d);
          return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
        }
        if (req.url === "/identity") {
          const { design, permissions } = workspace.issuer(d.revision, d.runtime, d.database);
          const zip = await generate(
            design,
            AbortSignal.any([controller.signal, AbortSignal.timeout(300000)]),
            permissions,
          );
          return res
            .writeHead(200, {
              "Content-Type": "application/zip",
              "Content-Disposition": 'attachment; filename="identity.zip"',
            })
            .end(zip);
        }
        if (editing) {
          if (["/admin", "/settings"].includes(req.url) && d && typeof d === "object")
            d.consoleOrigin = origin;
          const exporting = req.url === "/admin" && ["exportClient", "contractTools", "exportDocs"].includes(d?.action);
          if (exporting) d[require("./client-export").taskSignal] = controller.signal;
          if (req.url === "/admin" && d?.action === "studio" && d.operation === "requirement-review")
            require("./requirement-review").bind(d, sessions, canonical(token));
          if (req.url === "/admin" && d?.action === "role-grants" && d.parent !== undefined) {
            // No browser-supplied route or directory can establish sibling access.
            // Resolve the approved parent only after checking the signed administrator.
            d[require("./grant-inspector").directory] = (name, selected) => {
              const parent = sessions.get(d.parent);
              const member = canonical(token);
              if (!parent?.isWorkspace || workspace.deployment)
                throw new UserError("Reopen the IAM service from its workspace.");
              const view = parent.memberDirectory({ action: "role-grants", name, member }, (dir) => {
                if (parent.children.get(dir) !== member || sessions.get(member) !== workspace)
                  throw new UserError("Select this IAM service from its original workspace.");
                workspace.assertSelection();
              });
              return { services: view.services, revision: view.revision, catalog: view.catalogue(selected) };
            };
          }
          const result = ["/admin", "/settings", "/operations", "/database", "/archive-operator", "/api-keys", "/oidc-profile"].includes(req.url)
            ? await workspace.console.handle(req.url.slice(1), d)
            : req.url === "/fields/preview"
              ? await workspace.migrations.preview(d)
              : req.url === "/fields/revision"
                ? await workspace.migrations.revisionPlan(d)
                : req.url === "/fields/apply"
                  ? await workspace.migrations.apply(d)
                  : req.url === "/numbers/preview"
                    ? await workspace.previewNumbers(d)
                    : req.url === "/numbers/apply"
                      ? await workspace.applyNumbers(d)
                      : req.url === "/review"
                        ? await workspace.sourceReceipts.review(d)
                        : await workspace.sourceReceipts.apply(d.id, copy);
          if (exporting || (req.url === "/fields/revision" && d.offlineRollback)) workspace.assertSelection();
          if (req.url === "/operations" && d.action === "downloadBuild" && Buffer.isBuffer(result)) {
            workspace.assertSelection();
            return res.writeHead(200, {
              "Content-Type": "application/octet-stream", "Content-Length": result.length,
              "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
            }).end(result);
          }
          return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(result));
        }
        let zip;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60 * 1000)]);
        const progress = generation && receipts.start(generation);
        try {
          zip = await generate(d, signal, undefined, undefined, progress, generationCache);
        } catch (error) {
          receipts.fail(generation, controller.signal.aborted);
          if (controller.signal.aborted) return;
          if (signal.aborted) return fail(422, "Generation timed out. No project was downloaded.");
          throw error;
        }
        res
          .writeHead(200, {
            "Content-Type": "application/zip",
            "Content-Disposition": `attachment; filename="${d.name}.zip"`,
          })
          .end(zip);
      } finally {
        busy.following?.();
        busy = false;
      }
    } catch (error) {
      if (error instanceof UserError) return fail(422, error.message);
      fail(500, "Could not complete the operation. Check your local files and reopen the project.");
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(Number(port), "127.0.0.1", resolve);
  });
  server.once("close", () => {
    for (const workspace of sessions.values()) workspace.operations?.close();
    for (const workspace of sessions.values()) workspace.console?.close();
  });
  const link = session ? "/#project=" + session : "/";
  if (session) console.log("Private project link. Keep it local. Generation loads trusted project code.");
  console.log(`Kimepop project builder  ${editorOrigin(authority(server.address()))}${link}\nPress Ctrl+C to stop.`);
  return server;
};

// Only the CLI owns process signals. In-process consumers manage their own
// listener lifetime. Stop accepting requests and let outstanding work settle
// before the close handler shuts down managed service processes.
module.exports.launch = async function launch(options) {
  const server = await module.exports(options);
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    server.close();
  }
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  server.once("close", () => {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
  });
  return server;
};

// Use the same data-only design parser, dependency ordering and project
// isolation for the terminal as for a browser download.
module.exports.workspace = async function workspace(file, { output }) {
  const { readDesign, plan, designBytes } = await import("./web/design.mjs");
  const info = await fs.lstat(file);
  if (!info.isFile() || info.size > designBytes) throw new UserError("Provide a saved design file up to 16 MiB.");
  let d;
  try {
    d = plan(readDesign(await fs.readFile(file, "utf8")));
  } catch (e) {
    throw new UserError(e instanceof SyntaxError ? "Invalid design JSON." : e.message);
  }
  if (!(await valid(d))) throw new UserError("Invalid project design.");
  const target = path.resolve(output || d.name + ".zip");
  const exists = () => new UserError("Output already exists. Choose a new filename.");
  try {
    await fs.lstat(target);
    throw exists();
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const data = await generate(d, AbortSignal.timeout(30 * 60 * 1000));
  const temporary = target + "." + require("node:crypto").randomUUID() + ".tmp";
  try {
    await fs.writeFile(temporary, data, { mode: 0o600, flag: "wx" });
    await fs.link(temporary, target);
  } catch (e) {
    if (e.code === "EEXIST") throw exists();
    throw e;
  } finally {
    await fs.rm(temporary, { force: true });
  }
  console.log("Generated " + path.basename(target));
};
