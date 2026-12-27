// Generated Node services are plain CommonJS. Build in a separate process
// without invoking npm scripts, connecting a database or executing user code.
const fs = require("node:fs");
const path = require("node:path");
const { compileFunction } = require("node:vm");

let files = 0;
function compile(dir) {
  if (!fs.lstatSync(dir).isDirectory()) throw Error("Expected a source directory.");
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.lstatSync(full);
    if (stat.isDirectory()) compile(full);
    else if (!stat.isFile()) throw Error("Expected a regular file.");
    else if (/\.(?:js|cjs)$/.test(name)) {
      if (stat.size > 16 << 20) throw Error("Oversized JavaScript file.");
      compileFunction(fs.readFileSync(full, "utf8"), [
        "exports",
        "require",
        "module",
        "__filename",
        "__dirname",
      ]);
      files++;
    }
  }
}

compile("src");
if (!files || !fs.lstatSync("src/app.js").isFile()) throw Error("Missing application entry point.");
