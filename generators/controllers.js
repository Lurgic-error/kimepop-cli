/**
 * Emits one controller per action (§10). Controllers map HTTP to a single
 * use case and back — no business logic, no repository access, no events.
 * Authored files: generated once, then yours.
 */

const { usesClaims } = require("../utils/reviewProtection");
const ok = (spec, message, extra = "") => `      return {
        statusCode: 200,
        body: {
          success: true,
          message: ${JSON.stringify(message)},
          data: result,${extra}
        },
      };`;

function file(spec, { name, summary, params, body }) {
  const { naming } = spec;
  return `/**
 * ${summary}
 *
 * Generated once from ${naming.camelSingular}.spec.js and then yours to edit.
 */
module.exports = function build${name[0].toUpperCase()}${name.slice(1)}Controller({
  ${naming.camelSingular}Services,
  validate,
  handleControllerError,
}) {
  return async function ${name}(httpRequest) {
    try {
${body}
    } catch (error) {
      return handleControllerError(error, {
        log: httpRequest.log,
        correlationId: httpRequest.correlationId,
      });
    }
  };
};
`;
}

function generateController(spec, action, { bulk = false } = {}) {
  const { naming } = spec;
  const claims = usesClaims(spec.workflowPolicy);
  const S = naming.singular;
  const P = naming.plural;
  const c = naming.camelSingular;
  const svc = `${c}Services`;
  const id = naming.idField;
  const lower = naming.camelSingular;
  const lowerPlural = naming.camelPlural;

  const actorLine = `      const actor = httpRequest.user;`;
  const ctx = `        correlationId: httpRequest.correlationId,`;

  switch (`${action}:${bulk}`) {
    case "find:false":
      return {
        file: `find${S}.js`,
        export: `find${S}`,
        validator: `validateFind${S}`,
        source: file(spec, {
          name: `find${S}`,
          summary: `GET one ${lower}.`,
          body: `      const input = validate(httpRequest.params);
      const result = await ${svc}.find${S}({ ...input, actor: httpRequest.user });
${ok(spec, `${S} retrieved successfully.`)}`,
        }),
      };

    case "list:false":
      return {
        file: `list${P}.js`,
        export: `list${P}`,
        validator: `validateList${P}`,
        source: file(spec, {
          name: `list${P}`,
          summary: `GET a paginated list of ${lowerPlural}.`,
          body: `      const query = validate(httpRequest.query);
      const { data, meta } = await ${svc}.list${P}({ ...query, actor: httpRequest.user });
      return {
        statusCode: 200,
        body: {
          success: true,
          message: ${JSON.stringify(`${P} retrieved successfully.`)},
          data,
          meta,
        },
      };`,
        }),
      };

    case "create:false":
      return {
        file: `create${S}.js`,
        export: `create${S}`,
        validator: `validateCreate${S}`,
        source: file(spec, {
          name: `create${S}`,
          summary: `POST a new ${lower}.`,
          body: `${actorLine}
      const data = validate({
        ...httpRequest.body,
        ...(httpRequest.files ? { attachments: httpRequest.files } : {}),
      });

      const result = await ${svc}.create${S}({
        actor,
        data,
${ctx}
      });

      return {
        statusCode: 201,
        body: {
          success: true,
          message: ${JSON.stringify(`${S} created successfully.`)},
          data: result,
        },
      };`,
        }),
      };

    case "create:true":
      return {
        file: `create${P}.js`,
        export: `create${P}`,
        validator: `validateCreate${P}`,
        source: file(spec, {
          name: `create${P}`,
          summary: `POST many ${lowerPlural} in one request.`,
          body: `${actorLine}
      const { items } = validate(httpRequest.body);

      const result = await ${svc}.create${P}({ actor, items,
${ctx}
      });

      return {
        statusCode: 201,
        body: {
          success: true,
          message: ${JSON.stringify(`${P} created successfully.`)},
          data: result,
          meta: { count: result.length },
        },
      };`,
        }),
      };

    case "update:false":
      return {
        file: `update${S}.js`,
        export: `update${S}`,
        validator: `validateUpdate${S}`,
        source: file(spec, {
          name: `update${S}`,
          summary: `PATCH a ${lower}.`,
          body: `${actorLine}
      const { ${id}, ...changes } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await ${svc}.update${S}({
        ${id},
        actor,
        changes,
${ctx}
      });

${ok(spec, `${S} updated successfully.`)}`,
        }),
      };

    case "update:true":
      return {
        file: `update${P}.js`,
        export: `update${P}`,
        validator: `validateUpdate${P}`,
        source: file(spec, {
          name: `update${P}`,
          summary: `PATCH many ${lowerPlural}.`,
          body: `${actorLine}
      const { items } = validate(httpRequest.body);

      const result = await ${svc}.update${P}({ actor, items,
${ctx}
      });

${ok(spec, `${P} updated successfully.`, "\n          meta: { count: result.length },")}`,
        }),
      };

    case "archive:false":
      return {
        file: `archive${S}.js`,
        export: `archive${S}`,
        validator: `validateArchive${S}`,
        source: file(spec, {
          name: `archive${S}`,
          summary: `PATCH — archive a ${lower}.`,
          body: `${actorLine}
      const { ${id}, reason } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await ${svc}.archive${S}({
        ${id},
        actor,
        reason,
${ctx}
      });

${ok(spec, `${S} archived successfully.`)}`,
        }),
      };

    case "archive:true":
      return {
        file: `archive${P}.js`,
        export: `archive${P}`,
        validator: `validateArchive${P}`,
        source: file(spec, {
          name: `archive${P}`,
          summary: `PATCH — archive many ${lowerPlural}.`,
          body: `${actorLine}
      const { ids, reason } = validate(httpRequest.body);

      const result = await ${svc}.archive${P}({ ids, actor, reason,
${ctx}
      });

${ok(spec, `${P} archived successfully.`, "\n          meta: { count: result.length },")}`,
        }),
      };

    case "restore:false":
      return {
        file: `restore${S}.js`,
        export: `restore${S}`,
        validator: `validateRestore${S}`,
        source: file(spec, {
          name: `restore${S}`,
          summary: `PATCH — restore an archived ${lower}.`,
          body: `${actorLine}
      const { ${id} } = validate(httpRequest.params);

      const result = await ${svc}.restore${S}({ ${id}, actor,
${ctx}
      });

${ok(spec, `${S} restored successfully.`)}`,
        }),
      };

    case "restore:true":
      return {
        file: `restore${P}.js`,
        export: `restore${P}`,
        validator: `validateRestore${P}`,
        source: file(spec, {
          name: `restore${P}`,
          summary: `PATCH — restore many archived ${lowerPlural}.`,
          body: `${actorLine}
      const { ids } = validate(httpRequest.body);

      const result = await ${svc}.restore${P}({ ids, actor,
${ctx}
      });

${ok(spec, `${P} restored successfully.`, "\n          meta: { count: result.length },")}`,
        }),
      };

    case "changeStatus:false":
      return {
        file: `change${S}Status.js`,
        export: `change${S}Status`,
        validator: `validateChange${S}Status`,
        source: file(spec, {
          name: `change${S}Status`,
          summary: `PATCH — move a ${lower} to another status.`,
          body: `${actorLine}
      const { ${id}, status, reason${claims ? ", reviewTask, claimVersion" : ""} } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ${claims ? `${id}: httpRequest.params.${id}` : "...httpRequest.params"},
      });

      const result = await ${svc}.change${S}Status({
        ${id},
        actor,
        status,${claims ? "\n        reviewTask, claimVersion," : ""}
        reason,
${ctx}
      });

${ok(spec, claims ? "Review action recorded." : `${S} status changed successfully.`)}`,
        }),
      };

    case "delete:false":
      return {
        file: `delete${S}.js`,
        export: `delete${S}`,
        validator: `validateDelete${S}`,
        source: file(spec, {
          name: `delete${S}`,
          summary: `DELETE a ${lower} permanently. Restricted (§15.5).`,
          body: `${actorLine}
      const { ${id}, reason } = validate({
        ...httpRequest.body,
        // The URL names the record; a body field of the same name cannot redirect the call.
        ...httpRequest.params,
      });

      const result = await ${svc}.delete${S}({ ${id}, actor, reason,
${ctx}
      });

${ok(spec, `${S} permanently deleted.`)}`,
        }),
      };

    case "delete:true":
      return {
        file: `delete${P}.js`,
        export: `delete${P}`,
        validator: `validateDelete${P}`,
        source: file(spec, {
          name: `delete${P}`,
          summary: `DELETE many ${lowerPlural} permanently. Restricted (§15.5).`,
          body: `${actorLine}
      const { ids, reason } = validate(httpRequest.body);

      const result = await ${svc}.delete${P}({ ids, actor, reason,
${ctx}
      });

${ok(spec, `${P} permanently deleted.`)}`,
        }),
      };

    default:
      return null;
  }
}

/**
 * Every controller the spec produces, each tagged with the `action` and
 * `bulk` flag it serves. The export names are the controller keys routes are
 * built from and the OpenAPI operationIds, so other generators look them up
 * here rather than re-deriving the names.
 */
function controllerList(spec) {
  const out = [];
  for (const action of spec.actions) {
    const single = generateController(spec, action, { bulk: false });
    if (single) out.push({ ...single, action, bulk: false });
    if (spec.bulk && !["find", "list", "changeStatus"].includes(action)) {
      const many = generateController(spec, action, { bulk: true });
      if (many) out.push({ ...many, action, bulk: true });
    }
  }
  return out;
}

function generateControllerIndex(spec) {
  const { naming } = spec;
  const c = naming.camelSingular;
  const controllers = controllerList(spec);

  return `const { handleControllerError } = require("${spec.corePath || '../../../core'}");
const { ${c}Services } = require("../use-cases");
const validators = require("../validators");

/**
 * Controller composition (§10). Each controller gets one use case and one
 * validator — nothing else, so a controller cannot reach past its layer.
 */
const ${c}Controllers = Object.freeze({
${controllers
  .map(
    (ctrl) => `  ${ctrl.export}: require("./${ctrl.file.replace(/\.js$/, "")}")({
    ${c}Services,
    validate: validators.${ctrl.validator},
    handleControllerError,
  }),`
  )
  .join("\n")}
});

module.exports = { ${c}Controllers };
`;
}

module.exports = { generateController, generateControllerIndex, controllerList };
