const { ID, clock } = require("../../../../core");

const makeMilestone = require("./milestone")({ ID, clock });

module.exports = { makeMilestone };
