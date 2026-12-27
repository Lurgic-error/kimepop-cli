const { handleRepositoryError } = require("../../../core");
const { projectModel } = require("../models/projectModel");
const makeProjectRepository = require("./projectRepository");

const projectRepository = makeProjectRepository({
  model: projectModel,
  handleRepositoryError,
});

module.exports = { projectRepository, makeProjectRepository };
