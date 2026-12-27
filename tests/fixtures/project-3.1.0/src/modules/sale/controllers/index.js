const { handleControllerError } = require("../../../core");
const { saleServices } = require("../use-cases");
const validators = require("../validators");

/**
 * Controller composition (§10). Each controller gets one use case and one
 * validator — nothing else, so a controller cannot reach past its layer.
 */
const saleControllers = Object.freeze({
  findSale: require("./findSale")({
    saleServices,
    validate: validators.validateFindSale,
    handleControllerError,
  }),
  listSales: require("./listSales")({
    saleServices,
    validate: validators.validateListSales,
    handleControllerError,
  }),
  createSale: require("./createSale")({
    saleServices,
    validate: validators.validateCreateSale,
    handleControllerError,
  }),
  createSales: require("./createSales")({
    saleServices,
    validate: validators.validateCreateSales,
    handleControllerError,
  }),
  updateSale: require("./updateSale")({
    saleServices,
    validate: validators.validateUpdateSale,
    handleControllerError,
  }),
  updateSales: require("./updateSales")({
    saleServices,
    validate: validators.validateUpdateSales,
    handleControllerError,
  }),
  archiveSale: require("./archiveSale")({
    saleServices,
    validate: validators.validateArchiveSale,
    handleControllerError,
  }),
  archiveSales: require("./archiveSales")({
    saleServices,
    validate: validators.validateArchiveSales,
    handleControllerError,
  }),
  restoreSale: require("./restoreSale")({
    saleServices,
    validate: validators.validateRestoreSale,
    handleControllerError,
  }),
  restoreSales: require("./restoreSales")({
    saleServices,
    validate: validators.validateRestoreSales,
    handleControllerError,
  }),
  deleteSale: require("./deleteSale")({
    saleServices,
    validate: validators.validateDeleteSale,
    handleControllerError,
  }),
  deleteSales: require("./deleteSales")({
    saleServices,
    validate: validators.validateDeleteSales,
    handleControllerError,
  }),
});

module.exports = { saleControllers };
