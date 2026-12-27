const { ID, clock } = require("../../../core");

const makeSale = require("./sale")({ ID, clock });

module.exports = { makeSale };
