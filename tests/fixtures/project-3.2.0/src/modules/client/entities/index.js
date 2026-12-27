const { ID, clock } = require("../../../core");

const makeClient = require("./client")({ ID, clock });

module.exports = { makeClient };
