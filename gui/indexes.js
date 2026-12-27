const { randomUUID } = require("node:crypto");

const { UserError } = require("../utils/project");

// Keep the approval digest on the trusted host. A transport retry cannot
// submit the same review twice, even if the first response was lost.
module.exports = function indexes(root, read, local) {
  let pending;
  const fail = (message) => {
    throw new UserError(message);
  };
  return async function handle({ action, target, revision, id, confirmed, deploymentId, kind = "indexes" }) {
    if (!["indexes", "references"].includes(kind)) fail("Choose a supported database review.");
    const references = kind === "references";
    const { execute } = references ? require("../commands/references") : require("../commands/indexes");
    const current = read();
    const { deployment } = current;
    // The session chooses the private directory and credentials. A submitted
    // ID is only a guard against a stale tab or a mismatched review.
    if (deploymentId !== deployment?.id) fail("Open this deployment before inspecting its indexes.");
    if (references && deployment) fail("Use a dedicated service to review foreign keys.");
    const scoped = (result) => deployment ? { ...result, deploymentId } : references ? {...result,kind} : result;
    if (typeof target !== "string" || !target || typeof revision !== "string")
      fail("Choose a project revision and module.");
    if (action === "status") {
      const receipt = local.migrationHistory().lookup(id);
      if (receipt.kind !== kind || receipt.target !== target || receipt.revision !== revision)
        fail("This receipt belongs to another index review.");
      return scoped(receipt);
    }
    if (current.revision !== revision || !current.design.modules.some((m) => m.name === target))
      fail("Project changed. Reopen the module before reviewing indexes.");
    const settings = local.migrationScope();
    if (!settings) fail("Stop the managed service and jobs before reviewing database indexes.");
    const env = local.env();
    if (
      deployment &&
      (env.KIMEPOP_TENANT_MODE !== "isolated" ||
        env.TENANT_ID !== deployment.tenant ||
        env.SERVICE_PURPOSE !== deployment.purpose ||
        !env.DATABASE_URL)
    )
      fail("Restore this deployment’s private database settings.");
    if (action === "plan") {
      pending = null;
      const { approval, ...result } = await execute(root, env, "plan", target);
      if (settings !== local.migrationScope() || revision !== read().revision)
        fail("The project or database profile changed. Inspect the database again.");
      if (approval) {
        result.id = randomUUID();
        pending = {
          id: result.id,
          kind,
          target,
          deploymentId,
          revision,
          settings,
          approval,
          plan: { count: result.records },
          applied: result.create.length + result.drop.length,
        };
      }
      return scoped(result);
    }
    if (
      action !== "apply" ||
      confirmed !== true ||
      !pending ||
      pending.kind !== kind ||
      pending.id !== id ||
      pending.deploymentId !== deploymentId ||
      pending.target !== target ||
      pending.revision !== revision ||
      pending.settings !== settings
    )
      fail(references ? "Review the current foreign keys and confirm the listed changes first." : "Review the current indexes and confirm the listed changes first.");
    const review = pending;
    pending = null;
    const journal = local.migrationHistory();
    journal.begin(review);
    let status = "unconfirmed";
    try {
      const result = await execute(
        root,
        { ...env, KIMEPOP_MIGRATION_ACTOR: "local-console" },
        "apply",
        target,
        review.approval,
      );
      status = "complete";
      return scoped(result);
    } catch (error) {
      // Only a failed preflight proves that no database write began.
      if (error instanceof UserError && /^The (index|foreign key) plan changed since review/.test(error.message))
        status = "rejected";
      throw error;
    } finally {
      journal.finish({
        id,
        status,
        managed: true,
        applied: status === "complete" ? review.applied : undefined,
      });
    }
  };
};
