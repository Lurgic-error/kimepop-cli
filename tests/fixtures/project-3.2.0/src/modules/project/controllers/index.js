const { handleControllerError } = require("../../../core");
const { projectServices } = require("../use-cases");
const validators = require("../validators");

/**
 * Controller composition (§10). Each controller gets one use case and one
 * validator — nothing else, so a controller cannot reach past its layer.
 */
const projectControllers = Object.freeze({
  findProject: require("./findProject")({
    projectServices,
    validate: validators.validateFindProject,
    handleControllerError,
  }),
  listProjects: require("./listProjects")({
    projectServices,
    validate: validators.validateListProjects,
    handleControllerError,
  }),
  createProject: require("./createProject")({
    projectServices,
    validate: validators.validateCreateProject,
    handleControllerError,
  }),
  createProjects: require("./createProjects")({
    projectServices,
    validate: validators.validateCreateProjects,
    handleControllerError,
  }),
  updateProject: require("./updateProject")({
    projectServices,
    validate: validators.validateUpdateProject,
    handleControllerError,
  }),
  updateProjects: require("./updateProjects")({
    projectServices,
    validate: validators.validateUpdateProjects,
    handleControllerError,
  }),
  archiveProject: require("./archiveProject")({
    projectServices,
    validate: validators.validateArchiveProject,
    handleControllerError,
  }),
  archiveProjects: require("./archiveProjects")({
    projectServices,
    validate: validators.validateArchiveProjects,
    handleControllerError,
  }),
  restoreProject: require("./restoreProject")({
    projectServices,
    validate: validators.validateRestoreProject,
    handleControllerError,
  }),
  restoreProjects: require("./restoreProjects")({
    projectServices,
    validate: validators.validateRestoreProjects,
    handleControllerError,
  }),
  deleteProject: require("./deleteProject")({
    projectServices,
    validate: validators.validateDeleteProject,
    handleControllerError,
  }),
  deleteProjects: require("./deleteProjects")({
    projectServices,
    validate: validators.validateDeleteProjects,
    handleControllerError,
  }),
  changeProjectStatus: require("./changeProjectStatus")({
    projectServices,
    validate: validators.validateChangeProjectStatus,
    handleControllerError,
  }),
});

module.exports = { projectControllers };
