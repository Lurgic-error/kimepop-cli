const fs = require("node:fs");
const path = require("node:path");
const { baselineBytes, parseBaseline } = require("../gui/web/spec-diff.mjs");

// Read one project-local declaration. Ancestors must be real directories,
// and both ends of the bounded read must identify the same regular file.
function read(root, file) {
  const rel = path.relative(root, file);
  if (!rel || path.isAbsolute(rel) || rel.split(path.sep).includes("..")) throw Error();
  let dir = root;
  for (const part of rel.split(path.sep).slice(0, -1)) {
    dir = path.join(dir, part);
    if (!fs.lstatSync(dir).isDirectory()) throw Error();
  }
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.nlink !== 1 || before.size > baselineBytes || fs.realpathSync(file) !== file)
    throw Error();
  const check = (stat) => {
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.ino !== before.ino ||
      stat.dev !== before.dev ||
      stat.size !== before.size ||
      stat.ctimeMs !== before.ctimeMs
    )
      throw Error();
  };
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0),
  );
  try {
    check(fs.fstatSync(fd));
    const bytes = Buffer.alloc(before.size);
    for (let offset = 0; offset < bytes.length; ) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!count) throw Error();
      offset += count;
    }
    check(fs.fstatSync(fd));
    check(fs.lstatSync(file));
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } finally {
    fs.closeSync(fd);
  }
}

// normalizeSpec prepares generated sample text using minLength. Charge an
// expansion budget before the normalizer ever sees the declared lengths.
function parse(text, budget = { remaining: baselineBytes }) {
  const spec = parseBaseline(text);
  let cost = 0;
  function charge(fields) {
    for (const value of Object.values(fields)) {
      if (typeof value === "string") continue;
      const min = value.minLength ?? 0;
      if (!Number.isSafeInteger(min) || min < 0) throw Error();
      cost += min;
      if (cost > baselineBytes) throw Error();
      if (value.properties) charge(value.properties);
    }
  }
  charge(spec.fields);
  budget.remaining -= cost;
  if (budget.remaining < 0) throw Error();
  return spec;
}
module.exports = { read, parse };
