const path = require("path");

/**
 * Relations between modules (design §1). A module is identified by its path
 * below src/modules ("project", "project/milestone"); every derivation that
 * turns a ref field into the module it points at goes through here, so the
 * loader, the reverse index and the generators cannot disagree.
 */

const PARENT_REF = "__parent__";

/** "project/milestone" for src/modules/project/milestone. */
function modulePathFromDir(moduleDir, modulesDir) {
  return path.relative(modulesDir, moduleDir).split(path.sep).join("/");
}

/** A resolved spec's module path (attached by utils/project.js#resolveSpec). */
function modulePathOf(spec) {
  if (!spec?.modulePath) {
    throw new Error("spec has no modulePath; load it with utils/project.js#loadModuleSpec.");
  }
  return spec.modulePath;
}

/** The module path a ref field points at; a parent field points at the parent module. */
function refTargetPath(refField, modulePath) {
  if (refField.to !== PARENT_REF) return refField.to;
  const segments = modulePath.split("/");
  return segments.slice(0, -1).join("/");
}

/**
 * For every module some spec refers to, the refs pointing at it:
 * `{ module, moduleNaming, field, array, onDelete, onArchive }`, where
 * `module` is the referring module's path.
 */
function buildReverseIndex(specs) {
  const index = {};
  for (const spec of specs) {
    const module = modulePathOf(spec);
    for (const ref of spec.refFields || []) {
      const target = refTargetPath(ref, module);
      (index[target] ||= []).push({
        module,
        moduleNaming: spec.naming,
        ...(spec.recordScope || spec.contextPolicy ? { scoped: true } : {}),
        ...(ref.authorizeLink ? { authorizeLink: true } : {}),
        field: ref.name,
        array: ref.array,
        onDelete: ref.onDelete,
        onArchive: ref.onArchive,
      });
    }
  }
  return index;
}

/**
 * Event keys a copied field can depend on. A create carries no earlier value
 * to have changed; a bulk event carries no single record; an archive, restore
 * or delete does not touch the copied fields; COPIES_SYNCED is the copy
 * mechanism's own event. What is left is the target's UPDATED, its
 * STATUS_CHANGED and every custom action's event.
 */
const SYNC_EVENT_KEYS = Object.freeze(["UPDATED", "STATUS_CHANGED"]);

/**
 * Whether a ref target publishes anything a copy could follow. A target with
 * no `update` and no `changeStatus` action, and no custom action of its own,
 * publishes only creates, archives, restores and deletes — so a
 * `mode: "sync"` ref against it subscribes to nothing and is a snapshot in
 * practice. `kimepop doctor` reports that; the decision is made here so the
 * generator and doctor cannot disagree about it.
 */
function targetPublishesSyncEvent(target) {
  const { ACTION_EVENTS } = require("../generators/events");
  const actions = (target && target.actions) || [];
  const standard = Object.entries(ACTION_EVENTS).some(
    ([action, [single]]) => actions.includes(action) && SYNC_EVENT_KEYS.includes(single)
  );
  return standard || ((target && target.customActions) || []).some((action) => action.event);
}

/**
 * Whether this module keeps copies in step with their target: a ref with
 * `mode: "sync"`. `mode` is refused without `copy` (utils/spec.js), so one
 * test answers for both — asked here rather than re-spelled at each call site
 * (CLAUDE.md — one derivation, one place).
 */
function hasCopySync(spec) {
  return (spec.refFields || []).some((ref) => ref.mode === "sync");
}

module.exports = {
  PARENT_REF,
  modulePathFromDir,
  modulePathOf,
  refTargetPath,
  buildReverseIndex,
  SYNC_EVENT_KEYS,
  targetPublishesSyncEvent,
  hasCopySync,
};
