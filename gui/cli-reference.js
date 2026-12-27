const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { UserError } = require("../utils/project");
const fieldTypes = require("../commands/fieldTypes");
const execute = promisify(execFile);
const unavailable = "Install a compatible kimepop-go on the local computer.";

// Metadata is read outside the open project. Neither a command name nor a
// project path can come from a request. The host never runs a completion.
async function goReference() {
  const binary = process.env.KIMEPOP_GO || "kimepop-go";
  const run = async (...args) =>
    (
      await execute(binary, args, {
        cwd: __dirname,
        timeout: 5000,
        maxBuffer: 256 << 10,
        env: { PATH: process.env.PATH, LANG: "C" },
      })
    ).stdout;
  try {
    const { version } = JSON.parse(await run("version"));
    const fields = await run("field-types");
    const schema = await run("spec-schema");
    if (
      !/^[\w.+-]{1,100}$/.test(version) ||
      typeof version !== "string" ||
      !/^\d+ field types\n/.test(fields) ||
      !JSON.parse(schema).$defs
    )
      throw Error();
    const result = { runtime: "go", version, fields, schema };
    for (const shell of ["bash", "zsh", "fish"]) {
      const source = await run("completion", shell);
      if (!source.includes("kimepop-go") || !source.includes("add-module")) throw Error();
      result[shell] = source;
    }
    return result;
  } catch {
    throw new UserError(unavailable);
  }
}

module.exports = function cliReference() {
  let pending;
  return async (req, res, fail) => {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      if ((size += chunk.length) > 64) return fail(413, "Request too large.");
      chunks.push(chunk);
    }
    const runtime = Buffer.concat(chunks).toString("utf8").trim();
    if (runtime !== '"node"' && runtime !== '"go"') return fail(400, "Choose Go or Node.js.");
    const bundle =
      runtime === '"node"'
        ? { runtime: "node", version: require("../package.json").version, fields: fieldTypes() }
        : await (pending ??= goReference().finally(() => {
            pending = undefined;
          }));
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(bundle));
  };
};
