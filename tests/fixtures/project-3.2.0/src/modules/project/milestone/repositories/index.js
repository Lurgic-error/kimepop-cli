const { handleRepositoryError } = require("../../../../core");
const { milestoneModel } = require("../models/milestoneModel");
const makeMilestoneRepository = require("./milestoneRepository");

const milestoneRepository = makeMilestoneRepository({
  model: milestoneModel,
  handleRepositoryError,
});

module.exports = { milestoneRepository, makeMilestoneRepository };
