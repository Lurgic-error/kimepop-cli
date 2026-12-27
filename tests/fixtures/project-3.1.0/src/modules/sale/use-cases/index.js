const {
  eventsHandler,
  makeEvent,
  enforcePolicy,
  handleServiceError,
} = require("../../../core");
const { saleRepository } = require("../repositories");
const { makeSale } = require("../entities");
const { SaleEvents } = require("../events");
const { assertCanAccessSale } = require("../policies");

/**
 * Use-case composition (§9). Dependencies are injected here so each use case
 * stays a pure function of what it is given and can be tested in isolation.
 */
const baseDeps = {
  saleRepository,
  makeSale,
  eventsHandler,
  SaleEvents,
  makeEvent,
  assertCanAccessSale,
  enforcePolicy,
  handleServiceError,
};

const findSale = require("./findSale")({ saleRepository, assertCanAccessSale, enforcePolicy, handleServiceError });
const listSales = require("./listSales")({ saleRepository, assertCanAccessSale, enforcePolicy, handleServiceError });
const createSale = require("./createSale")(baseDeps);
const createSales = require("./createSales")(baseDeps);
const updateSale = require("./updateSale")(baseDeps);
const updateSales = require("./updateSales")({ updateSale, handleServiceError });
const archiveSale = require("./archiveSale")(baseDeps);
const archiveSales = require("./archiveSales")({ archiveSale, handleServiceError });
const restoreSale = require("./restoreSale")(baseDeps);
const restoreSales = require("./restoreSales")({ restoreSale, handleServiceError });
const deleteSale = require("./deleteSale")(baseDeps);
const deleteSales = require("./deleteSales")({ deleteSale, handleServiceError });

const saleServices = Object.freeze({
  findSale,
  listSales,
  createSale,
  createSales,
  updateSale,
  updateSales,
  archiveSale,
  archiveSales,
  restoreSale,
  restoreSales,
  deleteSale,
  deleteSales,
});

module.exports = { saleServices };
