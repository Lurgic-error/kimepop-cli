const { handleControllerError } = require("../../../core");
const { invoiceServices } = require("../use-cases");
const validators = require("../validators");

/**
 * Controller composition (§10). Each controller gets one use case and one
 * validator — nothing else, so a controller cannot reach past its layer.
 */
const invoiceControllers = Object.freeze({
  findInvoice: require("./findInvoice")({
    invoiceServices,
    validate: validators.validateFindInvoice,
    handleControllerError,
  }),
  listInvoices: require("./listInvoices")({
    invoiceServices,
    validate: validators.validateListInvoices,
    handleControllerError,
  }),
  createInvoice: require("./createInvoice")({
    invoiceServices,
    validate: validators.validateCreateInvoice,
    handleControllerError,
  }),
  createInvoices: require("./createInvoices")({
    invoiceServices,
    validate: validators.validateCreateInvoices,
    handleControllerError,
  }),
  updateInvoice: require("./updateInvoice")({
    invoiceServices,
    validate: validators.validateUpdateInvoice,
    handleControllerError,
  }),
  updateInvoices: require("./updateInvoices")({
    invoiceServices,
    validate: validators.validateUpdateInvoices,
    handleControllerError,
  }),
  archiveInvoice: require("./archiveInvoice")({
    invoiceServices,
    validate: validators.validateArchiveInvoice,
    handleControllerError,
  }),
  archiveInvoices: require("./archiveInvoices")({
    invoiceServices,
    validate: validators.validateArchiveInvoices,
    handleControllerError,
  }),
  restoreInvoice: require("./restoreInvoice")({
    invoiceServices,
    validate: validators.validateRestoreInvoice,
    handleControllerError,
  }),
  restoreInvoices: require("./restoreInvoices")({
    invoiceServices,
    validate: validators.validateRestoreInvoices,
    handleControllerError,
  }),
  deleteInvoice: require("./deleteInvoice")({
    invoiceServices,
    validate: validators.validateDeleteInvoice,
    handleControllerError,
  }),
  deleteInvoices: require("./deleteInvoices")({
    invoiceServices,
    validate: validators.validateDeleteInvoices,
    handleControllerError,
  }),
  changeInvoiceStatus: require("./changeInvoiceStatus")({
    invoiceServices,
    validate: validators.validateChangeInvoiceStatus,
    handleControllerError,
  }),
});

module.exports = { invoiceControllers };
