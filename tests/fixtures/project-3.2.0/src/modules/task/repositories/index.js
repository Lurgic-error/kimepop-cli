const { handleRepositoryError } = require("../../../core");
const { taskModel } = require("../models/taskModel");
const makeTaskRepository = require("./taskRepository");

const taskRepository = makeTaskRepository({
  model: taskModel,
  handleRepositoryError,
});

module.exports = { taskRepository, makeTaskRepository };
