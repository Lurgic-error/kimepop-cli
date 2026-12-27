/**
 * The codemods `kimepop upgrade` runs, in order. Spec-phase codemods run
 * before `generate`; code-phase codemods after it, once any new authored
 * files (e.g. change<S>Status.js) exist.
 */
module.exports = [
  require("./submoduleParentField"),
  require("./changeStatusAction"),
  // Before generate: the derived files of a module whose objectId becomes a
  // ref must be written from the converted spec, not the old one.
  require("./objectIdToRef"),
  require("./submoduleMountOrder"),
  require("./routesEntityName"),
  require("./routesActions"),
  require("./registerChangeStatus"),
  require("./controllersPassActor"),
  require("./useCasesCallPolicy"),
  require("./useCasesScopeList"),
  require("./submoduleParentExists"),
  // Last, and in this order: resolve-references replaces the parent check
  // submodule-parent-exists has just brought a 3.0.0 project up to, and the
  // barrel's reference imports and baseDeps entries then read exactly as the
  // generator writes them (references before referencedBy).
  require("./useCasesResolveReferences"),
  require("./useCasesAssertNotReferenced"),
  require("./handlersCopySync"),
  require("./useCasesPartialWrites"),
  require("./revisionGuard"),
  require("./swaggerService"),
];
