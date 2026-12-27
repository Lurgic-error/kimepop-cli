// A browser can select a signed release and a check, never a host, command,
// credential or database. The private inputs are read again before launch.
// Only the release and the non-sensitive check scope enter the receipt.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const { UserError } = require("../utils/project");
const { tool, toolEnvironment } = require("./operation-runtime");
const labels = {
  preflight: "Database preflight",
  smoke: "Smoke test",
  "post-deploy": "After deployment",
  "post-rollback": "After rollback",
};
const hash = (value) => createHash("sha256").update(value).digest("hex");
const reject = (message = "Review the exact signed release and check again.") => {
  throw new UserError(message);
};
const invalidProfile = "Ask the operator to provision a private local release probe for this project.";
const invalidConnection =
  "Check the selected database. Use a persistent local SQLite file or a direct 127.0.0.1 connection.";
const invalidScope = "Check the enterprise issuer, audience and tenant scope in Environment.";
const invalidRunner = "Review the matching runner receipt and its independent result, or choose Smoke test.";
const privateCredentials = {
  KIMEPOP_PROBE_CERT: "release-client.pem",
  KIMEPOP_PROBE_KEY: "release-client.key",
  KIMEPOP_PROBE_CA: "release-ca.pem",
};
const port = (n) => Number.isSafeInteger(n) && n >= 1024 && n <= 65535;

function file(directory, name, limit, message) {
  try {
    const p = path.join(directory, name);
    const info = fs.lstatSync(p);
    if (
      !info.isFile() ||
      info.nlink !== 1 ||
      info.size < 1 ||
      info.size > limit ||
      (process.getuid && (info.uid !== process.getuid() || info.mode & 0o077))
    )
      reject(message);
    const fd = fs.openSync(p, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    try {
      const stat = fs.fstatSync(fd);
      if (stat.dev !== info.dev || stat.ino !== info.ino || stat.size !== info.size || stat.nlink !== 1)
        reject(message);
      const data = Buffer.alloc(stat.size);
      if (fs.readSync(fd, data, 0, data.length, 0) !== data.length) reject(message);
      return data;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    reject(message);
  }
}
function probe(directory, design, parse) {
  let profile;
  try {
    profile = parse(
      new TextDecoder("utf-8", { fatal: true }).decode(
        file(directory, "release-probe.json", 1024, invalidProfile),
      ),
    );
    if (Object.keys(profile).sort().join() !== "environment,origin,project") reject();
  } catch {
    reject(invalidProfile);
  }
  const { project, environment, origin } = profile;
  const match = typeof origin === "string" && /^(https?):\/\/127\.0\.0\.1:([1-9]\d{3,4})$/.exec(origin);
  if (
    !match ||
    !port(+match[2]) ||
    project !== design.name ||
    typeof environment !== "string" ||
    !/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(environment)
  )
    reject(invalidProfile);
  const credentials = {};
  if (design.enterprise) {
    if (match[1] !== "https")
      reject("Enterprise release probes require HTTPS and a private client certificate.");
    for (const [key, name] of Object.entries(privateCredentials))
      credentials[key] = file(
        directory,
        name,
        64 << 10,
        "Check the operator’s private certificate, key and CA files.",
      );
    try {
      require("node:tls").createSecureContext({
        cert: credentials.KIMEPOP_PROBE_CERT,
        key: credentials.KIMEPOP_PROBE_KEY,
        ca: credentials.KIMEPOP_PROBE_CA,
      });
    } catch {
      reject("Check the operator’s certificate and matching private key.");
    }
  }
  return {
    scope: { environment, target: origin },
    origin,
    credentials,
    proof: Object.values(credentials).map(hash),
  };
}

function localDatabase(ctx, design) {
  const database = design.database;
  const shared = ctx.settings.migrationEnvironment();
  const config = ctx.settings.config?.();
  const selected = config?.profiles.find((p) => p.id === config.active);
  if (
    config?.active &&
    (!selected ||
      selected.driver !== database ||
      selected.uri !== shared.DATABASE_URL ||
      typeof selected.name !== "string" ||
      !/^[a-zA-Z0-9][a-zA-Z0-9 _-]{0,47}$/.test(selected.name) ||
      selected.name.toLowerCase() === "project environment")
  )
    reject(invalidConnection);
  let source = shared.DATABASE_URL;
  let binding = "";
  try {
    if (shared.DB_DRIVER && database !== shared.DB_DRIVER) reject();
    const parsed = require("./database").details(database, source, ctx.root, "go");
    if (database === "sqlite") {
      const stat = fs.lstatSync(parsed.file);
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        fs.realpathSync(parsed.file) !== parsed.file ||
        /[?#]/.test(source)
      )
        reject();
      binding = require("./connection-evidence").fileKey(parsed);
      if (!binding || binding === "missing") reject();
      source = parsed.file;
    } else {
      // Do not infer loopback from DNS, an alternate numeric spelling or
      // a convenient host query override. Disable MongoDB discovery too.
      const local = {
        postgres:
          /^postgres(?:ql)?:\/\/(?:[A-Za-z0-9._~%:+-]+@)?127\.0\.0\.1:[1-9]\d{3,4}\/[\w-]+(?:\?sslmode=(?:disable|require|verify-full))?$/,
        mysql: /^[A-Za-z0-9._~-]+:[^@/\\]*@tcp\(127\.0\.0\.1:[1-9]\d{3,4}\)\/[\w-]+(?:\?parseTime=true)?$/,
        mongodb:
          /^mongodb:\/\/(?:[A-Za-z0-9._~%:+-]+@)?127\.0\.0\.1:[1-9]\d{3,4}\/[\w-]+\?directConnection=true$/,
      };
      if (
        !Object.hasOwn(local, database) ||
        !local[database].test(source) ||
        parsed.host !== "127.0.0.1" ||
        !port(parsed.port) ||
        ["admin", "local", "config"].includes(parsed.database.toLowerCase())
      )
        reject();
    }
  } catch {
    reject(invalidConnection);
  }
  const environment = { DB_DRIVER: database, DATABASE_URL: source };
  if (design.enterprise) {
    const active = shared.JWT_ISSUER ? shared : ctx.settings.serverEnvironment?.();
    if (
      active?.AUTH_MODE !== "jwt" ||
      !active.JWT_ISSUER ||
      !shared.JWT_AUDIENCE ||
      !shared.TENANT_ID ||
      active.JWT_AUDIENCE !== shared.JWT_AUDIENCE ||
      active.TENANT_ID !== shared.TENANT_ID
    )
      reject(invalidScope);
    Object.assign(environment, {
      AUTH_MODE: "jwt",
      JWT_ISSUER: active.JWT_ISSUER,
      JWT_AUDIENCE: shared.JWT_AUDIENCE,
      TENANT_ID: shared.TENANT_ID,
    });
  }
  const display = { sqlite: "SQLite", postgres: "PostgreSQL", mysql: "MySQL", mongodb: "MongoDB" };
  const target = (selected?.name || "Project environment") + " · " + display[database];
  return {
    scope: { environment: "local", database, target },
    environment,
    proof: [config?.active, binding, hash(JSON.stringify(environment))],
  };
}

// A newer unresolved attempt must not silently fall back to an older success.
// A stored outcome label alone is insufficient after a lost runner response.
function runnerReceipt(ctx, data, run) {
  try {
    const { release } = run;
    const keys = require("./operation-authorities").approval();
    if (
      run.releasePhase !== "dispatch" ||
      release.approvalAuthority !== keys.approver.fingerprint ||
      release.artifactAuthority !== keys.artifact.fingerprint ||
      !Number.isSafeInteger(run.started) ||
      typeof release.approval !== "string" ||
      !release.approval ||
      !/^[a-f0-9]{64}$/.test(release.runner)
    )
      reject();
    const stored = file(
      path.join(ctx.stateDir, "releases"),
      "attempt-" + hash(release.approval),
      4096,
      invalidRunner,
    );
    const receipt = JSON.parse(stored);
    if (
      !Buffer.from(JSON.stringify(receipt)).equals(stored) ||
      Object.keys(receipt).sort().join() !== "approval,attempted,run" ||
      receipt.approval !== release.approval ||
      receipt.run !== run.id ||
      !Number.isSafeInteger(receipt.attempted) ||
      receipt.attempted < run.started ||
      receipt.attempted > Date.now() ||
      !(Date.parse(release.expires) > receipt.attempted)
    )
      reject();
    if (
      run.status === "Passed" &&
      !run.result &&
      Number.isSafeInteger(run.finished) &&
      run.finished >= receipt.attempted
    )
      return { runnerReceipt: run.id };
    const proofs = data.resultProofs?.filter((p) => p.run === run.id);
    if (run.status !== "Outcome unknown" || run.result?.status !== "applied" || proofs?.length !== 1)
      reject();
    const { result, ...original } = run;
    const proof = require("./operation-results").inspect(ctx.stateDir, original, proofs[0].packet);
    if (
      proof.status !== "applied" ||
      proof.digest !== result.digest ||
      proof.completedAt !== result.completedAt ||
      proof.authority !== result.authority ||
      !Number.isSafeInteger(result.recorded) ||
      result.recorded < Date.parse(proof.completedAt) ||
      result.recorded > Date.now()
    )
      reject();
    return { runnerReceipt: run.id, resultDigest: proof.digest };
  } catch {
    reject(invalidRunner);
  }
}

module.exports = function releaseChecks(ctx, go, data, releases, folder) {
  const reviews = new Map();
  let parse;
  function scope(request) {
    const { design, revision } = ctx.read();
    const { release, check } = request;
    if (
      !go ||
      ctx.deployment ||
      design.runtime !== "go" ||
      request.revision !== revision ||
      typeof check !== "string" ||
      !Object.hasOwn(labels, check) ||
      typeof release !== "string"
    )
      reject();
    const record = releases.entry(release);
    const source = folder();
    const plan = check === "preflight" ? localDatabase(ctx, design) : probe(ctx.stateDir, design, parse);
    const details = {
      kind: check,
      label: labels[check],
      project: design.name,
      version: record.version,
      commit: record.commit,
      artifact: record.sha256,
      ...plan.scope,
    };
    if (check === "post-deploy" || check === "post-rollback") {
      const run = data.runs.find(
        (r) =>
          r.kind === "execute" &&
          r.release?.project === design.name &&
          r.release?.environment === details.environment,
      );
      if (
        !run ||
        run.release.action !== check.slice(5) ||
        run.release.commit !== record.commit ||
        run.release.artifact !== record.sha256 ||
        run.release.version !== record.version ||
        data.runFolders?.[run.id] !== source
      )
        reject(invalidRunner);
      Object.assign(details, runnerReceipt(ctx, data, run));
    }
    return {
      details,
      plan,
      signature: hash(
        JSON.stringify([request, source, details, plan.proof, process.env.KIMEPOP_RELEASE_KEY]),
      ),
    };
  }
  async function review(d, session) {
    if (Object.keys(d).sort().join() !== "action,check,release,revision") reject();
    parse ??= (await import("./web/api-diff.mjs")).readComparisonJSON;
    const request = { release: d.release, check: d.check, revision: d.revision };
    const { details, signature } = scope(request);
    const id = randomUUID(),
      expires = Date.now() + 3 * 60000;
    for (const [key, value] of reviews) if (value.expires < Date.now()) reviews.delete(key);
    if (reviews.size >= 16) reviews.delete(reviews.keys().next().value);
    reviews.set(id, { request, session, expires, details, signature });
    return { id, expires, ...details };
  }
  function recheck(review, session) {
    if (!review || review.session !== session || review.expires <= Date.now()) reject();
    const current = scope(review.request);
    if (current.signature !== review.signature) reject();
    return current.plan;
  }
  function accept(d, session) {
    const review = reviews.get(d.review);
    if (
      !review ||
      d.confirmed !== true ||
      d.prepared !== true ||
      review.request.revision !== d.revision ||
      Object.keys(d).some(
        (key) => !["action", "review", "id", "prepared", "confirmed", "version", "revision"].includes(key),
      )
    )
      reject();
    reviews.delete(d.review);
    recheck(review, session);
    return review;
  }
  async function execute(review, signal, session) {
    const {
      request: { check, release },
      details,
    } = review;
    const historical = check !== "preflight";
    try {
      await releases.validate(release, signal, historical, async (root) => {
        // Validate the original signing key and source above. Only public
        // verification material and the inputs for this check reach the CLI.
        const plan = recheck(review, session());
        const env = {
          ...toolEnvironment(ctx.env()),
          KIMEPOP_RELEASE_KEY: process.env.KIMEPOP_RELEASE_KEY,
          ...plan.environment,
        };
        const target = path.join(ctx.stateDir, "releases", release);
        const files = Object.entries(plan.credentials || {});
        const stage = files.length ? fs.mkdtempSync(path.join(ctx.stateDir, "probe-")) : null;
        try {
          for (const [key, content] of files) {
            const local = path.join(stage, privateCredentials[key]);
            fs.writeFileSync(local, content, { mode: 0o600, flag: "wx" });
            env[key] = local;
          }
          const args = ["release", check, target, ...(plan.origin ? [plan.origin] : [])];
          const { output } = await tool(ctx.cli[0], [...ctx.cli.slice(1), ...args], {
            cwd: root,
            env,
            signal,
            collect: true,
            limit: 150000,
          });
          const result = JSON.parse(output);
          if (
            result.passed !== true ||
            result.check !== check ||
            result.artifact !== details.artifact ||
            result.commit !== details.commit
          )
            reject();
          recheck(review, session());
        } catch (error) {
          if (error instanceof UserError || signal.aborted) throw error;
          // The detached checkout already passed native release verification.
          // Do not mislabel a failed readiness request as missing Git history.
          reject(
            check === "preflight"
              ? "Preflight failed. Check the configured database and applied migration history."
              : "Probe failed. Check the operator profile, service health, readiness and signed revision.",
          );
        } finally {
          if (stage) fs.rmSync(stage, { force: true, recursive: true });
        }
      });
    } catch (error) {
      if (error instanceof UserError || signal.aborted) throw error;
      reject(
        check === "preflight"
          ? "Preflight failed. Check the clean signed source, configured database and applied migration history."
          : "Probe failed. Check the operator profile, service health, readiness and signed revision.",
      );
    }
  }
  return { review, accept, execute };
};
