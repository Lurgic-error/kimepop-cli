const { ID, clock } = require("../../../core");

const makeTask = require("./task")({ ID, clock });

module.exports = { makeTask };
