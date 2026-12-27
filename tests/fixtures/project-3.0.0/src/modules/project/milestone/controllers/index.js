const { handleControllerError } = require("../../../../core");
const { milestoneServices } = require("../use-cases");
const validators = require("../validators");

/**
 * Controller composition (§10). Each controller gets one use case and one
 * validator — nothing else, so a controller cannot reach past its layer.
 */
const milestoneControllers = Object.freeze({
  findMilestone: require("./findMilestone")({
    milestoneServices,
    validate: validators.validateFindMilestone,
    handleControllerError,
  }),
  listMilestones: require("./listMilestones")({
    milestoneServices,
    validate: validators.validateListMilestones,
    handleControllerError,
  }),
  createMilestone: require("./createMilestone")({
    milestoneServices,
    validate: validators.validateCreateMilestone,
    handleControllerError,
  }),
  createMilestones: require("./createMilestones")({
    milestoneServices,
    validate: validators.validateCreateMilestones,
    handleControllerError,
  }),
  updateMilestone: require("./updateMilestone")({
    milestoneServices,
    validate: validators.validateUpdateMilestone,
    handleControllerError,
  }),
  updateMilestones: require("./updateMilestones")({
    milestoneServices,
    validate: validators.validateUpdateMilestones,
    handleControllerError,
  }),
  archiveMilestone: require("./archiveMilestone")({
    milestoneServices,
    validate: validators.validateArchiveMilestone,
    handleControllerError,
  }),
  archiveMilestones: require("./archiveMilestones")({
    milestoneServices,
    validate: validators.validateArchiveMilestones,
    handleControllerError,
  }),
  restoreMilestone: require("./restoreMilestone")({
    milestoneServices,
    validate: validators.validateRestoreMilestone,
    handleControllerError,
  }),
  restoreMilestones: require("./restoreMilestones")({
    milestoneServices,
    validate: validators.validateRestoreMilestones,
    handleControllerError,
  }),
  deleteMilestone: require("./deleteMilestone")({
    milestoneServices,
    validate: validators.validateDeleteMilestone,
    handleControllerError,
  }),
  deleteMilestones: require("./deleteMilestones")({
    milestoneServices,
    validate: validators.validateDeleteMilestones,
    handleControllerError,
  }),
});

module.exports = { milestoneControllers };
