const { buildMakeRepository } = require("../../../../core");

/** §8 — persistence only. No permissions, no events, no audit. */
module.exports = function makeMilestoneRepository({
  model,
  handleRepositoryError,
}) {
  return buildMakeRepository({
    model,
    idField: "milestoneId",
    handleRepositoryError,

    // §8.6 — keep list payloads small. Extend as reporting needs grow.
    listProjection: null,
  });
};
