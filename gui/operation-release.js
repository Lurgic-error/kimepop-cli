// Release trust is supplied only at host launch. Project dotenv files and web
// requests cannot select signing keys, runners, artifact paths or targets.
const path = require("node:path");
const fs = require("node:fs");
const { createHash, createPrivateKey, createPublicKey, sign, verify, randomUUID } = require("node:crypto");
const { spawn } = require("node:child_process");
const { zipSync } = require("fflate");
const { tool, toolEnvironment, runChecks } = require("./operation-runtime");
const authorities = require("./operation-authorities");
const { UserError } = require("../utils/project");

const reject = (message) => {
  throw new UserError(message);
};
const digest = (data) => createHash("sha256").update(data).digest("hex");
const bad = () => reject("The release, signature or reviewed source did not match.");
const bytes = (filename, limit = 256 << 20) => {
  const info = fs.lstatSync(filename);
  if (!info.isFile() || info.size > limit) bad();
  return fs.readFileSync(filename);
};
const publicKey = () => {
  const key = Buffer.from(process.env.KIMEPOP_RELEASE_KEY || "", "base64");
  if (key.length !== 32) reject("Configure the operator release key before verifying artifacts.");
  return createPublicKey({
    key: { kty: "OKP", crv: "Ed25519", x: key.toString("base64url") },
    format: "jwk",
  });
};
const manifestBytes = (raw) => Buffer.concat([Buffer.from("kimepop-console-node-v1\0"), raw]);
const approvalBytes = (raw) => Buffer.concat([Buffer.from("kimepop-release-v1\0"), raw]);
const versionPattern = /^v(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z][0-9A-Za-z.-]*)?$/;
const trusted = () =>
  Object.fromEntries(
    [
      "KIMEPOP_RELEASE_KEY",
      "KIMEPOP_RELEASE_RUNNER",
      "KIMEPOP_RELEASE_SIGNING_SEED",
      "KIMEPOP_EXTENSION_KEYS",
    ]
      .filter((k) => process.env[k])
      .map((k) => [k, process.env[k]]),
  );
function nodeSignature(raw) {
  const seed = Buffer.from(process.env.KIMEPOP_RELEASE_SIGNING_SEED || "", "base64");
  if (seed.length !== 32) reject("Configure the operator signing key before building.");
  try {
    const key = createPrivateKey({
      key: { ...publicKey().export({ format: "jwk" }), d: seed.toString("base64url") },
      format: "jwk",
    });
    const signature = sign(null, manifestBytes(raw), key);
    if (!verify(null, manifestBytes(raw), publicKey(), signature)) bad();
    return signature;
  } finally {
    seed.fill(0);
  }
}

async function snapshot(ctx, signal) {
  const git = async (...args) =>
    (
      await tool("git", args, {
        cwd: ctx.root,
        env: {
          ...toolEnvironment(ctx.env()),
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: require("node:os").devNull,
        },
        collect: true,
        signal,
      })
    ).output.trimEnd();
  if (await git("status", "--porcelain", "--untracked-files=all", "--", "."))
    reject("Commit or set aside local changes before building a signed release.");
  const commit = await git("rev-parse", "--verify", "HEAD");
  if (!/^[a-f0-9]{40}([a-f0-9]{24})?$/.test(commit)) bad();
  const list = await git("ls-tree", "-rz", commit, "--", ".");
  const source = Object.create(null),
    inventory = Object.create(null);
  for (const line of list.split("\0").filter(Boolean)) {
    const match = line.match(/^100(?:644|755) blob ([a-f0-9]+)\t([^\r\n\\]+)$/);
    if (!match) bad();
    const [, oid, name] = match;
    if (
      name
        .split("/")
        .some(
          (part) =>
            !part ||
            part === ".." ||
            part === "." ||
            part === "node_modules" ||
            (/^\.env/.test(part) && part !== ".env.example"),
        ) ||
      /\.(key|pem|db|pfx|p12)$/i.test(name)
    )
      bad();
    const raw = bytes(path.join(ctx.root, name), 16 << 20);
    if (
      oid !==
      createHash(oid.length === 40 ? "sha1" : "sha256")
        .update("blob " + raw.length + "\0")
        .update(raw)
        .digest("hex")
    )
      bad();
    inventory[name] = digest(raw);
    if (
      ["package.json", "package-lock.json"].includes(name) ||
      // The generated API reads Swagger CSS at startup and serves the
      // explorer stylesheet on demand. Keep other static files private.
      name === "src/docs/swagger.css" ||
      name === "src/docs/explorer.css" ||
      (name.startsWith("src/") && !name.includes("/tests/") && /\.(js|json|cjs|mjs|yaml|yml)$/.test(name))
    ) {
      if (/-----BEGIN [^\n]*PRIVATE KEY-----/.test(raw.toString()))
        reject("Private key material cannot enter the artifact.");
      source[name] = raw;
    }
  }
  if (!source["package-lock.json"] || !source["package.json"] || !source["src/index.js"])
    reject("Track package.json, package-lock.json and the generated API first.");
  const archive = zipSync(source, { mtime: new Date(2000, 0, 1), level: 6 });
  return { commit, archive, inventory: digest(JSON.stringify(inventory)) };
}

function releases(ctx, go, data) {
  const dir = path.join(ctx.stateDir, "releases");
  const bin = go ? "api" : "service.zip";
  let review = null;
  function entry(id) {
    return (
      data.releases.find((r) => r.id === id && /^[a-f0-9-]{36}$/.test(id)) ||
      reject("Choose a saved release.")
    );
  }
  function checkedVersion(version) {
    if (typeof version !== "string" || version.length > 63 || !versionPattern.test(version))
      reject("Use a release version such as v1.2.3.");
    if (data.releases.some((r) => r.version === version))
      reject("Choose a new version. Existing release artifacts are preserved.");
  }
  async function native(args, signal, signing = false, cwd = ctx.root) {
    const env = { ...toolEnvironment(ctx.env()), ...trusted() };
    if (!signing) delete env.KIMEPOP_RELEASE_SIGNING_SEED;
    // The Go CLI checks the packet on deploy/rollback. Native release build
    // and verify must always use the original artifact authority.
    if (args[0] === "deploy" || args[0] === "rollback")
      env.KIMEPOP_RELEASE_KEY = authorities.approval().approver.value;
    return (
      await tool(ctx.cli[0], [...ctx.cli.slice(1), ...args], {
        cwd,
        env,
        collect: true,
        signal,
        limit: 15 * 60 * 1000,
      })
    ).output;
  }
  // Re-run native verification against the signed commit without switching
  // branches or touching the operator's active checkout. Detached clones use
  // only local Git objects. An absent commit fails closed.
  async function validate(id, signal, historical = false, onVerified) {
    async function verify(root) {
      const record = await verifyAt(id, signal, root);
      // A post-rollback probe must run inside the same verified checkout,
      // while its detached copy still exists.
      return onVerified ? onVerified(root, record) : record;
    }
    if (!historical) return verify(ctx.root);
    const { commit } = entry(id);
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(commit)) bad();
    const stage = fs.mkdtempSync(path.join(dir, "source-"));
    const checkout = path.join(stage, "repository");
    const git = async (cwd, ...args) =>
      (
        await tool("git", ["-c", "core.hooksPath=" + path.join(stage, "no-hooks"), ...args], {
          cwd,
          signal,
          collect: true,
          env: {
            ...toolEnvironment(ctx.env()),
            GIT_CONFIG_NOSYSTEM: "1",
            GIT_CONFIG_GLOBAL: require("node:os").devNull,
            GIT_ALLOW_PROTOCOL: "file",
            GIT_TERMINAL_PROMPT: "0",
            GIT_NO_REPLACE_OBJECTS: "1",
          },
        })
      ).output.trimEnd();
    try {
      const repo = await git(ctx.root, "rev-parse", "--show-toplevel");
      const relative = path.relative(fs.realpathSync(repo), fs.realpathSync(ctx.root));
      if (relative.startsWith("..") || path.isAbsolute(relative)) bad();
      await git(stage, "clone", "--quiet", "--local", "--shared", "--no-checkout", "--", repo, checkout);
      await git(checkout, "checkout", "--quiet", "--detach", commit);
      const root = fs.realpathSync(path.join(checkout, relative));
      if (path.relative(fs.realpathSync(checkout), root).startsWith("..")) bad();
      return await verify(root);
    } catch (error) {
      if (error instanceof UserError) throw error;
      reject(
        "Verification failed. Check that the signed commit is available locally and the artifact is intact.",
      );
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
  async function verifyAt(id, signal, root) {
    const record = entry(id),
      target = path.join(dir, id);
    if (go) {
      const m = JSON.parse(await native(["release", "verify", target], signal, false, root));
      if (
        m.project !== ctx.read().design.name ||
        m.commit !== record.commit ||
        m.binarySHA256 !== record.sha256 ||
        m.version !== record.version
      )
        bad();
    } else {
      const raw = bytes(path.join(target, "release.json"), 65536);
      if (!verify(null, manifestBytes(raw), publicKey(), bytes(path.join(target, "signature"), 1024))) bad();
      const m = JSON.parse(raw);
      const fresh = await snapshot({ ...ctx, root }, signal);
      if (
        fresh.commit !== m.commit ||
        fresh.inventory !== m.source ||
        digest(fresh.archive) !== m.sha256 ||
        m.project !== ctx.read().design.name ||
        m.commit !== record.commit ||
        m.sha256 !== record.sha256 ||
        m.version !== record.version
      )
        bad();
    }
    if (digest(bytes(path.join(target, bin))) !== record.sha256) bad();
    record.verified = Date.now();
    return record;
  }
  async function build(d, design, run, signal) {
    checkedVersion(d.versionName);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const target = path.join(dir, d.id),
      version = d.versionName;
    const record = { id: d.id, version, at: Date.now() };
    if (go) {
      await native(["release", "build", version, target], signal, true);
      const m = JSON.parse(await native(["release", "verify", target], signal));
      Object.assign(record, { commit: m.commit, sha256: m.binarySHA256 });
    } else {
      const initial = await snapshot(ctx, signal);
      await runChecks(ctx, "tests", false, run, signal);
      const after = await snapshot(ctx, signal);
      if (
        initial.inventory !== after.inventory ||
        initial.commit !== after.commit ||
        digest(initial.archive) !== digest(after.archive)
      )
        bad();
      Object.assign(record, { commit: initial.commit, sha256: digest(initial.archive) });
      const manifest = Buffer.from(
        JSON.stringify({ ...record, project: design.name, source: initial.inventory }),
      );
      const signature = nodeSignature(manifest);
      fs.mkdirSync(target, { mode: 0o700 });
      for (const [file, content] of [
        [bin, initial.archive],
        ["release.json", manifest],
        ["signature", signature],
      ])
        fs.writeFileSync(path.join(target, file), content, { mode: 0o600, flag: "wx" });
    }
    record.verified = Date.now();
    data.releases.unshift(record);
    run.message = "Signed and verified " + version + " · " + record.commit.slice(0, 12);
  }
  const targetPattern = go ? /^[a-zA-Z][a-zA-Z0-9-]{0,62}$/ : /^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/;
  // A workspace selection can narrow a review. It never supplies authority
  // to approve, sign, switch environments or start the runner.
  function checkWorkspaceTarget(target, environment) {
    if (target !== undefined && (!["staging", "production"].includes(target) || target !== environment))
      reject("The environment must match the selected workspace target. Review the target in Workspace operations.");
  }
  function launchIdentity() {
    const runner = process.env.KIMEPOP_RELEASE_RUNNER;
    try {
      if (!runner || !path.isAbsolute(runner) || !(fs.lstatSync(runner).mode & 0o111)) bad();
      const content = bytes(runner);
      if (!content.length) bad();
      return { runner, hash: digest(content) };
    } catch {
      reject("Configure a trusted local release runner before preparing approval.");
    }
  }
  // Only prepare the unsigned operator input. This path never uses the
  // private signing seed, registers an approval or starts a delivery.
  async function prepareApproval(d) {
    checkWorkspaceTarget(d.workspaceTarget, d.environment);
    if (
      !["deploy", "rollback"].includes(d.direction) ||
      typeof d.environment !== "string" ||
      !targetPattern.test(d.environment)
    )
      reject(
        "Choose a release action and an environment starting with a letter, up to 63 letters, digits or hyphens.",
      );
    const { hash } = launchIdentity();
    const record = await validate(d.release, undefined, d.direction === "rollback");
    const project = ctx.read();
    if (project.revision !== d.revision || hash !== launchIdentity().hash)
      reject("The release source or runner changed. Review the original files again.");
    return {
      id: "request-" + randomUUID(),
      project: project.design.name,
      action: d.direction,
      environment: d.environment,
      commit: record.commit,
      artifact: record.sha256,
      runner: hash,
      expires: new Date(Date.now() + 1800000).toISOString(),
    };
  }
  function check(packet, record, direction) {
    if (!packet || Object.keys(packet).sort().join(",") !== "approval,signature") bad();
    const { artifact, approver } = authorities.approval();
    const raw = Buffer.from(packet.approval || "", "base64");
    if (!verify(null, approvalBytes(raw), approver.publicKey, Buffer.from(packet.signature || "", "base64")))
      bad();
    const a = JSON.parse(raw);
    if (Object.keys(a).sort().join(",") !== "action,artifact,commit,environment,expires,id,project,runner")
      bad();
    if (
      a.project !== ctx.read().design.name ||
      a.commit !== record.commit ||
      a.action !== direction ||
      !["deploy", "rollback"].includes(direction) ||
      ![a.id, a.environment].every((v) => typeof v === "string" && targetPattern.test(v)) ||
      a.artifact !== record.sha256 ||
      typeof a.expires !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(a.expires) ||
      !(Date.parse(a.expires) > Date.now())
    )
      bad();
    const { runner, hash } = launchIdentity();
    if (hash !== a.runner) bad();
    const receipt = path.join(dir, "attempt-" + digest(a.id));
    if (fs.existsSync(receipt))
      reject("This approval was already attempted. Reconcile the runner outcome first.");
    return {
      a,
      runner,
      receipt,
      approvalAuthority: approver.fingerprint,
      artifactAuthority: artifact.fingerprint,
    };
  }
  async function plan(d) {
    review = null;
    const record = entry(d.release);
    const signed = check(d.packet, record, d.direction);
    checkWorkspaceTarget(d.workspaceTarget, signed.a.environment);
    await validate(d.release, undefined, d.direction === "rollback");
    const { a, approvalAuthority, artifactAuthority } = check(d.packet, record, d.direction);
    checkWorkspaceTarget(d.workspaceTarget, a.environment);
    review = {
      id: randomUUID(),
      workspaceTarget: d.workspaceTarget,
      release: d.release,
      packet: structuredClone(d.packet),
      details: {
        action: a.action,
        project: a.project,
        environment: a.environment,
        approval: a.id,
        approvalAuthority,
        artifactAuthority,
        commit: a.commit,
        artifact: a.artifact,
        runner: a.runner,
        expires: a.expires,
        version: record.version,
      },
      direction: d.direction,
      revision: d.revision,
      expires: Math.min(Date.parse(a.expires), Date.now() + 5 * 60000),
    };
    return {
      id: review.id,
      project: a.project,
      environment: a.environment,
      approval: a.id,
      approvalAuthority,
      action: a.action,
      expires: a.expires,
      commit: a.commit,
      sha256: a.artifact,
      runner: a.runner,
    };
  }
  function accepted(d) {
    if (
      !review ||
      review.id !== d.review ||
      d.workspaceTarget !== review.workspaceTarget ||
      d.revision !== review.revision ||
      d.environment !== review.details.environment ||
      review.expires < Date.now() ||
      d.confirmed !== true ||
      process.env.KIMEPOP_GUI_RELEASES !== "enabled"
    )
      reject("Review a signed approval on an operator-enabled host.");
    return review.details;
  }
  // A preflight checkpoint belongs only to a host that records dispatch
  // before starting the runner. Older or unreadable evidence stays unknown.
  function interruptedBeforeLaunch(run) {
    if (run.releasePhase !== "preflight" || !run.release?.approval) return false;
    try {
      return (
        fs.lstatSync(dir).isDirectory() &&
        !fs.lstatSync(path.join(dir, "attempt-" + digest(run.release.approval)), { throwIfNoEntry: false })
      );
    } catch {
      return false;
    }
  }
  async function execute(d, signal, checkpointDispatch) {
    accepted(d);
    const pending = review;
    review = null;
    const record = await validate(pending.release, signal, pending.direction === "rollback");
    const { a, runner, receipt, approvalAuthority, artifactAuthority } = check(
      pending.packet,
      record,
      pending.direction,
    );
    if (
      approvalAuthority !== pending.details.approvalAuthority ||
      artifactAuthority !== pending.details.artifactAuthority
    )
      bad();
    const artifact = path.join(dir, record.id, bin);
    const stage = fs.mkdtempSync(path.join(dir, "review-"));
    try {
      const packet = path.join(stage, "approval.json");
      fs.writeFileSync(packet, JSON.stringify(pending.packet), { mode: 0o600, flag: "wx" });
      if (go) await native([a.action, artifact, packet, "--dry-run"], signal);
      const compiled = bytes(runner),
        bundle = bytes(artifact);
      if (
        digest(compiled) !== a.runner ||
        digest(bundle) !== a.artifact ||
        Date.parse(a.expires) <= Date.now() ||
        signal.aborted
      )
        bad();
      const program = path.join(stage, "runner");
      if (!go) fs.writeFileSync(program, compiled, { flag: "wx", mode: 0o700 });
      fs.writeFileSync(receipt, JSON.stringify({ approval: a.id, run: d.id, attempted: Date.now() }), {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
      try {
        checkpointDispatch();
        if (go) await native([a.action, artifact, packet], signal);
        else
          await new Promise((resolve, reject) => {
            const child = spawn(program, [a.action, a.project, a.environment, a.id, a.commit, a.artifact], {
              cwd: stage,
              env: {},
              stdio: ["pipe", "ignore", "ignore"],
              timeout: Math.min(900000, Math.max(1, Date.parse(a.expires) - Date.now())),
              signal,
            });
            child.once("error", reject);
            child.once("close", (code) => (code === 0 ? resolve() : reject(Error())));
            child.stdin.on("error", reject);
            child.stdin.end(bundle);
          });
        record.lastRun = { action: a.action, approval: a.id, environment: a.environment, at: Date.now() };
      } catch {
        reject("Outcome unknown. Check the runner using approval " + a.id + " before any further release.");
      }
    } finally {
      fs.rmSync(stage, { recursive: true, force: true });
    }
  }
  return {
    build,
    validate,
    plan,
    accepted,
    execute,
    checkedVersion,
    entry,
    prepareApproval,
    interruptedBeforeLaunch,
  };
}
module.exports = releases;
