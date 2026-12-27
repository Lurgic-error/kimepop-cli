const { buildMakeRepository } = require("../../../core");

/** §8 — persistence only. No permissions, no events, no audit. */
module.exports = function makeInvoiceRepository({
  model,
  handleRepositoryError,
}) {
  return buildMakeRepository({
    model,
    idField: "invoiceId",
    handleRepositoryError,

    // §8.6 — keep list payloads small. Extend as reporting needs grow.
    listProjection: null,
  });
};
