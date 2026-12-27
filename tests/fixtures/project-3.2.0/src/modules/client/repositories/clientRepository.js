const { buildMakeRepository } = require("../../../core");

/** §8 — persistence only. No permissions, no events, no audit. */
module.exports = function makeClientRepository({
  model,
  handleRepositoryError,
}) {
  return buildMakeRepository({
    model,
    idField: "clientId",
    handleRepositoryError,

    // §8.6 — keep list payloads small. Extend as reporting needs grow.
    listProjection: null,
  });
};
