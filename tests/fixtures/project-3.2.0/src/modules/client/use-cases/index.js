const {
  eventsHandler,
  makeEvent,
  enforcePolicy,
  handleServiceError,
} = require("../../../core");
const { clientRepository } = require("../repositories");
const { makeClient } = require("../entities");
const { ClientEvents } = require("../events");
const { assertCanAccessClient } = require("../policies");

/**
 * Use-case composition (§9). Dependencies are injected here so each use case
 * stays a pure function of what it is given and can be tested in isolation.
 */
const baseDeps = {
  clientRepository,
  makeClient,
  eventsHandler,
  ClientEvents,
  makeEvent,
  assertCanAccessClient,
  enforcePolicy,
  handleServiceError,
};

const findClient = require("./findClient")({ clientRepository, assertCanAccessClient, enforcePolicy, handleServiceError });
const listClients = require("./listClients")({ clientRepository, assertCanAccessClient, enforcePolicy, handleServiceError });
const createClient = require("./createClient")(baseDeps);
const createClients = require("./createClients")(baseDeps);
const updateClient = require("./updateClient")(baseDeps);
const updateClients = require("./updateClients")({ updateClient, handleServiceError });
const archiveClient = require("./archiveClient")(baseDeps);
const archiveClients = require("./archiveClients")({ archiveClient, handleServiceError });
const restoreClient = require("./restoreClient")(baseDeps);
const restoreClients = require("./restoreClients")({ restoreClient, handleServiceError });
const deleteClient = require("./deleteClient")(baseDeps);
const deleteClients = require("./deleteClients")({ deleteClient, handleServiceError });
const changeClientStatus = require("./changeClientStatus")(baseDeps);

const clientServices = Object.freeze({
  findClient,
  listClients,
  createClient,
  createClients,
  updateClient,
  updateClients,
  archiveClient,
  archiveClients,
  restoreClient,
  restoreClients,
  deleteClient,
  deleteClients,
  changeClientStatus,
});

module.exports = { clientServices };
