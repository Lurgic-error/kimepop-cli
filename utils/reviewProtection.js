// Compatibility check for already generated projects. Read the generated
// files as text. Never import a project's implementation into the builder.
const fs = require("node:fs");
const path = require("node:path");

const usesReviews = policy => !!policy?.guards?.some(g => g.reviewers?.length);
const usesDecisions = policy => !!policy?.guards?.some(g => g.decision !== undefined);
const usesCompensation = policy => !!policy?.guards?.some(g => ["perform", "reportFailure", "compensate"].includes(g.decision));
const usesWorkflowEvents = policy => !!policy?.guards?.some(g => g.auditEvent !== undefined);
const usesConditionalPermission = policy => !!policy?.guards?.some(g => g.extraPermission || g.unlessRule);
function usesConditionalRelated(policy) {
  if (!usesConditionalPermission(policy)) return false;
  const active = new Set(policy.guards.map(g => g.unlessRule).filter(Boolean));
  return usesWorkflowContext({ rules: policy.rules?.filter(rule => active.has(rule.id)) }, "@related.");
}
function supportsConditionalPermission(read, related = false) {
  const policy = read("utils/workflow-policy.mjs");
  const writer = read("utils/workflow.js");
  return !!policy?.includes("export const supportsConditionalPermission = true;") &&
    policy.includes("permit(g.extraPermission)") && !!writer?.includes("!supportsConditionalPermission") &&
    (!related || writer.includes("supportsConditionalRelated: true") && writer.includes("rule.id !== active?.unlessRule"));
}
const installedConditionalPermission = (core, related) => supportsConditionalPermission(runtimeReader(core), related);
const usesDeadlineExtension = policy => !!policy?.guards?.some(g => g.escalationMinutes !== undefined);
// Use the same versioned, live-authority writer for protected decision edges.
// The separate reviewTask command still accepts claimed destinations only.
const usesClaims = policy => usesDecisions(policy) || !!policy?.guards?.some(g => g.claimMinutes !== undefined);
const usesDelegation = policy => !!policy?.guards?.some(g => g.delegateMinutes !== undefined);
const reviewActions = policy => [
  "request", "assign", "reassign", "decline", "release",
  ...(usesDelegation(policy) ? ["delegate", "approveDelegation", "reclaim", "revokeDelegation"] : []),
];

function supportsClaims(read) {
  return !!read("utils/workflow-policy.mjs")?.includes("export function reviewClaim(") &&
    !!read("utils/workflow.js")?.includes("supportsReviewerClaims: true") &&
    !!read("utils/workflow.js")?.includes("!principal.liveSession") &&
    !!read("utils/controllerCallback.js")?.includes('require("../iam/sessionIssuer").liveSession(req)') &&
    !!read("iam/sessionIssuer.js")?.includes("function liveSession(req)") &&
    !!read("builders/buildMakeRepository.js")?.includes("module.exports.supportsReviewerClaims = true;") &&
    !!read("audit/durable.js")?.includes("module.exports.supportsReviewerClaims = true;");
}
const installedClaims = core => supportsClaims(runtimeReader(core));
function supportsDecisions(read) {
  const policy = read("utils/workflow-policy.mjs");
  const writer = read("utils/workflow.js");
  return !!policy?.includes("export const supportsWorkflowDecisions = true;") &&
    policy.includes("checkDecision(g, input)") && !!writer?.includes("supportsWorkflowDecisions") &&
    writer.includes("g.claimMinutes || g.decision") && writer.includes("receipt: previousState?.receipt") &&
    writer.includes("!principal.liveSession") && writer.includes("applyWorkflow.restoreStatus =") &&
    !!read("builders/buildMakeRepository.js")?.includes("bindWorkflow.restoreStatus(prior)") &&
    !!read("audit/durable.js")?.includes("module.exports.supportsWorkflowDecisions = true;");
}
const installedDecisions = core => supportsDecisions(runtimeReader(core));
function supportsCompensation(read) {
  const policy = read("utils/workflow-policy.mjs");
  const writer = read("utils/workflow.js");
  return !!policy?.includes("export const supportsWorkflowCompensation = true;") &&
    policy.includes("recoveryCheck(g, input, input.policy, deny)") && policy.includes("op.id !== r.previousId") &&
    !!writer?.includes("supportsWorkflowCompensation") && writer.includes("receipt.operation =") &&
    writer.includes("receipt.policyVersion = policy.version");
}
const installedCompensation = core => supportsCompensation(runtimeReader(core));
function supportsWorkflowEvents(read) {
  const model = read("audit/auditLog.model.js");
  const audit = read("audit/durable.js");
  const routes = read("builders/buildMakeRoutes.js");
  return !!read("utils/workflow-policy.mjs")?.includes("export const supportsWorkflowEvents = true;") &&
    !!read("utils/workflow.js")?.includes("applyWorkflow.eventLabel =") &&
    !!model?.includes("workflowEvent:") && model.includes("workflowReceipt:") &&
    !!audit?.includes("module.exports.supportsWorkflowEvents = true;") && audit.includes("receipt.auditEvent !== named") &&
    !!routes?.includes("request.query.workflowEvent") && routes.includes("workflowReceipt");
}
const installedWorkflowEvents = core => supportsWorkflowEvents(runtimeReader(core));
function supportsDeadlineExtension(read) {
  const policy = read("utils/workflow-policy.mjs");
  return !!policy?.includes("export const supportsDeadlineExtension = true;") &&
    policy.includes("instant(extensionEnd(enteredAt, g, policy.calendar))") &&
    !!read("utils/workflow.js")?.includes("!supportsDeadlineExtension");
}
const installedDeadlineExtension = core => supportsDeadlineExtension(runtimeReader(core));
function supportsDelegation(read) {
  const policy = read("utils/workflow-policy.mjs");
  const audit = read("audit/durable.js");
  return !!policy?.includes('action === "approveDelegation"') &&
    policy.includes("export const supportsReviewerDelegation = true;") &&
    !!read("utils/workflow.js")?.includes("supportsReviewerDelegation") &&
    policy.includes("instant(assignment.until), instant(request.until)") &&
    !!audit?.includes('revokeDelegation: "REVIEW_DELEGATION_REVOKED"') &&
    audit.includes("module.exports.supportsReviewerDelegation = true;");
}
const installedDelegation = core => supportsDelegation(runtimeReader(core));

function protectsReviews(read) {
  const repository = read("builders/buildMakeRepository.js");
  const workflow = read("utils/workflow.js");
  return (repository?.match(/await guardReviewDeletion\(filter, session\);/g)?.length ?? 0) === 2 &&
    !!workflow?.includes("record.isArchived !== previous.isArchived");
}

function runtimeReader(core) {
  return relative => {
    try {
      const file = path.join(core, relative);
      const stat = fs.lstatSync(file);
      if (stat.isFile() && stat.size < 1024 * 1024 && fs.realpathSync(file) === path.join(fs.realpathSync(core), relative))
        return fs.readFileSync(file, "utf8");
    } catch {
      // Missing or unreadable runtime. Report the same upgrade path.
    }
  };
}

function installedReviewProtection(core) {
  return protectsReviews(runtimeReader(core));
}

function supportsTrash(read, withStatus = false) {
  const repository = read("builders/buildMakeRepository.js");
  const lifecycle = read("utils/removal.js");
  const events = read("audit/durable.js");
  return !!repository?.includes("source.schema?.$kimepopTrash") &&
    repository.includes('require("../utils/removal").archive(id, archiveInfo, previous, session)') &&
    repository.includes('require("../utils/removal").restore(restoreInfo, previous, session)') &&
    (!withStatus || lifecycle?.includes("preservesStatus: true") && lifecycle.includes("status: previous.status")) &&
    !!lifecycle?.includes("kimepopTrash: info.version") && lifecycle.includes("delete metadata.kimepopTrash") &&
    !!events?.includes('journal = "TRASHED"') && events.includes('journal = "TRASH_RESTORED"') &&
    !!read("events/eventEnvelope.js")?.includes('require("../utils/removal").reason(reason)');
}
const installedTrash = (core, withStatus) => supportsTrash(runtimeReader(core), withStatus);

function protectsFields(read) {
  const source = read("db/fieldPersistence.js");
  const repository = read("builders/buildMakeRepository.js");
  return !!source?.includes("function createFieldView(") && source.includes("function checkRequestFields(") &&
    !!repository?.includes("fields.bindFields(model)") && repository.includes("binding.publicRow(") &&
    repository.includes("binding.prepare(") &&
    !!read("utils/controllerCallback.js")?.includes("fields.createFieldView(") &&
    ["makeControllerCallback(controller, fieldRead)", "makeControllerCallback(controller, fieldRead, null, retry, operation(rule.prefix))"]
      .some(binding => read("builders/buildMakeRoutes.js")?.includes(binding));
}

const installedFieldProtection = core => protectsFields(runtimeReader(core));
function supportsPolymorphicTransactions(read) {
  const source = read("db/fieldPersistence.js");
  const builder = read("builders/buildMakeRepository.js");
  return !!source?.includes("module.exports.supportsPolymorphicTransactions = true;") &&
    source.includes("await serializeTarget(model, target.model, session)") &&
    source.includes("await serializeTarget(model, model.modelName, session)") &&
    !!builder?.includes("binding.prepare(") &&
    builder.includes("fields.guardReferences(source, [id], session, true)") &&
    builder.includes("fields.guardReferences(source, [id], session)") &&
    builder.includes("fields.guardReferences(source, ids, session)");
}
const installedPolymorphicProtection = core => supportsPolymorphicTransactions(runtimeReader(core));
function supportsJunctions(read) {
  const source = read("db/fieldPersistence.js");
  return !!source?.includes("module.exports.supportsJunctions = true;") &&
    source.includes("await checkLink(spec, field, { module: field.targets[0]") &&
    source.includes("const filter = f.authorizeLink") &&
    supportsPolymorphicTransactions(read);
}
const installedJunctions = core => supportsJunctions(runtimeReader(core));
function supportsFieldConditions(read) {
  const source = read("db/fieldPersistence.js");
  const repository = read("builders/buildMakeRepository.js");
  return !!source?.includes("module.exports.supportsFieldConditions = true;") &&
    source.includes("validateConditions(spec.conditions, null, row)") &&
    source.includes("!matchesCondition(f.visibleWhen, row)") &&
    !!repository?.includes("module.exports.supportsFieldConditions = true;") &&
    repository.includes("binding.checkConditions(prior, set)") &&
    repository.includes("binding.publicRow(") &&
    (repository.match(/await guardConditions\(filter, set, session\);/g)?.length ?? 0) === 2;
}
const installedFieldConditions = core => supportsFieldConditions(runtimeReader(core));
function supportsScenarioPaths(read) {
  const source = read("utils/workflow-policy.mjs");
  return !!source?.includes("export function evaluateRule(") && source.includes("export function evaluateRulePath(");
}
const installedScenarioPaths = core => supportsScenarioPaths(runtimeReader(core));
function supportsRateCalculations(read) {
  const source = read("utils/formulas.js");
  return !!source?.includes("supportsRateCalculations: true") && source.includes("ratePolicy") &&
    source.includes('"tierCharge"') && source.includes('"countShare"') &&
    !!read("db/sql.js")?.includes("if (!preserveRateInstant)");
}
const installedRateCalculations = core => supportsRateCalculations(runtimeReader(core));
function usesWorkflowContext(policy, prefix = "@") {
  const uses = c => !!c && (["field", "withField", "compareField"].some(k => c[k]?.startsWith(prefix)) ||
    uses(c.not) || c.all?.some(uses) || c.any?.some(uses));
  return !!policy?.rules?.some(rule => uses(rule.condition));
}
function supportsWorkflowContext(read) {
  const evaluator = read("utils/workflow.js");
  return !!evaluator?.includes('facts["@previous." + key]') &&
    evaluator.includes('facts["@input." + key]') && evaluator.includes("record: facts") &&
    !!read("utils/controllerCallback.js")?.includes("organizationId: req.user?.organizationId");
}
const installedWorkflowContext = core => supportsWorkflowContext(runtimeReader(core));
function supportsRelatedStatus(read) {
  const repository = read("builders/buildMakeRepository.js");
  const workflow = read("utils/workflow.js");
  return !!repository?.includes("module.exports.supportsRelatedStatus = true;") &&
    repository.includes("await bindWorkflow?.(") && repository.includes("await bindWorkflow({") &&
    !!workflow?.includes("function bindRelatedStatus(") && workflow.includes("supportsRelatedStatus: true");
}
const installedRelatedStatus = core => supportsRelatedStatus(runtimeReader(core));
function supportsRecordScope(read) {
  const builder = read("builders/buildMakeRepository.js");
  return !!builder?.includes("module.exports.supportsRecordScope = true;") &&
    builder.includes("scope.model") && builder.includes("scope.preflight(") &&
    !!read("db/recordScope.js")?.includes("function bindScope(") &&
    ["makeControllerCallback(controller, null, { idField, action: rule.prefix })",
      "makeControllerCallback(controller, null, { idField, action: rule.prefix }, null, operation(rule.prefix))"]
      .some(binding => read("builders/buildMakeRoutes.js")?.includes(binding)) &&
    !!read("utils/controllerCallback.js")?.includes("const recordBatch = bulk && Object.freeze(") &&
    !!read("db/fieldPersistence.js")?.includes("$kimepopRecordScope?.links") &&
    !!read("schemas/baseFields.js")?.includes("schema.$kimepopJournal = true;") &&
    !!read("utils/controllerCallback.js")?.includes("workflowPrincipal: Object.freeze(") &&
    !!read("iam/tokens.js")?.includes('grant !== "workflow:human"');
}
const installedRecordScope = core => supportsRecordScope(runtimeReader(core));
function supportsContextPolicy(read) {
  if (!supportsRecordScope(read)) return false;
  const reference=runtimeReader(path.resolve(__dirname,"../templates/core"));
  return ["db/contextPolicy.js","db/recordScope.js","builders/buildMakeRoutes.js","utils/controllerCallback.js",
    "builders/buildMakeRepository.js","db/fieldPersistence.js"].every(file=>{
    const expected=reference(file);
    return !!expected && read(file)?.replaceAll("\r\n","\n")===expected.replaceAll("\r\n","\n");
  });
}
const installedContextPolicy = core => supportsContextPolicy(runtimeReader(core));
function supportsRequestReplay(read) {
  const helper = read("db/requestReplay.js"), audit = read("audit/durable.js");
  return !!helper?.includes("function enable(schema, options)") && helper.includes("_request_receipts") &&
    !!audit?.includes("module.exports.supportsRequestReplay = true;") && audit.includes("await complete(written)") &&
    !!read("builders/buildMakeRoutes.js")?.includes("module.exports.supportsRequestReplay = true;") &&
    !!read("utils/controllerCallback.js")?.includes("module.exports.supportsRequestReplay = true;") &&
    !!read("schemas/baseFields.js")?.includes("schema.$kimepopJournal = true;") &&
    !!read("builders/buildMakeRepository.js")?.includes('require("../audit/durable").audited(repository,');
}
const installedRequestReplay = core => supportsRequestReplay(runtimeReader(core));
// The host must never load code from a project to establish readiness.
// Compare the declaration with the policy literal in the generated model.
function staleRecordScopes(read, design) {
  if (design.runtime !== "node") return [];
  const scoped = design.modules.filter(m => m.behavior?.recordScope || m.behavior?.contextPolicy);
  if (!scoped.length) return [];
  const installed = relative => read("src/core/" + relative);
  const ready = supportsRecordScope(installed);
  const contextual = scoped.some(m=>m.behavior.contextPolicy) && supportsContextPolicy(installed);
  return scoped.filter(m => {
    const policy=m.behavior.contextPolicy;
    const mode = m.behavior.recordScope || (policy && "context");
    if (!ready || !["creator", "assigned", "context"].includes(mode) || !/^[A-Za-z][A-Za-z0-9_]*$/.test(m.name)) return true;
    const code = read("src/modules/" + m.name + "/_generated/schema.js");
    const marker = "schema.$kimepopRecordScope = {";
    if (policy && (!contextual || !code?.includes('\n    policy: ' + JSON.stringify(policy) + ', entity: '))) return true;
    return !code || code.split(marker).length !== 2 ||
      !code.includes(marker + '\n    mode: "' + mode + '", module: "' + m.name + '", read: ') ||
      mode === "assigned" && !code.includes("schema.$kimepopWorkflow = ");
  }).map(m => m.name);
}
const staleInstalledScopes = (root, design) => staleRecordScopes(runtimeReader(root), design);
module.exports = {
  supportsContextPolicy, installedContextPolicy,
  supportsRequestReplay, installedRequestReplay,
  supportsTrash, installedTrash,
  supportsRecordScope, installedRecordScope, staleRecordScopes, staleInstalledScopes,
  usesWorkflowContext, supportsWorkflowContext, installedWorkflowContext,
  supportsRelatedStatus, installedRelatedStatus,
  supportsRateCalculations, installedRateCalculations,
  usesClaims, supportsClaims, installedClaims,
  usesDecisions, supportsDecisions, installedDecisions,
  usesCompensation, supportsCompensation, installedCompensation,
  usesWorkflowEvents, supportsWorkflowEvents, installedWorkflowEvents,
  usesConditionalPermission, usesConditionalRelated, supportsConditionalPermission, installedConditionalPermission,
  usesDeadlineExtension, supportsDeadlineExtension, installedDeadlineExtension,
  usesDelegation, supportsDelegation, installedDelegation, reviewActions,
  usesReviews, protectsReviews, installedReviewProtection, installedFieldProtection, protectsFields,
  installedPolymorphicProtection, supportsPolymorphicTransactions,
  installedJunctions, supportsJunctions,
  installedFieldConditions, supportsFieldConditions,
  supportsScenarioPaths, installedScenarioPaths,
};
