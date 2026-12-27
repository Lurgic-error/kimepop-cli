const {
  eventsHandler,
  makeEvent,
  enforcePolicy,
  handleServiceError,
} = require("../../../core");
const { taskRepository } = require("../repositories");
const { makeTask } = require("../entities");
const { TaskEvents } = require("../events");
const { assertCanAccessTask } = require("../policies");

/**
 * Use-case composition (§9). Dependencies are injected here so each use case
 * stays a pure function of what it is given and can be tested in isolation.
 */
const baseDeps = {
  taskRepository,
  makeTask,
  eventsHandler,
  TaskEvents,
  makeEvent,
  assertCanAccessTask,
  enforcePolicy,
  handleServiceError,
};

const findTask = require("./findTask")({ taskRepository, assertCanAccessTask, enforcePolicy, handleServiceError });
const listTasks = require("./listTasks")({ taskRepository, assertCanAccessTask, enforcePolicy, handleServiceError });
const createTask = require("./createTask")(baseDeps);
const createTasks = require("./createTasks")(baseDeps);
const updateTask = require("./updateTask")(baseDeps);
const updateTasks = require("./updateTasks")({ updateTask, handleServiceError });
const archiveTask = require("./archiveTask")(baseDeps);
const archiveTasks = require("./archiveTasks")({ archiveTask, handleServiceError });
const restoreTask = require("./restoreTask")(baseDeps);
const restoreTasks = require("./restoreTasks")({ restoreTask, handleServiceError });
const deleteTask = require("./deleteTask")(baseDeps);
const deleteTasks = require("./deleteTasks")({ deleteTask, handleServiceError });

const taskServices = Object.freeze({
  findTask,
  listTasks,
  createTask,
  createTasks,
  updateTask,
  updateTasks,
  archiveTask,
  archiveTasks,
  restoreTask,
  restoreTasks,
  deleteTask,
  deleteTasks,
});

module.exports = { taskServices };
