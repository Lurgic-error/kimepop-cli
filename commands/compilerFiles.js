const fs = require("node:fs");
const path = require("node:path");
const { UserError } = require("../utils/project");
const { read } = require("./declarationFile");

function inputs(root, args) {
  try {
    return args.map((file) => {
      if (path.isAbsolute(file)) throw Error();
      return Buffer.from(read(root, path.resolve(root, file))).toString("base64");
    });
  } catch {
    throw new UserError("Choose a project-relative UTF-8 file up to 1 MiB. Links are unavailable.");
  }
}

function publish(root, name, data) {
  // Publish the verified bytes only after writing the full output. linkSync
  // fails on an existing destination, even if it appeared during compilation.
  const temp = fs.mkdtempSync(path.join(root, ".kp-output-"));
  try {
    const file = path.join(temp, "result");
    fs.writeFileSync(file, data, { flag: "wx", mode: 0o600 });
    fs.linkSync(file, path.join(root, name));
  } catch {
    throw new UserError("Cannot save the file. Choose an unused filename in a writable service root.");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

module.exports = { inputs, publish };
