const {
  eventsHandler,
  makeEvent,
  handleServiceError,
} = require("../../../../core");
const { milestoneRepository } = require("../repositories");
const { makeMilestone } = require("../entities");
const { MilestoneEvents } = require("../events");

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
  handleServiceError,
};

const findMilestone = require("./findMilestone")({ milestoneRepository, handleServiceError });
const listMilestones = require("./listMilestones")({ milestoneRepository, handleServiceError });
const createMilestone = require("./createMilestone")(baseDeps);
const createMilestones = require("./createMilestones")(baseDeps);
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
