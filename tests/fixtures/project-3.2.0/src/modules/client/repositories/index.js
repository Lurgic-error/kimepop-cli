const { handleRepositoryError } = require("../../../core");
const { clientModel } = require("../models/clientModel");
const makeClientRepository = require("./clientRepository");

const clientRepository = makeClientRepository({
  model: clientModel,
  handleRepositoryError,
});

module.exports = { clientRepository, makeClientRepository };
