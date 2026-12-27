/**
 * Emits one file per use case (§9). These are authored files: written once,
 * then yours. The generator produces the correct wiring — repository access,
 * entity lifecycle call, event publication after persistence (§9.6) — so the
 * developer starts from working code rather than a stub.
 */

const { SpecError } = require("../utils/spec");
const { usesClaims } = require("../utils/reviewProtection");
const { hasReferenceChecks, hasReferenceGuards } = require("./references");

/**
 * Refuses to generate a sub-module's use cases until its parent resolves.
 *
 * `spec.parentField` is the field declared `parent: true`, which normalises
 * to a `ref` at the parent module (design §1); `spec.parentSpec` is the
 * parent's normalised spec, attached by the command that loads it. Without
 * it the parent ref has no target, so `_generated/references.js` cannot be
 * derived and the create use case — an authored file, written once — would
 * be left never checking that the parent exists.
 */
function assertParentResolves(spec) {
  if (!spec.parentField || spec.parentSpec) return;
  throw new SpecError(
    `Field "${spec.parentField.name}" in ${spec.naming.camelSingular}.spec.js declares parent: true, ` +
      `but no parent module spec is attached to it, so its reference to the parent cannot be ` +
      `resolved and the parent's existence would not be checked on create. parent: true is only ` +
      `valid in a sub-module whose parent module has a spec file; use cases are not generated ` +
      `until it resolves.`
  );
}

const HEADER = (spec, summary) => `/**
 * ${summary}
 *
 * Generated once from ${spec.naming.camelSingular}.spec.js and then yours to edit.
 * Re-running \`kimepop generate\` will not overwrite this file.
 */`;

function makeFile(spec, { name, deps, summary, body }) {
  const uniqueDeps = [...new Set(deps)];
  return `${HEADER(spec, summary)}
module.exports = function build${name[0].toUpperCase()}${name.slice(1)}({
${uniqueDeps.map((d) => `  ${d},`).join("\n")}
}) {
${body}
};
`;
}

function generateUseCase(spec, action, { bulk = false } = {}) {
  const { naming, statuses } = spec;
  const claims = usesClaims(spec.workflowPolicy);
  const S = naming.singular;
  const P = naming.plural;
  const c = naming.camelSingular;
  const repo = `${c}Repository`;
  const id = naming.idField;
  const E = `${S}Events`;

  const policy = `assertCanAccess${S}`;
  assertParentResolves(spec);

  // A policy denies by throwing or by returning false (sync or async);
  // enforcePolicy awaits its verdict so neither is silently discarded.
  const enforce = (record) => `await enforcePolicy(${policy}(actor, ${record}), "You may not access this ${c}.");`;

  // The derived reference functions are only called where they can do
  // something, so a module with no relations keeps exactly the use cases it
  // had (design §2 — one derivation, in generators/references.js).
  const refs = hasReferenceChecks(spec);
  const guards = hasReferenceGuards(spec);
  const withRefs = (deps) => (refs ? [...deps, "resolveReferences"] : deps);
  const withGuard = (deps) => (guards ? [...deps, "assertNotReferenced"] : deps);

  const commonDeps = [repo, `make${S}`, "eventsHandler", `${E}`, "makeEvent", policy, "enforcePolicy", "handleServiceError"];
  const createDeps = [repo, `make${S}`, "eventsHandler", `${E}`, "makeEvent", "handleServiceError"];

  // Referenced records must exist — and satisfy any status or `within` rule
  // — before this write lands, and the labels it copies come back from the
  // same lookup (design §2).
  //
  // The checks read the whole validated input, never what is left after
  // inputOnly fields are destructured out: bulk create passes its items as
  // they arrived, and the two paths must not disagree about what a write
  // refers to. (utils/spec.js refuses `inputOnly` on a ref, so today the two
  // objects carry the same refs either way; this keeps the generated code
  // right if that ever changes.)
  const resolveOnCreate = refs
    ? "      const copies = await resolveReferences({ next: data });\n\n"
    : "";
  const guardCall = (operation) =>
    guards
      ? `
      // Refused while other modules' records still point at this one.
      await assertNotReferenced({ id: ${id}, operation: "${operation}" });`
      : "";

  switch (`${action}:${bulk}`) {
    /* ---------- read ---------- */

    case "find:false":
      return {
        file: `find${S}.js`,
        export: `find${S}`,
        source: makeFile(spec, {
          name: `find${S}`,
          deps: [repo, policy, "enforcePolicy", "handleServiceError"],
          summary: `Fetches one ${c} by identifier.`,
          body: `  return async function find${S}({ ${id}, includeArchived = false, actor = null }) {
    try {
      const record = await ${repo}.findById(${id}, { includeArchived });
      ${enforce("record")}
      return record;
    } catch (error) {
      return handleServiceError(error, "Could not load the ${c}");
    }
  };`,
        }),
      };

    case "list:false":
      return {
        file: `list${P}.js`,
        export: `list${P}`,
        source: makeFile(spec, {
          name: `list${P}`,
          deps: [repo, policy, "enforcePolicy", "handleServiceError"],
          summary: `Lists ${naming.camelPlural} with pagination and filters.`,
          body: `  return async function list${P}({ filter, page, limit, sort, includeArchived, actor = null }) {
    try {
      // A denied record must consume neither a page slot nor a count.
      return await ${repo}.findVisible({ filter, page, limit, sort, includeArchived }, async (record) => {
        try {
          ${enforce("record")}
          return true;
        } catch (error) {
          if (error?.code === "AUTHORIZATION_ERROR") return false;
          throw error;
        }
      });
    } catch (error) {
      return handleServiceError(error, "Could not list ${naming.camelPlural}");
    }
  };`,
        }),
      };

    /* ---------- create ---------- */

    case "create:false": {
      // inputOnly fields (§13 — accepted and validated on create, never
      // persisted, e.g. a plaintext password) must never reach the entity:
      // an entity carries whatever is spread into it, and that becomes its
      // own toObject() — which an authored `validate(props)` hook can see,
      // which a non-mongoose or `strict: false` repository would actually
      // store, and which an authored use case returning entity.toObject()
      // instead of `created` would return or publish. Under the default
      // mongoose schema (strict: true) an unstripped field is dropped
      // silently on write — which is worse, not better, for a password:
      // passwordHash is never set and the account can never authenticate,
      // with nothing in the response or logs to explain why. This is the
      // one place that can strip an inputOnly field before the entity is
      // ever constructed — use-cases/ is authored once from this
      // generator's output (CLAUDE.md's generated/authored split), so
      // nothing downstream gets a second chance.
      const inputOnlyNames = spec.inputOnlyFields.map((f) => f.name);
      const strip = inputOnlyNames.length
        ? `      // ${inputOnlyNames.join(", ")} declared inputOnly in ${c}.spec.js — consume it
      // here (e.g. hash a password) or simply discard it. It must never
      // reach make${S}: the entity's own toObject() would then carry it
      // into an authored validate() hook, a non-mongoose or strict:false
      // repository, or the return value of any use case that returns
      // entity.toObject() directly instead of what the repository wrote.
      // eslint-disable-next-line no-unused-vars
      const { ${inputOnlyNames.join(", ")}, ...persistable } = data;
`
        : "";
      const dataVar = inputOnlyNames.length ? "persistable" : "data";

      return {
        file: `create${S}.js`,
        export: `create${S}`,
        source: makeFile(spec, {
          name: `create${S}`,
          deps: withRefs(createDeps),
          summary: `Creates a ${c} and publishes ${E}.CREATED after it persists.`,
          body: `  return async function create${S}({ actor, data, correlationId = null }) {
    try {
${strip}${resolveOnCreate}      const entity = make${S}({ ...${dataVar}, ${refs ? "...copies, " : ""}createdBy: actor, lastModifiedBy: actor });
      const created = await ${repo}.create(entity.toObject());

      // §9.6 — publish only after persistence succeeds.
      eventsHandler.publish(
        ${E}.CREATED,
        makeEvent({
          eventName: ${E}.CREATED,
          actor,
          entity: created,
          correlationId,
        })
      );

      return created;
    } catch (error) {
      return handleServiceError(error, "Could not create the ${c}");
    }
  };`,
        }),
      };
    }

    case "create:true": {
      const inputOnlyNames = spec.inputOnlyFields.map((f) => f.name);
      // Every item's references are checked in one batch, so the copies come
      // back per item and are merged by position.
      const args = refs ? "(data, index)" : "(data)";
      const copySpread = refs ? "...copies[index], " : "";
      const mapBody = inputOnlyNames.length
        ? `${args} => {
        // See create${S}.js — the same inputOnly fields must be stripped
        // before each entity in the batch is constructed.
        // eslint-disable-next-line no-unused-vars
        const { ${inputOnlyNames.join(", ")}, ...persistable } = data;
        return make${S}({ ...persistable, ${copySpread}createdBy: actor, lastModifiedBy: actor }).toObject();
      }`
        : `${args} =>
        make${S}({ ...data, ${copySpread}createdBy: actor, lastModifiedBy: actor }).toObject()
      `;

      return {
        file: `create${P}.js`,
        export: `create${P}`,
        source: makeFile(spec, {
          name: `create${P}`,
          deps: refs ? [...createDeps, "resolveReferencesMany"] : createDeps,
          summary: `Creates many ${naming.camelPlural} in one write.`,
          body: `  return async function create${P}({ actor, items, correlationId = null }) {
    try {
${refs ? `      // One query per target module for the whole batch, not one per item.
      const copies = await resolveReferencesMany(items);

` : ""}      const entities = items.map(${mapBody});
      const created = await ${repo}.createMany(entities);

      eventsHandler.publish(
        ${E}.BULK_CREATED,
        makeEvent({
          eventName: ${E}.BULK_CREATED,
          actor,
          entity: null,
          metadata: { count: created.length },
          correlationId,
        })
      );

      return created;
    } catch (error) {
      return handleServiceError(error, "Could not create the ${naming.camelPlural}");
    }
  };`,
        }),
      };
    }

    /* ---------- update ---------- */

    case "update:false":
      return {
        file: `update${S}.js`,
        export: `update${S}`,
        source: makeFile(spec, {
          name: `update${S}`,
          deps: withRefs(commonDeps),
          summary: `Updates a ${c}. Loads the record first so lifecycle rules and required fields are enforced (§9.3).`,
          body: `  return async function update${S}({ ${id}, actor, changes, correlationId = null }) {
    try {
      // Load archived records too, so the entity can reject the update with
      // "is archived" rather than the repository reporting a bare 404.
      const previous = await ${repo}.findById(${id}, { includeArchived: true });
      ${enforce("previous")}

${refs ? `      // The checks read the record as it will be, so a rule a change set
      // leaves alone still holds, and the labels it copies come back with it.
      const copies = await resolveReferences({ next: { ...previous, ...changes }, previous });
      const applied = { ...changes, ...copies };

` : ""}      // Rebuild the entity from what is stored, then apply the change set —
      // never construct an entity from partial input (§9.3).
      const updatedEntity = make${S}(previous).update(${refs ? "applied" : "changes"}, actor);

      const updated = await ${repo}.updateById(${id}, updatedEntity.toObject(), {
        // §7.4 — refuse the write if another request moved the record on.
        expectedVersion: previous.version,
        previous,
        changedFields: Object.keys(${refs ? "applied" : "changes"}),
      });

      eventsHandler.publish(
        ${E}.UPDATED,
        makeEvent({
          eventName: ${E}.UPDATED,
          actor,
          entity: updated,
          previous,
          changes${refs ? ": applied" : ""},
          correlationId,
        })
      );

      return updated;
    } catch (error) {
      return handleServiceError(error, "Could not update the ${c}");
    }
  };`,
        }),
      };

    case "update:true":
      return {
        file: `update${P}.js`,
        export: `update${P}`,
        source: makeFile(spec, {
          name: `update${P}`,
          deps: [`update${S}`, "handleServiceError"],
          summary: `Applies updates to many ${naming.camelPlural}, reusing the single-record use case so every rule holds.`,
          body: `  return async function update${P}({ actor, items, correlationId = null }) {
    try {
      const results = [];
      for (const { ${id}, ...changes } of items) {
        results.push(await update${S}({ ${id}, actor, changes, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not update the ${naming.camelPlural}");
    }
  };`,
        }),
      };

    /* ---------- archive ---------- */

    case "archive:false":
      return {
        file: `archive${S}.js`,
        export: `archive${S}`,
        source: makeFile(spec, {
          name: `archive${S}`,
          deps: withGuard(commonDeps),
          summary: `Archives a ${c} (§24 — preserve rather than delete).`,
          body: `  return async function archive${S}({ ${id}, actor, reason, correlationId = null }) {
    try {
      const previous = await ${repo}.findById(${id});
      ${enforce("previous")}${guardCall("archive")}
      const archivedEntity = make${S}(previous).archive(actor, reason);

      const archived = await ${repo}.archiveById(${id}, archivedEntity.toObject(), {
        expectedVersion: previous.version,
        previous,
      });

      eventsHandler.publish(
        ${E}.ARCHIVED,
        makeEvent({
          eventName: ${E}.ARCHIVED,
          actor,
          entity: archived,
          previous,
          reason,
          correlationId,
        })
      );

      return archived;
    } catch (error) {
      return handleServiceError(error, "Could not archive the ${c}");
    }
  };`,
        }),
      };

    case "archive:true":
      return {
        file: `archive${P}.js`,
        export: `archive${P}`,
        source: makeFile(spec, {
          name: `archive${P}`,
          deps: [`archive${S}`, "handleServiceError"],
          summary: `Archives many ${naming.camelPlural}.`,
          body: `  return async function archive${P}({ ids, actor, reason, correlationId = null }) {
    try {
      const results = [];
      for (const ${id} of ids) {
        results.push(await archive${S}({ ${id}, actor, reason, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not archive the ${naming.camelPlural}");
    }
  };`,
        }),
      };

    /* ---------- restore ---------- */

    case "restore:false":
      return {
        file: `restore${S}.js`,
        export: `restore${S}`,
        source: makeFile(spec, {
          name: `restore${S}`,
          deps: commonDeps,
          summary: `Returns an archived ${c} to service.`,
          body: `  return async function restore${S}({ ${id}, actor, correlationId = null }) {
    try {
      const previous = await ${repo}.findById(${id}, { includeArchived: true });
      ${enforce("previous")}
      const restoredEntity = make${S}(previous).restore(actor);

      const restored = await ${repo}.restoreById(${id}, restoredEntity.toObject(), { previous });

      eventsHandler.publish(
        ${E}.RESTORED,
        makeEvent({
          eventName: ${E}.RESTORED,
          actor,
          entity: restored,
          previous,
          correlationId,
        })
      );

      return restored;
    } catch (error) {
      return handleServiceError(error, "Could not restore the ${c}");
    }
  };`,
        }),
      };

    case "restore:true":
      return {
        file: `restore${P}.js`,
        export: `restore${P}`,
        source: makeFile(spec, {
          name: `restore${P}`,
          deps: [`restore${S}`, "handleServiceError"],
          summary: `Restores many ${naming.camelPlural}.`,
          body: `  return async function restore${P}({ ids, actor, correlationId = null }) {
    try {
      const results = [];
      for (const ${id} of ids) {
        results.push(await restore${S}({ ${id}, actor, correlationId }));
      }
      return results;
    } catch (error) {
      return handleServiceError(error, "Could not restore the ${naming.camelPlural}");
    }
  };`,
        }),
      };

    /* ---------- status ---------- */

    case "changeStatus:false":
      return {
        file: `change${S}Status.js`,
        export: `change${S}Status`,
        source: makeFile(spec, {
          name: `change${S}Status`,
          deps: commonDeps,
          summary: `Moves a ${c} to another status through the entity's transition table (§6.4).`,
          body: `  return async function change${S}Status({ ${id}, actor, status, ${claims ? "reviewTask, claimVersion, " : ""}reason = null, correlationId = null }) {
    try {
      const previous = await ${repo}.findById(${id});
      ${enforce("previous")}

      // The entity refuses a transition its table does not allow.
      const entity = make${S}(previous).changeStatus(${claims ? "reviewTask?.to ?? " : ""}status, actor, reason);

      const updated = await ${repo}.updateById(${id}, entity.toObject(), {
        // §7.4 — refuse the write if another request moved the record on.
        expectedVersion: previous.version,
        previous,${claims ? "\n        reviewTask, claimVersion," : ""}
      });

      ${spec.workflowPolicy ? `// A partial vote or migration has no status side effects.
      if (updated.status === previous.status) return updated;

      ` : ""}eventsHandler.publish(
        ${E}.STATUS_CHANGED,
        makeEvent({
          eventName: ${E}.STATUS_CHANGED,
          actor,
          entity: updated,
          previous,
          reason,
          metadata: { previousStatus: previous.status, status },
          correlationId,
        })
      );

      return updated;
    } catch (error) {
      return handleServiceError(error, "Could not change the ${c} status");
    }
  };`,
        }),
      };

    /* ---------- hard delete ---------- */

    case "delete:false":
      return {
        file: `delete${S}.js`,
        export: `delete${S}`,
        source: makeFile(spec, {
          name: `delete${S}`,
          deps: withGuard(commonDeps),
          summary: `Permanently deletes a ${c}. Restricted (§15.5) — prefer archive${S}.`,
          body: `  return async function delete${S}({ ${id}, actor, reason, correlationId = null }) {
    try {
      // Read first so the audit record captures what was destroyed.
      const previous = await ${repo}.findById(${id}, { includeArchived: true });
      ${enforce("previous")}${guardCall("delete")}
      const result = await ${repo}.deleteById(${id});

      eventsHandler.publish(
        ${E}.DELETED,
        makeEvent({
          eventName: ${E}.DELETED,
          actor,
          entity: null,
          previous,
          reason,
          correlationId,
        })
      );

      return result;
    } catch (error) {
      return handleServiceError(error, "Could not delete the ${c}");
    }
  };`,
        }),
      };

    case "delete:true":
      return {
        file: `delete${P}.js`,
        export: `delete${P}`,
        source: makeFile(spec, {
          name: `delete${P}`,
          deps: [`delete${S}`, "handleServiceError"],
          summary: `Permanently deletes many ${naming.camelPlural}. Restricted (§15.5).`,
          body: `  return async function delete${P}({ ids, actor, reason, correlationId = null }) {
    try {
      const results = [];
      for (const ${id} of ids) {
        results.push(await delete${S}({ ${id}, actor, reason, correlationId }));
      }
      return { deleted: true, deletedCount: results.length };
    } catch (error) {
      return handleServiceError(error, "Could not delete the ${naming.camelPlural}");
    }
  };`,
        }),
      };

    default:
      return null;
  }
}

function useCaseList(spec) {
  const out = [];
  for (const action of spec.actions) {
    const single = generateUseCase(spec, action, { bulk: false });
    if (single) out.push({ ...single, action, bulk: false });
    if (spec.bulk && !["find", "list", "changeStatus"].includes(action)) {
      const many = generateUseCase(spec, action, { bulk: true });
      if (many) out.push({ ...many, action, bulk: true });
    }
  }
  return out;
}

/** The barrel that injects dependencies into every use case. */
function generateUseCaseIndex(spec) {
  const { naming } = spec;
  const S = naming.singular;
  const c = naming.camelSingular;
  const policy = `assertCanAccess${S}`;
  assertParentResolves(spec);
  const cases = useCaseList(spec);

  // Whatever the derived reference files can actually do is injected here,
  // and only that: a module with no relations gets the barrel it had.
  const refs = hasReferenceChecks(spec);
  const guards = hasReferenceGuards(spec);
  const bulkCreate = refs && cases.some((uc) => uc.action === "create" && uc.bulk);
  const refImports = [
    ...(refs
      ? [
          `const { resolveReferences${
            bulkCreate ? ", resolveReferencesMany" : ""
          } } = require("../_generated/references");`,
        ]
      : []),
    ...(guards ? ['const { assertNotReferenced } = require("../_generated/referencedBy");'] : []),
  ];
  const refDeps = [
    ...(refs ? ["resolveReferences", ...(bulkCreate ? ["resolveReferencesMany"] : [])] : []),
    ...(guards ? ["assertNotReferenced"] : []),
  ];

  const composed = [];
  const lines = [];

  for (const uc of cases) {
    const isDerived = uc.bulk && uc.action !== "create";
    // A derived bulk case wraps its single-record case, named from the action
    // (string replacement broke when the plural does not contain the singular).
    const deps = isDerived
      ? `{ ${uc.action}${naming.singular}, handleServiceError }`
      : uc.action === "find" || uc.action === "list"
        ? `{ ${c}Repository, ${policy}, enforcePolicy, handleServiceError }`
        : `baseDeps`;

    lines.push(
      `const ${uc.export} = require("./${uc.file.replace(/\.js$/, "")}")(${deps});`
    );
    composed.push(uc.export);
  }

  return `const {
  eventsHandler,
  makeEvent,
  enforcePolicy,
  handleServiceError,
} = require("${spec.corePath || '../../../core'}");
const { ${c}Repository } = require("../repositories");
const { make${S} } = require("../entities");
const { ${S}Events } = require("../events");
const { ${policy} } = require("../policies");${refImports.length ? `\n${refImports.join("\n")}` : ""}

/**
 * Use-case composition (§9). Dependencies are injected here so each use case
 * stays a pure function of what it is given and can be tested in isolation.
 */
const baseDeps = {
  ${c}Repository,
  make${S},
  eventsHandler,
  ${S}Events,
  makeEvent,
  ${policy},
  enforcePolicy,
  handleServiceError,${refDeps.length ? `\n${refDeps.map((d) => `  ${d},`).join("\n")}` : ""}
};

${lines.join("\n")}

const ${c}Services = Object.freeze({
${composed.map((n) => `  ${n},`).join("\n")}
});

module.exports = { ${c}Services };
`;
}

module.exports = { generateUseCase, generateUseCaseIndex, useCaseList };
