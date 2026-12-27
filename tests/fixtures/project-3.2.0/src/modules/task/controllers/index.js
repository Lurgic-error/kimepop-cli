const { handleControllerError } = require("../../../core");
const { taskServices } = require("../use-cases");
const validators = require("../validators");

/**
 * Controller composition (§10). Each controller gets one use case and one
 * validator — nothing else, so a controller cannot reach past its layer.
 */
const taskControllers = Object.freeze({
  findTask: require("./findTask")({
    taskServices,
    validate: validators.validateFindTask,
    handleControllerError,
  }),
  listTasks: require("./listTasks")({
    taskServices,
    validate: validators.validateListTasks,
    handleControllerError,
  }),
  createTask: require("./createTask")({
    taskServices,
    validate: validators.validateCreateTask,
    handleControllerError,
  }),
  createTasks: require("./createTasks")({
    taskServices,
    validate: validators.validateCreateTasks,
    handleControllerError,
  }),
  updateTask: require("./updateTask")({
    taskServices,
    validate: validators.validateUpdateTask,
    handleControllerError,
  }),
  updateTasks: require("./updateTasks")({
    taskServices,
    validate: validators.validateUpdateTasks,
    handleControllerError,
  }),
  archiveTask: require("./archiveTask")({
    taskServices,
    validate: validators.validateArchiveTask,
    handleControllerError,
  }),
  archiveTasks: require("./archiveTasks")({
    taskServices,
    validate: validators.validateArchiveTasks,
    handleControllerError,
  }),
  restoreTask: require("./restoreTask")({
    taskServices,
    validate: validators.validateRestoreTask,
    handleControllerError,
  }),
  restoreTasks: require("./restoreTasks")({
    taskServices,
    validate: validators.validateRestoreTasks,
    handleControllerError,
  }),
  deleteTask: require("./deleteTask")({
    taskServices,
    validate: validators.validateDeleteTask,
    handleControllerError,
  }),
  deleteTasks: require("./deleteTasks")({
    taskServices,
    validate: validators.validateDeleteTasks,
    handleControllerError,
  }),
});

module.exports = { taskControllers };
