const path = require("path");

const { loadProjectConfig } = require("../utils/projectConfig");
const { writeGenerated, generatedBanner } = require("../utils/fs");
const {
  generateActorSnapshotData,
  generateActorSwagger,
} = require("../generators/actorSnapshot");
const { generateKimepopReference } = require("../generators/kimepopReference");

/** Source label for the spec reference's banner — it is derived from kimepop itself. */
const REFERENCE_SOURCE_LABEL = "kimepop";

/**
 * Applies project-level declarations — the actor snapshot — and writes the
 * project's spec reference (docs/_generated/KIMEPOP.md).
 *
 * Runs before any module is generated, because every model's createdBy
 * field depends on the shape this produces.
 */
async function applyProjectConfig({
  root,
  dryRun = false,
  manifest = { written: [], skipped: [], overwritten: [] },
}) {
  const { actor } = loadProjectConfig(root);
  const banner = generatedBanner("js", "kimepop.config.js");

  await writeGenerated(
    path.join(root, "src", "core", "_generated", "actorSnapshot.js"),
    generateActorSnapshotData(actor),
    { dryRun, root, manifest }
  );

  await writeGenerated(
    path.join(root, "src", "docs", "_generated", "actor.swagger.js"),
    banner + generateActorSwagger(actor),
    { dryRun, root, manifest }
  );

  // The spec reference agents and developers read before editing a spec.
  // Derived from kimepop's own spec vocabulary, so it is rewritten here — the
  // one step every spec-writing command runs — and always matches the
  // kimepop version that last touched the project.
  await writeGenerated(
    path.join(root, "docs", "_generated", "KIMEPOP.md"),
    generatedBanner("md", REFERENCE_SOURCE_LABEL) + generateKimepopReference(),
    { dryRun, root, manifest }
  );

  return manifest;
}

module.exports = { applyProjectConfig };
