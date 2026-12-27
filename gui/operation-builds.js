// Unsigned development artifacts live outside both the source and the signed
// release store. The browser can address one approved ID, never a host path.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { UserError } = require("../utils/project");
const { tool, toolEnvironment } = require("./operation-runtime");
const { put } = require("./source-files");

const maxBytes = 96 << 20;
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
function fail(message = "Review this build in the original saved Go project.") {
  throw new UserError(message);
}
function privateEntry(stat) {
  if (!stat || (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))) fail();
}
function bytes(file, saved) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.nlink !== 1 || stat.size < 1 || stat.size > maxBytes)
    fail("Check the build file and its 96 MiB limit.");
  if (saved) privateEntry(stat);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const real = fs.fstatSync(fd);
    if (
      !real.isFile() ||
      real.dev !== stat.dev ||
      real.ino !== stat.ino ||
      real.size !== stat.size ||
      real.nlink !== 1
    )
      fail();
    const content = Buffer.alloc(real.size);
    let start = 0;
    while (start < real.size) {
      const n = fs.readSync(fd, content, start, real.size - start, start);
      if (!n) fail();
      start += n;
    }
    if (saved && (digest(content) !== saved.sha256 || real.size !== saved.size))
      fail("The stored build no longer matches its checksum. No file was downloaded.");
    return content;
  } finally {
    fs.closeSync(fd);
  }
}
module.exports = function developerBuilds(ctx, go, data, folder) {
  const directory = path.join(ctx.stateDir, "developer-builds");
  function storage(create = false) {
    let stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!stat && !create) return false;
    if (!stat) {
      fs.mkdirSync(directory, { mode: 0o700 });
      stat = fs.lstatSync(directory);
    }
    if (!stat.isDirectory()) fail();
    privateEntry(stat);
    return true;
  }
  function source(d, design) {
    if (!go || ctx.deployment || design.runtime !== "go" || !/^[A-Za-z][A-Za-z0-9-]*$/.test(design.name))
      fail();
    const fields = ["action", "revision"];
    if (d.action !== "downloadBuild") {
      if (d.confirmed !== true || d.prepared !== true) fail();
      fields.push("confirmed", "prepared", "id", "version");
    }
    if (d.action === "buildExport") fields.push("format");
    else fields.push("build", "sha256");
    if (Object.keys(d).some((key) => !fields.includes(key))) fail();
  }
  function quota(format) {
    if (data.builds.some((b) => b.format === format))
      fail("Remove the previous output of this kind before building again.");
    if (data.builds.length >= 2 || (storage() && fs.readdirSync(directory).length >= 2))
      fail("The two private build slots are full. Remove a saved build or check private storage.");
  }
  function selection(d) {
    const b = data.builds.find((item) => item.id === d.build);
    if (
      !b ||
      b.folder !== folder() ||
      b.sha256 !== d.sha256 ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(b.id) ||
      !storage()
    )
      fail();
    return b;
  }
  function check(d, design) {
    source(d, design);
    if (d.action === "buildExport") {
      if (!["binary", "package"].includes(d.format)) fail();
      quota(d.format);
    } else {
      const b = selection(d);
      bytes(path.join(directory, b.id), b);
    }
  }
  function download(d) {
    const { design, revision } = ctx.read();
    source(d, design);
    const b = selection(d);
    if (d.revision !== revision || b.revision !== revision)
      fail("The source changed. Remove this build and create another from the current revision.");
    return bytes(path.join(directory, b.id), b);
  }
  function list() {
    if (!go || ctx.deployment || !data.builds.length) return [];
    const active = folder();
    return data.builds.filter((b) => b.folder === active).map(({ folder: ignored, ...b }) => b);
  }
  async function build(d, design, run, signal) {
    const original = folder();
    const { files } = require("./project").checkedSnapshot(ctx.root, d.revision);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kp-dev-build-"));
    try {
      const name =
        design.name + (d.format === "package" ? ".zip" : process.platform === "win32" ? ".exe" : "");
      const work = path.join(tmp, design.name);
      fs.mkdirSync(work, { mode: 0o700 });
      for (const [rel, entry] of files) put(work, rel, entry);
      const env = {
        ...toolEnvironment(ctx.env()),
        GOTOOLCHAIN: "local",
        GOPROXY: "off",
        GONOPROXY: "none",
        GOENV: "off",
        GOVCS: "*:off",
        GOFLAGS: "-mod=readonly -p=1",
      };
      const command = d.format === "binary" ? "build" : "package";
      const { output } = await tool(ctx.cli[0], [...ctx.cli.slice(1), command], {
        cwd: work,
        env,
        collect: true,
        signal,
      });
      const dest = path.join("bin", name);
      const content = bytes(path.join(work, dest));
      const sha256 = digest(content);
      if (output.trim() !== sha256 + "  " + dest) fail("The CLI checksum did not match the generated file.");
      signal.throwIfAborted();
      if (original !== folder() || ctx.read().revision !== d.revision)
        fail("Source changed during the build. Reopen the project and review the new revision.");
      quota(d.format);
      storage(true);
      const file = path.join(directory, run.id);
      const fd = fs.openSync(file, "wx", 0o600);
      try {
        fs.writeFileSync(fd, content);
        fs.fsyncSync(fd);
      } catch (error) {
        fs.unlinkSync(file);
        throw error;
      } finally {
        fs.closeSync(fd);
      }
      data.builds.unshift({
        id: run.id,
        name,
        format: d.format,
        sha256,
        size: content.length,
        created: Date.now(),
        revision: d.revision,
        folder: original,
      });
      run.message = "Saved " + name + " for development only.";
    } catch (error) {
      if (error instanceof UserError || signal.aborted) throw error;
      fail("Build failed. Check the local Go toolchain, cached dependencies and private storage.");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  return {
    list,
    check,
    download,
    build,
    remove(d) {
      data.builds.splice(data.builds.indexOf(selection(d)), 1);
    },
    discard(id) {
      if (!storage()) fail();
      fs.unlinkSync(path.join(directory, id));
    },
  };
};
