const path = require("node:path");
const { UserError } = require("../utils/project");

// The approval belongs only to this live review. A previously printed ID,
// an argv flag or a closed pipe cannot approve a new maintenance operation.
async function confirm(id) {
  process.stderr.write(
    "Check the scope and counts. Type the displayed ID to apply, or press Enter to cancel.\n",
  );
  const input = process.stdin;
  const deadline = setTimeout(() => input.destroy(), 5 * 60 * 1000);
  let line = "";
  try {
    for await (const chunk of input) {
      if (chunk.length > 38) return false;
      line += chunk.toString("utf8");
      if (line.includes("\n")) return line === id + "\n" || line === id + "\r\n";
      if (line.length > 37) return false;
    }
  } finally {
    clearTimeout(deadline);
    input.pause();
  }
  return false;
}

module.exports = async function tenantOperation(operation, id) {
  const print = (value) => console.log(JSON.stringify(value));
  try {
    const root = process.cwd();
    const cli = [process.env.KIMEPOP_GO || "kimepop-go"];
    const project = require("../gui/project")(root, cli);
    const stateDir = project.console.directory();
    // Opening this CLI must never start a scheduler. Check the GUI's writer
    // lease separately from the migration journal owned by this attempt.
    const worker = require("../gui/operation-worker");
    const ctx = {
      root,
      cli,
      read: project.read,
      stateDir,
      busy: project.console.sourceBusy,
      serviceBusy: () => worker.alive(worker.ownerOf(path.join(stateDir, "operations.lock"))),
    };
    const handle = require("../gui/enterprise-transfer")({
      ...ctx,
      settings: require("../gui/settings")(ctx),
    });
    const call = (operation, data) => handle({ action: "tenant-operations", operation, ...data });
    if (operation === "status") return print(await call("status", { id }));
    const current = await call("read");
    if (current.state !== "available") throw new UserError("Set the private tenant operation profile first.");
    const plan = await call("review", { revision: current.revision });
    print(plan);
    if (operation === "review") return;
    if (operation !== "apply" || !(await confirm(plan.id))) {
      print(await call("cancel", { id: plan.id }));
      process.exitCode = 1;
      return;
    }
    const receipt = await call("commit", { id: plan.id, confirmed: true });
    print(receipt);
    if (receipt.status !== "complete") process.exitCode = 1;
  } catch {
    throw new UserError(
      "Check the Go enterprise service or isolated Node.js tenant, operator profile and last receipt. Use tenant-operation status ID before retrying an interrupted operation.",
    );
  }
};
