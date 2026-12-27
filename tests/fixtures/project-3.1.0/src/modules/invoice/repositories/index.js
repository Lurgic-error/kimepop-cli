const { handleRepositoryError } = require("../../../core");
const { invoiceModel } = require("../models/invoiceModel");
const makeInvoiceRepository = require("./invoiceRepository");

const invoiceRepository = makeInvoiceRepository({
  model: invoiceModel,
  handleRepositoryError,
});

module.exports = { invoiceRepository, makeInvoiceRepository };
