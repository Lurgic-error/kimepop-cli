const {
  eventsHandler,
  makeEvent,
  enforcePolicy,
  handleServiceError,
} = require("../../../core");
const { invoiceRepository } = require("../repositories");
const { makeInvoice } = require("../entities");
const { InvoiceEvents } = require("../events");
const { assertCanAccessInvoice } = require("../policies");

/**
 * Use-case composition (§9). Dependencies are injected here so each use case
 * stays a pure function of what it is given and can be tested in isolation.
 */
const baseDeps = {
  invoiceRepository,
  makeInvoice,
  eventsHandler,
  InvoiceEvents,
  makeEvent,
  assertCanAccessInvoice,
  enforcePolicy,
  handleServiceError,
};

const findInvoice = require("./findInvoice")({ invoiceRepository, assertCanAccessInvoice, enforcePolicy, handleServiceError });
const listInvoices = require("./listInvoices")({ invoiceRepository, assertCanAccessInvoice, enforcePolicy, handleServiceError });
const createInvoice = require("./createInvoice")(baseDeps);
const createInvoices = require("./createInvoices")(baseDeps);
const updateInvoice = require("./updateInvoice")(baseDeps);
const updateInvoices = require("./updateInvoices")({ updateInvoice, handleServiceError });
const archiveInvoice = require("./archiveInvoice")(baseDeps);
const archiveInvoices = require("./archiveInvoices")({ archiveInvoice, handleServiceError });
const restoreInvoice = require("./restoreInvoice")(baseDeps);
const restoreInvoices = require("./restoreInvoices")({ restoreInvoice, handleServiceError });
const deleteInvoice = require("./deleteInvoice")(baseDeps);
const deleteInvoices = require("./deleteInvoices")({ deleteInvoice, handleServiceError });
const changeInvoiceStatus = require("./changeInvoiceStatus")(baseDeps);

const invoiceServices = Object.freeze({
  findInvoice,
  listInvoices,
  createInvoice,
  createInvoices,
  updateInvoice,
  updateInvoices,
  archiveInvoice,
  archiveInvoices,
  restoreInvoice,
  restoreInvoices,
  deleteInvoice,
  deleteInvoices,
  changeInvoiceStatus,
});

module.exports = { invoiceServices };
