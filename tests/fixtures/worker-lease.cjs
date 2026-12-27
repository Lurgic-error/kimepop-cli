// The parent owns the disposable database and terminates this process once
// progress is committed. Keep the connection details off the command line.
const sql = require("../../templates/core/db/sql");
const { workers } = require("../../templates/core/jobs/workers");
process.once("message", async ({ driver, uri, clock }) => {
  try {
    await sql.connect({ driver, uri });
    const worker = workers({
      tenant: "crash",
      now: () => clock,
      handlers: {
        report: async ({ progress, due }) => {
          await progress(25);
          process.send(due);
          await new Promise(() => {});
        },
      },
    });
    await worker.runOnce();
    process.exit(2);
  } catch {
    process.exit(1);
  }
});
