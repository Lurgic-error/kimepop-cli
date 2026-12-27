// The project is trusted code, but its output is not a safe console log. Read
// only known startup stages, structured test counts, event names and the owned listener port.
const { spawn } = require("node:child_process");
const { createRequire } = require("node:module");
const { createInterface } = require("node:readline");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");
const { UserError } = require("../utils/project");

const fault = (message) => {
  throw new UserError(message);
};
const restricted = [
  "KIMEPOP_RELEASE_KEY",
  "KIMEPOP_RELEASE_APPROVAL_KEY",
  "KIMEPOP_RELEASE_RESULT_KEY",
  "KIMEPOP_RELEASE_SIGNING_SEED",
  "KIMEPOP_RELEASE_RUNNER",
  "KIMEPOP_PROBE_CERT",
  "KIMEPOP_PROBE_KEY",
  "KIMEPOP_PROBE_CA",
  "KIMEPOP_GUI_RELEASES",
  "KIMEPOP_GUI_OIDC_DIR",
  "KIMEPOP_GUI_DEADLINE_DIR",
  "KIMEPOP_DEADLINE_URL",
  "KIMEPOP_DEADLINE_KEY",
  "KIMEPOP_DEADLINE_CA",
  "KIMEPOP_EXPIRY_CA",
  "KIMEPOP_EXPIRY_URL",
  "KIMEPOP_EXPIRY_TOKEN",
  "KIMEPOP_DELIVERY_KEY",
  "KIMEPOP_EXTENSION_KEYS",
  "KIMEPOP_CONSOLE_IAM",
  "KIMEPOP_INTEGRATION_MONITOR_TOKEN",
  "KIMEPOP_INTEGRATION_OPERATOR_TOKEN",
];
function runtimeEnvironment(source) {
  const result = { ...source };
  for (const key of restricted) delete result[key];
  for (const key of Object.keys(result)) {
    if (/^KIMEPOP_(?:LINK|EXTERNAL)_.*_(?:ORIGIN|TOKEN|TOKEN_URL|CLIENT_ID|CLIENT_SECRET|TOKEN_CA_FILE)$|^KIMEPOP_GUI_EXPIRY_TOKEN_/i.test(key)) delete result[key];
  }
  return result;
}
function toolEnvironment(source) {
  const env = {};
  for (const key of "PATH HOME USER TMPDIR TEMP TMP GOPATH GOMODCACHE GOCACHE GOROOT GOMAXPROCS SYSTEMROOT NODE_PATH".split(
    " ",
  )) {
    if (source[key]) env[key] = source[key];
  }
  return { ...env, GOWORK: "off", NODE_ENV: "test", CI: "true" };
}

// Go starts a test binary and Jest tests may start helpers. Terminate only
// this invocation's process group, never the console or another project's run.
async function stopTool(child) {
  if (!Number.isSafeInteger(child.pid) || child.pid <= 1) return false;
  if (process.platform !== "win32") {
    try {
      return process.kill(-child.pid, "SIGKILL");
    } catch (error) {
      if (error.code === "ESRCH") return true;
    }
  } else if (process.env.SystemRoot && path.isAbsolute(process.env.SystemRoot)) {
    const stopped = await new Promise((resolve) => {
      const killer = spawn(
        path.join(process.env.SystemRoot, "System32", "taskkill.exe"),
        ["/F", "/T", "/PID", String(child.pid)],
        { stdio: "ignore", windowsHide: true, timeout: 5000 },
      );
      killer.once("error", () => resolve(false));
      killer.once("close", (code) => resolve(code === 0));
    });
    if (stopped) return true;
  }
  // Stop the direct child even if the platform could not confirm tree termination.
  child.kill("SIGKILL");
  return false;
}

function tool(cmd, args, { cwd, env, limit = 180000, signal, lines, collect = false, allowFailure = false }) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const child = spawn(cmd, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "ignore"],
      detached: process.platform !== "win32",
      windowsHide: true,
    });
    let output = "",
      bad = false,
      stopping;
    if (lines) {
      const input = createInterface({ input: child.stdout });
      input.on("line", (line) => {
        if (line.length < 256 * 1024) lines(line);
      });
    } else if (collect) {
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        if (output.length + chunk.length > 8 << 20) cancel();
        else if (!bad) output += chunk;
      });
    } else child.stdout.resume();
    function cancel() {
      bad = true;
      stopping ??= stopTool(child).catch(() => false);
    }
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    const timer = setTimeout(cancel, limit);
    child.once("error", () => {
      bad = true;
    });
    child.once("close", async (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      if (stopping && !(await stopping))
        reject(new UserError("Outcome unknown. Check local processes before running this task again."));
      else if (bad || code === null || (!allowFailure && code !== 0)) reject(new Error("Command failed"));
      else resolve({ code, output });
    });
  });
}

async function runChecks({ root, cli, env, read }, task, go, run, signal) {
  const settings = { cwd: root, env: toolEnvironment(env()), signal };
  if (task === "build") {
    if (go) {
      await tool("go", ["build", "-mod=readonly", "-o", require("node:os").devNull, "."], {
        ...settings, env: { ...settings.env, GOTOOLCHAIN:"local", GOPROXY:"off" },
      });
      run.message = "Built the Go application with the local module cache.";
    } else {
      await tool(process.execPath, [path.join(__dirname, "workspace-build.js")], settings);
      run.message = "Compiled the generated CommonJS sources without executing project scripts.";
    }
    return;
  }
  if (task === "doctor") {
    await tool(cli[0], [...cli.slice(1), "doctor"], settings);
    return;
  }
  const checks = require("./operation-checks");
  if (typeof task === "string" && Object.hasOwn(checks.titles, task))
    return checks.runCheck(tool, cli, settings, task, go, run, read);
  if (task !== "tests" && task !== "integration") fault("Unknown task.");
  const summarize = require("./operation-tests");
  const report = summarize(root, go, read?.()?.design?.modules || []);
  const linked = ["tests", "integration"].includes(run.kind) && summarize.hasBindings(root, go);
  let code;
  if (go) {
    const filter = task === "integration" ?
      ["-run", "^(TestGeneratedContract|TestReferenceContracts|TestRecordActions|Test.*Integration.*)$"] : [];
    ({ code } = await tool("go", ["test", "-json", "-count=1", ...filter, "./..."], {
      ...settings,
      allowFailure: true,
      lines: report.line,
    }));
  } else {
    const jest = createRequire(path.join(root, "package.json")).resolve("jest/bin/jest");
    const filter = task === "integration" ?
      [String.raw`((^|/)(routes|actions|references|events|integration|api)|\.integration)\.test\.js$`] : [];
    const result = await tool(process.execPath, [jest, "--runInBand", "--json", "--silent", "--ci", ...filter], {
      ...settings,
      allowFailure: true,
      collect: true,
    });
    code = result.code;
    report.jest(JSON.parse(result.output));
    if (linked) {
      // Generated Jest roots cover src/*.test.js. The service client is a
      // separate node:test file. Retain the same environment and cancellation.
      signal?.throwIfAborted();
      if (!run.revision || read?.()?.revision !== run.revision || !summarize.hasBindings(root, false))
        fault("The source changed before the service link tests. Review the current source and run again.");
      const reporter = require("node:url").pathToFileURL(require.resolve("./operation-link-reporter")).href;
      const binding = await tool(
        process.execPath, ["--test", "--test-reporter", reporter, "integrations/client.test.cjs"],
        { ...settings, allowFailure: true, collect: true },
      );
      report.nodeLinks(JSON.parse(binding.output), binding.code);
      code ||= binding.code;
    }
  }
  report.save(run, linked);
  if (linked && run.bindingTests !== "Passed")
    fault(run.bindingTests === "Failed" ? "Service link tests failed. Check the generated client and contract." :
      "No service link test passed. Review the generated client tests.");
  const failed = run.suiteFailures > 0;
  if (code || failed || !run.counts.passed)
    fault(
      failed && !run.counts.failed
        ? "A suite failed outside a test assertion. Check compilation and setup in your local checkout."
        : failed
          ? "Tests failed. Inspect the failing suite in your local checkout."
          : "No successful test run. Check dependencies and the generated test configuration.",
    );
}

// Go's build overlay leaves authored source untouched. The generated main
// retains its TLS configuration, authentication, middleware and shutdown path.
function overlay(root, dir, plugins, policy) {
  const file = fs.realpathSync(path.join(root, "main.go"));
  const source = fs.readFileSync(file, "utf8");
  const marker = "handler := core.Handler(db, modules.All, auth, modules.OpenAPI)";
  if (!source.includes(marker) || !source.includes("server.ListenAndServe()"))
    fault("Upgrade to a supported generated server entry point.");
  const code =
    source
      .replace("import (", 'import (\n consoleNet "net"\n consoleRand "crypto/rand"\n')
      .replace(
        marker,
        `
 for i := range modules.All {
   original := modules.All[i].OnEvent
   modules.All[i].OnEvent = func(e application.Event) {
      if m:=modules.All[i]; m.Key==e.Module || (e.Module=="auth" && m.IAM && m.Key=="users") {
        declared := e.EventName==m.Prefix+"_COPIES_SYNCED" || e.EventName==m.Prefix+"_READ" ||
          (m.IAM && (e.Module=="auth" || e.EventName=="IAM_USER_PASSWORD_CHANGED"))
        for _,route:=range m.Routes { if route.Event==e.EventName { declared=true; break } }
        if declared { consoleSend(map[string]any{"event":e.EventName, "module":m.Key, "eventId":e.EventID}) }
      }
      if original != nil { original(e) }
   }
 }
 ${marker}
 consoleBase := http.Handler(handler)
 handler = http.HandlerFunc(func(w http.ResponseWriter,r *http.Request){
   if os.Getenv("KIMEPOP_CONSOLE_REQUEST_ID")=="1" { w.Header().Set("X-Request-ID",consoleRand.Text()) }
   if os.Getenv("KIMEPOP_CONSOLE_NOSTORE")=="1" { w.Header().Set("Cache-Control","no-store") }
   consoleBase.ServeHTTP(w,r)
 })`,
      )
      .replace('server.ListenAndServeTLS("", "")', "consoleListen(server,true)")
      .replace("server.ListenAndServe()", "consoleListen(server,false)") +
    `
var consolePipe = os.NewFile(3,"console")
func consoleSend(data map[string]any) {
 if raw,err:=json.Marshal(data);err==nil { _,_ = consolePipe.Write(append(raw,10)) }
}
func consoleListen(s *http.Server, secure bool) error {
 listener,err:=consoleNet.Listen("tcp4","127.0.0.1:0")
 if err!=nil{return err}
 consoleSend(map[string]any{"port":listener.Addr().(*consoleNet.TCPAddr).Port})
 if secure { return s.ServeTLS(listener,"","") }
 return s.Serve(listener)
}
`;
  const entry = path.join(dir, "main.go"),
    manifest = path.join(dir, "overlay.json");
  fs.writeFileSync(entry, code, { mode: 0o600 });
  const Replace = { [file]: entry };
  if (policy) {
    const files = path.join(root, "internal/core/files.go");
    if (fs.existsSync(files)) {
      const src = fs.readFileSync(files, "utf8"),
        destination = path.join(dir, "files.go");
      const marker = "f.Body = body";
      if (!src.includes(marker)) fault("Upgrade the managed file handler before applying upload limits.");
      const types = policy.types.map((t) => "f.Info.Type!=" + JSON.stringify(t)).join(" && ");
      fs.writeFileSync(
        destination,
        src.replace(
          marker,
          `if len(body)>${policy.limit} || (${types}) { return f,invalid }
    ${marker}`,
        ),
        { mode: 0o600 },
      );
      Replace[fs.realpathSync(files)] = destination;
    }
  }
  fs.writeFileSync(manifest, JSON.stringify({ Replace }), { mode: 0o600 });
  return manifest;
}

async function readLimited(response, limit) {
  const chunks = [];
  for await (const chunk of response.body) {
    limit -= chunk.length;
    if (limit < 0) throw Error();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

// Only an explicit missing endpoint at first launch identifies an older
// Node service. Never downgrade an established probe after a failed check.
async function probeService(origin, signal, mode) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  const read = (path) => fetch(origin + path, { signal: deadline, redirect: "error", cache: "no-store" });
  try {
    let response = await read(mode === "legacy" ? "/health" : "/ready");
    if (mode === "discover" && response.status === 404) {
      await response.body?.cancel();
      response = await read("/health");
      mode = "legacy";
    }
    if (response.status !== 200) {
      await response.body?.cancel();
      throw Error();
    }
    const body = JSON.parse(await readLimited(response, 4096));
    if (mode === "legacy" ? body?.database !== "connected" : body?.success !== true) throw Error();
    return mode === "legacy" ? "legacy" : "ready";
  } catch {
    if (signal.aborted) throw signal.reason;
    fault("The service failed its readiness check. Check the database connection and applied migrations.");
  }
}

// Probe only the owned listener. Older Node templates pointed Swagger's
// "Try it out" at a fixed development port, even on a random console port.
// A missing, slow or incompatible reference must not prevent startup.
async function verifiedOpenAPI(origin, signal) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
  async function read(route, type, limit) {
    const response = await fetch(origin + route, {
      redirect: "manual",
      headers: { Accept: type },
      signal: deadline,
    });
    const redirect = response.headers.get("location");
    if (
      route === "/docs" &&
      [301, 302, 307, 308].includes(response.status) &&
      (redirect === "/docs/" || redirect === origin + "/docs/")
    ) {
      await response.body?.cancel();
      return read("/docs/", type, limit);
    }
    if (response.status !== 200 || response.headers.get("content-type")?.split(";")[0] !== type) {
      await response.body?.cancel();
      throw Error();
    }
    return readLimited(response, limit);
  }
  try {
    const html = await read("/docs", "text/html", 512 * 1024);
    if (
      !html.includes('id="swagger-ui"') ||
      !/<script src="(?:\.\/|\/docs\/dist\/)swagger-ui-bundle\.js"/.test(html)
    )
      return false;
    const document = await read("/docs.json", "application/json", 8 * 1024 * 1024);
    const spec = JSON.parse(document);
    // OpenAPI permits each path and each operation to override the root.
    const local = (value) =>
      value?.servers === undefined ||
      (Array.isArray(value.servers) &&
        value.servers.every((server) => ["/", origin, origin + "/"].includes(server?.url)));
    return (
      /^3\.\d+\.\d+$/.test(spec.openapi) &&
      local(spec) &&
      !!spec.paths &&
      typeof spec.paths === "object" &&
      !Array.isArray(spec.paths) &&
      Object.entries(spec.paths).every(
        ([route, methods]) =>
          /^\/(?![\\/])/.test(route) &&
          typeof methods === "object" &&
          local(methods) &&
          Object.values(methods).every(local),
      ) && document
    );
  } catch {
    return false;
  }
}

function runtime({ root, env, stateDir, settings: projectSettings, deployment }, event, shutdown) {
  let active = null;
  const status = () =>
    active
      ? {
          status: active.stopping ? "Stopping" : active.origin ? "Running" : "Starting",
          ...(!active.stopping && !active.origin && active.stage ? { stage: active.stage } : {}),
          origin: active.origin,
          ...(active.readiness && active.origin && !active.stopping
            ? { readiness: { ...active.readiness } }
            : {}),
          ...(active.swagger && !active.stopping ? { swagger: true } : {}),
          started: active.started,
          revision: active.revision,
          ...(active.auditReadOnly ? { auditReadOnly: true } : {}),
          ...(active.eventJournal ? { eventJournal: true } : {}),
        }
      : { status: "Stopped", origin: null };
  const origin = () => (active?.stopping ? null : (active?.origin ?? null));
  async function checkListener(owned, address, mode, signal) {
    try {
      const probe = await probeService(address, signal, mode);
      if (active !== owned || owned.stopping) fault("The service changed. Check the current server.");
      owned.readiness = { state: probe === "legacy" ? "legacy" : "passed", at: Date.now() };
      return probe;
    } catch (error) {
      if (active === owned && !owned.stopping && !signal.aborted)
        owned.readiness = { state: "failed", at: Date.now() };
      throw error;
    }
  }
  async function checkHealth(signal) {
    const owned = active;
    if (!origin()) fault("Start the local server first.");
    if (!owned.probe) fault("Use an authorized mutual TLS probe for this profile.");
    return checkListener(owned, owned.origin, owned.probe, signal);
  }
  async function stop() {
    const owned = active;
    if (!owned) return false;
    if (owned.stopResult) return owned.stopResult;
    owned.stopping = true;
    const child = owned.child;
    if (!child) return false;
    // Only a normal exit confirms the drain. Duplicate close requests must
    // share one signal and one result, including the forced-stop path.
    owned.stopResult = new Promise((resolve) => {
      let forced = false;
      const timer = setTimeout(() => {
        forced = true;
        child.kill("SIGKILL");
      }, 12000);
      child.once("close", (code, signal) => {
        clearTimeout(timer);
        resolve(!forced && !owned.failed && !signal && code === 0);
      });
    });
    child.kill("SIGTERM");
    return owned.stopResult;
  }
  async function start(design, revision, signal, plugins, policy, extensions) {
    if (active) fault("Stop this server before starting another.");
    if (require("../utils/reviewProtection").staleInstalledScopes(root, design).length)
      fault("Upgrade the runtime and regenerate record access before starting this service.");
    if (design.modules.some(m => m.behavior?.schedule?.expireFrom)) {
      const source = require("./project");
      let checked = false;
      try {
        checked = require("./operation-deadlines").checkSource(source.sourceFiles(root), design, source.generatedModule);
      } catch { /* Unreadable or inconsistent worker sources are not ready. */ }
      if (!checked) fault("Upgrade the runtime and regenerate scheduled expiry before starting this service.");
    }
    const go = design.runtime === "go";
    const known = new Set(design.modules.map((m) => m.name));
    const catalogue = new Map();
    // Only generated event names enter the inbox. A repeated envelope in
    // the active process is a delivery retry, never a second business change.
    const seen = new Set();
    if (!go && design.modules.some((m) => m.name === "users" && m.domain === "iam")) {
      const auth = [
        "LOGIN_SUCCEEDED",
        "LOGIN_FAILED",
        "REFRESHED",
        "LOGGED_OUT",
        "SESSION_REUSE_DETECTED",
        "SESSION_REVOCATION_FAILED",
      ];
      for (const name of auth) catalogue.set("IAM_AUTH_" + name, "users");
      catalogue.set("IAM_USER_PASSWORD_CHANGED", "users");
    }
    if (!go)
      for (const name of known) {
        if (name.length > 127 || !/^[A-Za-z][A-Za-z0-9]*(?:\/[A-Za-z][A-Za-z0-9]*)*$/.test(name)) continue;
        try {
          const file = path.join(fs.realpathSync(root), "src/modules", name, "_generated/events.js");
          const stat = fs.lstatSync(file);
          if (!stat.isFile() || stat.size > 262144 || fs.realpathSync(file) !== file) continue;
          const text = fs.readFileSync(file, "utf8");
          for (const row of text.matchAll(/^\s*[A-Z0-9_]+:\s*"([A-Za-z0-9_.:-]{1,125})",?\s*$/gm)) {
            catalogue.set(row[1], catalogue.has(row[1]) && catalogue.get(row[1]) !== name ? null : name);
          }
        } catch {
          /* Missing or customized metadata cannot identify a module. */
        }
      }
    const dir = fs.mkdtempSync(path.join(stateDir, "server-"));
    const owned = (active = { revision, started: Date.now(), origin: null, stopping: false });
    const cleanup = () => {
      owned.sessions?.close();
      if (active === owned) active = null;
      fs.rmSync(dir, { recursive: true, force: true });
    };
    try {
      const reviewedIdentity = projectSettings?.oidcStatus?.();
      const inherited = projectSettings?.serverEnvironment ? projectSettings.serverEnvironment() : env();
      const settings = runtimeEnvironment(inherited);
      // Only supported sources can be archived. Other projects remain runnable.
      const bindSource = () => {
        try {
          return require("./service-archive").sourceScope({
            root,
            design,
            settings: projectSettings,
            deployment,
            environment: settings,
          });
        } catch {
          return null;
        }
      };
      owned.archiveSource = bindSource();
      if (
        process.platform !== "win32" &&
        !design.enterprise &&
        (go || settings.OIDC_DISCOVERY !== "true") &&
        !settings.KIMEPOP_IAM_ORIGIN &&
        !settings.KIMEPOP_ACCOUNT_POLICY &&
        settings.AUTH_MODE === "jwt" &&
        settings.JWT_ISSUER?.trim() &&
        settings.JWT_AUDIENCE?.trim() &&
        !design.modules?.some((m) => m.domain === "iam")
      ) {
        owned.sessions = await require("./issuer-bridge")();
        settings.KIMEPOP_CONSOLE_IAM = owned.sessions.socket;
      }
      if (!go) settings.KIMEPOP_SIGNED_RESPONSE_POLICY = JSON.stringify(extensions || {});
      settings.KIMEPOP_CONSOLE_REQUEST_ID = plugins.includes("requestId") ? "1" : "0";
      settings.KIMEPOP_CONSOLE_NOSTORE = plugins.includes("noStore") ? "1" : "0";
      if (policy) {
        settings.ALLOWED_MIME_TYPES = policy.types.join(",");
        settings.MAX_UPLOAD_BYTES = String(policy.limit);
      }
      const api = path.join(dir, process.platform === "win32" ? "api.exe" : "api");
      if (go) {
        await tool("go", ["build", "-overlay", overlay(root, dir, plugins, policy), "-o", api, "."], {
          cwd: root,
          signal,
          env: toolEnvironment(settings),
        });
      }
      if (signal.aborted || owned.stopping) throw Error();
      // Building Go and opening a local issuer can both yield. A profile
      // may have been added, withdrawn or rotated while the action was busy.
      const currentIdentity = projectSettings?.oidcStatus?.();
      if ((reviewedIdentity || currentIdentity) &&
          (!reviewedIdentity?.scope || reviewedIdentity.scope !== currentIdentity?.scope))
        fault("The OIDC profile changed during startup. Review permissions in Environment before starting.");
      // Generate fresh, independent monitor and operator capabilities after
      // building. Never persist or expose them in status or tool environments.
      owned.links = require("./integration-proxy").create(root, design, inherited);
      const child = (owned.child = spawn(
        go ? api : process.execPath,
        go ? [] : [path.join(__dirname, "operation-node.js"), stateDir, String(owned.started), "--report-startup"],
        {
          cwd: root,
          env: { ...settings, ...owned.links?.environment, PORT: "0", HOST: "127.0.0.1", KIMEPOP_CONSOLE_AUDIT: "1" },
          stdio: ["ignore", "ignore", "ignore", "pipe"],
          windowsHide: true,
        },
      ));
      const terminate = () => child.kill("SIGTERM");
      process.once("exit", terminate);
      child.once("error", () => {
        owned.failed = true;
      });
      child.once("close", () => {
        process.removeListener("exit", terminate);
        cleanup();
        if (!owned.stopping && owned.origin) shutdown();
      });
      // A cold Node project can load its modules, connect to storage and build
      // routes in separate slow steps. Only the next known step earns time.
      // No child output can move the absolute limit or declare the API ready.
      const steps = [
        ["application", "Loading application"],
        ["database", "Connecting database"],
        ["routes", "Preparing routes"],
      ];
      const started = performance.now();
      let address, step = 0, deadline = started + 30_000;
      if (!go) owned.stage = "Loading modules";
      createInterface({ input: child.stdio[3] }).on("line", (line) => {
        try {
          const data = JSON.parse(line);
          if (!go && !address && step < steps.length && data.startup === steps[step][0]) {
            const now = performance.now();
            if (now < deadline) {
              owned.stage = steps[step++][1];
              deadline = Math.min(now + 30_000, started + 90_000);
            }
          }
          if (go || data.eventJournal === true) owned.eventJournal = true;
          if (!go && data.auditReadOnly === true) owned.auditReadOnly = true;
          if (!address && performance.now() < deadline &&
              Number.isSafeInteger(data.port) && data.port >= 1024 && data.port <= 65535)
            address = (design.enterprise ? "https" : "http") + "://127.0.0.1:" + data.port;
          const source = go ? data.module : catalogue.get(data.event);
          if (
            owned !== active ||
            owned.stopping ||
            !owned.origin ||
            !source ||
            !known.has(source) ||
            typeof data.event !== "string" ||
            !/^[a-zA-Z0-9_.:-]{1,125}$/.test(data.event) ||
            typeof data.eventId !== "string" ||
            !/^[a-zA-Z0-9_-]{16,128}$/.test(data.eventId) ||
            seen.has(data.eventId)
          )
            return;
          if (seen.size >= 2048) seen.delete(seen.values().next().value);
          seen.add(data.eventId);
          event(data.event, source, go ? data.eventId : data.journalId);
        } catch {
          /* Ignore malformed diagnostics. */
        }
      });
      while (owned === active && !owned.failed && !signal.aborted && !owned.stopping) {
        if (!address && performance.now() >= deadline)
          fault("Startup timed out during " + (owned.stage?.toLowerCase() || "server launch") +
            ". Check project dependencies, database availability and recent migrations.");
        if (address) {
          if (!go) owned.stage = "Checking readiness";
          if (!design.enterprise) {
            owned.probe = await checkListener(owned, address, go ? "ready" : "discover", signal);
          }
          owned.swagger = !!(await verifiedOpenAPI(address, signal));
          if (owned !== active || owned.stopping || signal.aborted) throw Error();
          // Some SQLite projects first create their file during startup.
          owned.archiveSource ??= bindSource();
          owned.origin = address;
          return;
        }
        await delay(75);
      }
      throw Error();
    } catch (e) {
      if (owned.child) {
        if (active === owned) await stop();
      } else cleanup();
      if (e instanceof UserError) throw e;
      fault(
        "Startup failed." + (owned.stage ? " Last step was " + owned.stage.toLowerCase() + "." : "") +
          " Check dependencies, authentication settings and applied migrations, then run diagnostics.",
      );
    }
  }
  function bindIssuer(check) {
    if (!active?.sessions || !active.origin || active.stopping) return false;
    active.sessions.bind(check);
    return true;
  }
  async function integration(d) {
    const child=active;
    if (!origin() || !child?.links || child.revision !== d.revision)
      fault("Start this service with the current integration contracts.");
    // Use the existing managed monitor and the same bounded readiness
    // probe used at startup. Neither a URL nor a token comes from the page.
    const health=d.action==="integrationHealth";
    const outcome=await child.links.call(health?{...d,action:"integrationStatus"}:d,origin(),env());
    if (child!==active || child.stopping) fault("The service changed. Reopen its status.");
    if (!health) return outcome;
    let readiness="unknown";
    if (child.probe) {
      try {
        readiness=await checkHealth(AbortSignal.timeout(6000));
      } catch {
        readiness="failed";
      }
    }
    if (child!==active || child.stopping) fault("The service changed. Reopen its status.");
    return {
      service:outcome.service,
      integrations:outcome.integrations.map(({id,version,enabled})=>({id,version,enabled})),
      readiness,checkedAt:new Date().toISOString(),
    };
  }
  async function readOpenAPI(revision) {
    const child = active;
    if (!child?.swagger || !origin() || child.revision !== revision)
      fault("Start the current service and check its Swagger UI before comparing.");
    // Only a fresh, bounded public reference from the exact managed process.
    // Never send a user's file, credentials or a caller-selected address.
    const document = await verifiedOpenAPI(child.origin, AbortSignal.timeout(5000));
    if (!document || active !== child || child.stopping || !origin())
      fault("The service reference changed or could not be read. Refresh the project and try again.");
    return { document };
  }
  return { start, stop, origin, status, checkHealth, readOpenAPI, bindIssuer, integration, archiveSource: () => origin() && active.archiveSource };
}
module.exports = { runtime, runChecks, tool, toolEnvironment, runtimeEnvironment };
