const { ID, clock } = require("../../../core");

const makeProject = require("./project")({ ID, clock });

module.exports = { makeProject };
