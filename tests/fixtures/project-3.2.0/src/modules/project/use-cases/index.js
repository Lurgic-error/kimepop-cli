const {
  eventsHandler,
  makeEvent,
  enforcePolicy,
  handleServiceError,
} = require("../../../core");
const { projectRepository } = require("../repositories");
const { makeProject } = require("../entities");
const { ProjectEvents } = require("../events");
const { assertCanAccessProject } = require("../policies");

/**
 * Use-case composition (§9). Dependencies are injected here so each use case
 * stays a pure function of what it is given and can be tested in isolation.
 */
const baseDeps = {
  projectRepository,
  makeProject,
  eventsHandler,
  ProjectEvents,
  makeEvent,
  assertCanAccessProject,
  enforcePolicy,
  handleServiceError,
};

const findProject = require("./findProject")({ projectRepository, assertCanAccessProject, enforcePolicy, handleServiceError });
const listProjects = require("./listProjects")({ projectRepository, assertCanAccessProject, enforcePolicy, handleServiceError });
const createProject = require("./createProject")(baseDeps);
const createProjects = require("./createProjects")(baseDeps);
const updateProject = require("./updateProject")(baseDeps);
const updateProjects = require("./updateProjects")({ updateProject, handleServiceError });
const archiveProject = require("./archiveProject")(baseDeps);
const archiveProjects = require("./archiveProjects")({ archiveProject, handleServiceError });
const restoreProject = require("./restoreProject")(baseDeps);
const restoreProjects = require("./restoreProjects")({ restoreProject, handleServiceError });
const deleteProject = require("./deleteProject")(baseDeps);
const deleteProjects = require("./deleteProjects")({ deleteProject, handleServiceError });
const changeProjectStatus = require("./changeProjectStatus")(baseDeps);

const projectServices = Object.freeze({
  findProject,
  listProjects,
  createProject,
  createProjects,
  updateProject,
  updateProjects,
  archiveProject,
  archiveProjects,
  restoreProject,
  restoreProjects,
  deleteProject,
  deleteProjects,
  changeProjectStatus,
});

module.exports = { projectServices };
