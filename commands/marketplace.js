// The publisher owns a static catalogue. A consumer trusts only its own
// configured publishers, the installed runtime verifier and the reviewed pin.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createHash, randomUUID } = require("node:crypto");
const { UserError } = require("../utils/project");
const size = 16 * 1024 * 1024;
const check = (condition, message = "Invalid extension catalogue.") => {
  if (!condition) throw new UserError(message);
};
function read(file, max) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    check(stat.isFile() && stat.size > 0 && stat.size <= max);
    return fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}
function inspect(runtime, catalogue) {
  check(["go", "node"].includes(runtime) && catalogue?.runtime === runtime && catalogue.format === 1);
  check(Object.keys(catalogue).length === 3);
  const bundles = catalogue.bundles;
  check(Array.isArray(bundles) && bundles.length > 0 && bundles.length <= 256);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-bundles-"));
  try {
    const contents = new Map();
    for (const [i, encoded] of bundles.entries()) {
      check(typeof encoded === "string");
      const bytes = Buffer.from(encoded, "base64");
      check(bytes.length <= 512 * 1024 && bytes.toString("base64") === encoded);
      const file = i + ".json";
      contents.set(file, bytes);
      fs.writeFileSync(path.join(dir, file), bytes, { flag: "wx", mode: 0o600 });
    }
    const list =
      runtime === "node"
        ? require("../gui/operation-node-extensions").search(dir)
        : JSON.parse(
            execFileSync(process.env.KIMEPOP_GO || "kimepop-go", ["extension", "search", dir], {
              cwd: dir,
              stdio: "pipe",
              timeout: 15000,
              encoding: "utf8",
              env: { PATH: process.env.PATH, KIMEPOP_EXTENSION_KEYS: process.env.KIMEPOP_EXTENSION_KEYS },
            }),
          );
    check(list.length === bundles.length);
    return list.map(({ file, ...info }) => {
      const bytes = contents.get(file);
      check(bytes && /^[a-zA-Z][a-zA-Z0-9-]{0,63}$/.test(info.publisher));
      return { bytes, info: { ...info, runtime, sha256: createHash("sha256").update(bytes).digest("hex") } };
    });
  } catch {
    throw new UserError("Check the target CLI, package versions, compatibility and trusted publisher keys.");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
function publish(runtime, file, folder) {
  check(["go", "node"].includes(runtime));
  const bundle = read(file, 512 * 1024);
  fs.mkdirSync(folder, { recursive: true, mode: 0o750 });
  check(fs.lstatSync(folder).isDirectory());
  const final = path.join(folder, runtime + ".json"),
    guard = final + ".lock";
  const tmp = path.join(folder, ".pending-" + randomUUID());
  const lock = fs.openSync(guard, "wx", 0o600);
  try {
    const catalogue = fs.existsSync(final)
      ? JSON.parse(read(final, size))
      : { format: 1, runtime, bundles: [] };
    catalogue.bundles.push(bundle.toString("base64"));
    const raw = JSON.stringify(catalogue) + "\n";
    check(Buffer.byteLength(raw) <= size);
    const found = inspect(runtime, catalogue).find((item) => item.bytes.equals(bundle));
    check(found);
    fs.writeFileSync(tmp, raw, { flag: "wx", mode: 0o640, flush: true });
    fs.renameSync(tmp, final);
    return found.info;
  } finally {
    fs.rmSync(tmp, { force: true });
    fs.closeSync(lock);
    fs.unlinkSync(guard);
  }
}
async function catalog(runtime, address) {
  const url = new URL(address);
  check(
    !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1")),
    "Use a trusted HTTPS catalogue or a loopback fixture.",
  );
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(15000) });
  check(response.status === 200 && response.body);
  let total = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    total += chunk.length;
    check(total <= size);
    chunks.push(chunk);
  }
  return inspect(runtime, JSON.parse(Buffer.concat(chunks).toString("utf8")));
}
async function search(runtime, address, term = "") {
  check(term.length <= 256);
  return (await catalog(runtime, address))
    .map((row) => row.info)
    .filter((info) =>
      [info.name, info.version, info.publisher, info.description].some((v) =>
        v.toLowerCase().includes(term.trim().toLowerCase()),
      ),
    );
}
async function download(runtime, address, pin, sha256, output) {
  const result = (await catalog(runtime, address)).find(
    ({ info }) => info.name + "@" + info.version === pin && info.sha256 === sha256,
  );
  check(result, "Review the package version and digest again.");
  const scratch = fs.mkdtempSync(path.join(path.dirname(output), ".kp-fetch-"));
  try {
    const file = path.join(scratch, "bundle.json");
    fs.writeFileSync(file, result.bytes, { flag: "wx", mode: 0o600, flush: true });
    fs.linkSync(file, output);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  return result.info;
}
module.exports = function register(program, run) {
  const command = program
    .command("marketplace")
    .description("Publish and retrieve signed Go or Node.js extension packages");
  for (const [usage, action, description] of [
    [
      "publish <runtime> <bundle> <folder>",
      publish,
      "Verify a signed bundle and publish a static catalogue locally",
    ],
    [
      "search <runtime> <url> [term]",
      search,
      "Verify a hosted catalogue with the selected runtime before filtering",
    ],
    [
      "fetch <runtime> <url> <name-version> <sha256> <output>",
      download,
      "Verify and save an exact name@version and digest to a new file",
    ],
  ]) {
    command
      .command(usage)
      .description(description)
      .allowExcessArguments(false)
      .action(
        run(async (...args) => {
          try {
            console.log(JSON.stringify(await action(...args.slice(0, -2)), null, 2));
          } catch (error) {
            if (error instanceof UserError) throw error;
            throw new UserError(
              "Marketplace operation failed. Check the catalogue, publication lock and destination.",
            );
          }
        }),
      );
  }
};
