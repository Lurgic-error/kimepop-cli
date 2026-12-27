const {
  eventsHandler,
  makeEvent,
  enforcePolicy,
  handleServiceError,
  BusinessRuleError,
  ValidationError,
} = require("../../../../core");
const { milestoneRepository } = require("../repositories");
const { projectRepository } = require("../../repositories");
const { makeMilestone } = require("../entities");
const { MilestoneEvents } = require("../events");
const { assertCanAccessMilestone } = require("../policies");

/**
 * Use-case composition (§9). Dependencies are injected here so each use case
 * stays a pure function of what it is given and can be tested in isolation.
 */
const baseDeps = {
  milestoneRepository,
  makeMilestone,
  eventsHandler,
  MilestoneEvents,
  makeEvent,
  assertCanAccessMilestone,
  enforcePolicy,
  BusinessRuleError,
  ValidationError,
  handleServiceError,
};

const findMilestone = require("./findMilestone")({ milestoneRepository, assertCanAccessMilestone, enforcePolicy, handleServiceError });
const listMilestones = require("./listMilestones")({ milestoneRepository, assertCanAccessMilestone, enforcePolicy, handleServiceError });
const createMilestone = require("./createMilestone")({ ...baseDeps, projectRepository });
const createMilestones = require("./createMilestones")({ ...baseDeps, projectRepository });
const updateMilestone = require("./updateMilestone")(baseDeps);
const updateMilestones = require("./updateMilestones")({ updateMilestone, handleServiceError });
const archiveMilestone = require("./archiveMilestone")(baseDeps);
const archiveMilestones = require("./archiveMilestones")({ archiveMilestone, handleServiceError });
const restoreMilestone = require("./restoreMilestone")(baseDeps);
const restoreMilestones = require("./restoreMilestones")({ restoreMilestone, handleServiceError });
const deleteMilestone = require("./deleteMilestone")(baseDeps);
const deleteMilestones = require("./deleteMilestones")({ deleteMilestone, handleServiceError });

const milestoneServices = Object.freeze({
  findMilestone,
  listMilestones,
  createMilestone,
  createMilestones,
  updateMilestone,
  updateMilestones,
  archiveMilestone,
  archiveMilestones,
  restoreMilestone,
  restoreMilestones,
  deleteMilestone,
  deleteMilestones,
});

module.exports = { milestoneServices };
