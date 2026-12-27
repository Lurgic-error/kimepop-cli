const { handleControllerError } = require("../../../core");
const { clientServices } = require("../use-cases");
const validators = require("../validators");

/**
 * Controller composition (§10). Each controller gets one use case and one
 * validator — nothing else, so a controller cannot reach past its layer.
 */
const clientControllers = Object.freeze({
  findClient: require("./findClient")({
    clientServices,
    validate: validators.validateFindClient,
    handleControllerError,
  }),
  listClients: require("./listClients")({
    clientServices,
    validate: validators.validateListClients,
    handleControllerError,
  }),
  createClient: require("./createClient")({
    clientServices,
    validate: validators.validateCreateClient,
    handleControllerError,
  }),
  createClients: require("./createClients")({
    clientServices,
    validate: validators.validateCreateClients,
    handleControllerError,
  }),
  updateClient: require("./updateClient")({
    clientServices,
    validate: validators.validateUpdateClient,
    handleControllerError,
  }),
  updateClients: require("./updateClients")({
    clientServices,
    validate: validators.validateUpdateClients,
    handleControllerError,
  }),
  archiveClient: require("./archiveClient")({
    clientServices,
    validate: validators.validateArchiveClient,
    handleControllerError,
  }),
  archiveClients: require("./archiveClients")({
    clientServices,
    validate: validators.validateArchiveClients,
    handleControllerError,
  }),
  restoreClient: require("./restoreClient")({
    clientServices,
    validate: validators.validateRestoreClient,
    handleControllerError,
  }),
  restoreClients: require("./restoreClients")({
    clientServices,
    validate: validators.validateRestoreClients,
    handleControllerError,
  }),
  deleteClient: require("./deleteClient")({
    clientServices,
    validate: validators.validateDeleteClient,
    handleControllerError,
  }),
  deleteClients: require("./deleteClients")({
    clientServices,
    validate: validators.validateDeleteClients,
    handleControllerError,
  }),
  changeClientStatus: require("./changeClientStatus")({
    clientServices,
    validate: validators.validateChangeClientStatus,
    handleControllerError,
  }),
});

module.exports = { clientControllers };
