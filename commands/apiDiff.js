const fs = require("node:fs");
const { UserError } = require("../utils/project");
const { apiDiffLimit, compareOpenAPI, validateOpenAPI } = require("../gui/web/api-diff.mjs");

function readBaseline(file) {
  let fd;
  try {
    const expected = fs.lstatSync(file);
    if (!expected.isFile() || expected.nlink !== 1 || expected.size > apiDiffLimit) throw Error();
    const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0);
    fd = fs.openSync(file, flags);
    const same = (current) =>
      current.isFile() &&
      current.dev === expected.dev &&
      current.ino === expected.ino &&
      current.size === expected.size &&
      current.ctimeMs === expected.ctimeMs;
    if (!same(fs.fstatSync(fd))) throw Error();
    // A replacement or a concurrent append cannot expand this read.
    const bytes = Buffer.alloc(expected.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!n) break;
      offset += n;
    }
    if (offset !== expected.size || !same(fs.fstatSync(fd))) throw Error();
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, offset));
  } catch {
    throw new UserError("Choose a regular local UTF-8 JSON baseline up to 8 MiB, without file links.");
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

module.exports = function apiDiff(file) {
  const before = readBaseline(file);
  // Invalid baselines must fail before running even the trusted local parser.
  try {
    validateOpenAPI(before);
  } catch (error) {
    throw new UserError(error.message);
  }
  const after = require("./docs").currentOpenAPI();
  let rows;
  try {
    rows = compareOpenAPI(before, after);
  } catch (error) {
    throw new UserError(error.message);
  }
  const marks = { removed: "-", changed: "~", added: "+" };
  console.log(["# API changes", ...rows.map(({ key, change }) => marks[change] + " " + key)].join("\n"));
  if (rows.some(({ change }) => change !== "added"))
    throw new UserError("Removed or changed contract requires compatibility review.");
};
