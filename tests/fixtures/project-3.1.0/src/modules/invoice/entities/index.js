const { ID, clock } = require("../../../core");

const makeInvoice = require("./invoice")({ ID, clock });

module.exports = { makeInvoice };
