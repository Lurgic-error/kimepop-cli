// Source checkout launcher. Prefer this revision of both generators without
// updating either global install. Node-only development still works without Go.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

if (!process.env.KIMEPOP_GO && fs.existsSync(path.join(__dirname, "../cmd/kimepop-go/main.go"))) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kimepop-gui-"));
  const binary = path.join(dir, process.platform === "win32" ? "kimepop-go.exe" : "kimepop-go");
  process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
  const build = spawnSync("go", ["build", "-o", binary, "./cmd/kimepop-go"], {
    cwd: path.join(__dirname, ".."), stdio: "inherit",
  });
  if (build.status === 0) process.env.KIMEPOP_GO = binary;
  else console.warn("Could not build this checkout's Go CLI. Go generation will use kimepop-go on PATH.");
}
process.argv.splice(2, 0, "gui");
require("../bin/cli");
