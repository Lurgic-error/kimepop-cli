const advanced = require("../utils/advancedFields");
const { FIELD_TYPES } = require("../utils/spec");
const { routePathOf } = require("../utils/modulePaths");
const { actionRoutePath } = require("../templates/core/utils/actionRoutes");
const { MAX_IDS, MAX_Q, SEARCH_LIMIT } = require("../templates/core/utils/lookupLimits");
const { lookupAction } = require("../utils/customActions");
const { controllerList } = require("./controllers");
const { stringifyForSwaggerComment } = require("../utils/swaggerComment");
const { reviewActions, usesDelegation } = require("../utils/reviewProtection");

/** Emits the module's OpenAPI document (§22.1–§22.5) from the spec. */

const article = (word) => (/^[aeiou]/i.test(word) ? "an" : "a");

function fieldSchema(field, spec = null) {
  const base = { ...FIELD_TYPES[field.type].openapi, ...advanced.describe(field) };

  if (field.type === "object") {
    base.additionalProperties = false;
    base.properties = Object.fromEntries(field.children.map(c => [c.name, fieldSchema(c, spec)]));
    const required = field.children.filter(c => c.required).map(c => c.name);
    if (required.length) base.required = required;
  }
  if (field.type === "enum") base.enum = field.values;
  // design §3 — a ref holds another module's id, so it is documented as the
  // string it is, plus the extension a client needs to resolve it: the target
  // module, whose `GET /lookup` turns the id into a label.
  if (field.type === "ref") {
    const target = field.target || field.to;
    if (target) base["x-kimepop-ref"] = target;
    const naming = spec && spec.refTargets && spec.refTargets[target]
      ? spec.refTargets[target].naming
      : null;
    if (naming) {
      base.description = `${naming.idField} of ${article(naming.camelSingular)} ${naming.camelSingular}`;
    }
  }
  if (field.description) base.description = field.description;
  if (field.minLength !== undefined) base.minLength = field.minLength;
  if (field.maxLength !== undefined) base.maxLength = field.maxLength;
  if (field.min !== undefined) base.minimum = field.min;
  if (field.max !== undefined) base.maximum = field.max;
  // §22.1/§13 — OpenAPI has a purpose-built keyword for exactly this shape:
  // accepted in a request, never returned in a response. inputOnly fields
  // only ever appear in createProperties (persistedFields and
  // updatableFields both exclude them), so this only ever surfaces on
  // Create<S>Request.
  // A ref's value is an opaque id — a uuid nobody would type — so an example
  // would only mislead. The target module and `GET /lookup` are the guidance.
  const documentsExample = !field.classification && !field.visibleWhen && !advanced.protectedTypes.includes(field.type) && !base.$ref && field.type !== "ref";
  // An array field's example is the list it holds or one item of it. A list
  // is an example of the array — on the items it would be an array offered as
  // an example of a string.
  const listExample = field.array && Array.isArray(field.example);
  if (documentsExample && !listExample) base.example = field.example;

  const schema = field.array ? { type: "array", items: base } : base;
  if (documentsExample && listExample) schema.example = field.example;

  // §22.1/§13 — OpenAPI has a purpose-built keyword for exactly this shape:
  // accepted in a request, never returned in a response. inputOnly fields
  // only ever appear in createProperties (persistedFields and
  // updatableFields both exclude them), so this only ever surfaces on
  // Create<S>Request.
  //
  // design §3 — a copy field is filled from its target by the server and is
  // never accepted from a client (it is `internal`, so it is already absent
  // from every request schema); `readOnly` says so where a reader will look.
  //
  // Both go on the schema the field actually is, not on an array's items: an
  // array of read-only strings is still a writable array, which is the
  // opposite of what a copied list means.
  if (field.inputOnly || field.classification) schema.writeOnly = true;
  if (field.copyOf) schema.readOnly = true;

  return schema;
}

function block(lines) {
  return ["/**", " * @swagger", ...lines.map((l) => ` * ${l}`.trimEnd()), " */"].join(
    "\n"
  );
}

// design §3 — a custom action's key (e.g. "cancelInvoice") names its request
// schema capitalised ("CancelInvoiceRequest"), matching the Create/Update
// schema naming already used for the standard actions.
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

function actionRequestSchema(action, spec) {
  const properties = Object.fromEntries(
    action.input.map((f) => [f.name, fieldSchema(f, spec)])
  );
  const required = action.input.filter((f) => f.required).map((f) => f.name);
  return { type: "object", ...(required.length ? { required } : {}), properties };
}

function reviewerCommandSchema(status, destinations, policy) {
  const version = { type: "integer", minimum: 1 };
  return {
    oneOf: [
      {
        title: "Change status or cast one vote",
        description: "Use the current record version. A vote on a routed step requires an active assignment and the original reviewer permissions.",
        ...status, additionalProperties: false, required: ["status", "version"],
        properties: { ...status.properties, version },
      },
      {
        title: "Route a review",
        description: usesDelegation(policy)
          ? "A qualified reviewer requests a vote. On steps with delegation, only the holder can delegate to the pending applicant or reclaim the vote. A separate coordinator with workflow:assign must approve a delegation and can revoke it. The applicant needs their own permissions. Use a non-sensitive case reference. No vote is recorded."
          : "A qualified reviewer requests a vote. A separate coordinator needs workflow:assign for the other actions. Use a non-sensitive case reference. No vote is recorded.",
        type: "object", additionalProperties: false, required: ["reviewTask", "reason", "version"],
        properties: {
          reviewTask: {
            type: "object", additionalProperties: false, required: ["action", "to"],
            properties: {
              action: { type: "string", enum: reviewActions(policy) },
              to: { type: "string", enum: destinations },
            },
          },
          reason: { type: "string", pattern: "^[a-zA-Z0-9][a-zA-Z0-9_./-]{2,79}$", example: "Case.47" },
          version: { ...version },
        },
      },
    ],
  };
}

function generateSwagger(spec) {
  const {
    naming,
    persistedFields,
    settableFields,
    updatableFields,
    queryableFields,
    statuses,
    actions,
    customActions,
    permissions,
    bulk,
  } = spec;
  // The fields whose values label a record in `GET /lookup`; normalizeSpec
  // always resolves one (the id field when nothing else fits).
  const display = spec.display && spec.display.length ? spec.display : [naming.idField];
  const routePath = routePathOf(spec);
  const reviewTargets = [...new Set((spec.workflowPolicy?.guards || []).filter(g => g.claimMinutes).map(g => g.to))];
  const S = naming.singular;
  const P = naming.plural;
  const tag = spec.domain
    ? `${spec.domain.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/^./, (c) => c.toUpperCase())} - ${P}`
    : P;

  // operationId is the controller key the route is bound to — taken from
  // controllerList so the name is derived in one place.
  const controllers = controllerList(spec);
  const operationId = (action, isBulk = false) => {
    const controller = controllers.find((c) => c.action === action && c.bulk === isBulk);
    return `    operationId: ${controller.export}`;
  };

  // §7 — the read model only documents what is actually persisted.
  // `inputOnly` fields (accepted on create, never stored) must not appear
  // here, or the response schema would promise a field the API never
  // returns.
  const readProperties_ = Object.fromEntries(
    persistedFields.filter(f => !f.classification && !f.visibleWhen && !advanced.protectedTypes.includes(f.type)).map((f) => [f.name, fieldSchema(f, spec)])
  );
  // §13 — internal fields are readable but never settable, so they must not
  // be documented as request-body properties or as list query filters either
  // (§22.5 — the request schema must match the validator, and the validator
  // silently drops a filter on an internal field).
  //
  // Create<S>Request and Update<S>Request are no longer the same shape:
  // `inputOnly` fields are settable only on create (they are validated but
  // never persisted), so they belong in the create request body and nowhere
  // else — accepting one on update would document an API that silently
  // discards what it just accepted. Both lists are derived once in
  // utils/spec.js#normalizeSpec so every generator agrees.
  const createWritable = settableFields;
  const updateWritable = updatableFields;
  const createProperties = Object.fromEntries(
    createWritable.map((f) => [f.name, fieldSchema(f, spec)])
  );
  const updateProperties = Object.fromEntries(
    updateWritable.map((f) => [f.name, fieldSchema(f, spec)])
  );
  const required = createWritable.filter((f) => f.required && f.default === undefined && !f.dynamicDefault).map((f) => f.name);

  const readProperties = {
    [naming.idField]: { type: "string", example: "3f1c8b0e-9d2a-4f7e-8c11-2b6a5d4e7c90" },
    ...readProperties_,
    ...(statuses ? { status: { type: "string", enum: statuses } } : {}),
    isArchived: { type: "boolean", example: false },
    version: { type: "integer", example: 1 },
    createdAt: { type: "string", format: "date-time" },
    lastModifiedAt: { type: "string", format: "date-time" },
    createdBy: { $ref: "#/components/schemas/ActorSnapshot" },
    lastModifiedBy: { $ref: "#/components/schemas/ActorSnapshot" },
  };

  const { tracked } = require("../templates/core/utils/numbering");
  const numberStates = Object.fromEntries(persistedFields.filter(f => tracked(f.numbering)).map(f =>
    [f.name, { type:"string", readOnly:true, enum:[
      ...(f.numbering.reserveUntil ? ["reserved"] : []), "issued", ...(f.numbering.voidOn ? ["void"] : [])
    ] }]));
  if (Object.keys(numberStates).length) {
    readProperties.metadata = { type:"object", readOnly:true, properties:{
      numberStates:{type:"object",readOnly:true,properties:numberStates},
    } };
  }

  const sections = [];

  /* ---------- schemas ---------- */

  const schemas = {
    [S]: { type: "object", properties: readProperties },
    [`Create${S}Request`]: {
      type: "object",
      ...(required.length ? { required } : {}),
      properties: createProperties,
    },
    [`Update${S}Request`]: { type: "object", properties: updateProperties },
  };

  if (actions.includes("archive")) {
    schemas[`Archive${S}Request`] = {
      type: "object",
      required: ["reason"],
      properties: {
        reason: { type: "string", example: "Superseded by a newer record." },
      },
    };
    if (spec.softDelete) {
      schemas[`Archive${S}Request`] = { oneOf: [
        { ...schemas[`Archive${S}Request`], not: { required: ["trashReason"] } },
        {
          type: "object", title: "Move to trash", additionalProperties: false,
          required: ["trashReason", "version"],
          properties: {trashReason: {type:"string",minLength:1}, version: {type:"integer",minimum:1}},
        },
      ] };
    }
  }

  // §15.5 — validateDelete<S> refuses a hard delete without a reason.
  if (actions.includes("delete")) {
    schemas[`Delete${S}Request`] = {
      type: "object",
      required: ["reason"],
      properties: {
        reason: { type: "string", example: "Created in error; no audit value." },
      },
    };
  }

  // §6.4 — only statuses a client may request directly: managed statuses are
  // set by use cases, and archived by the archive route (validateChange<S>Status).
  if (actions.includes("changeStatus")) {
    const requestable = statuses.filter(
      (s) =>
        !spec.managedStatuses.includes(s) &&
        !(s === "archived" && actions.includes("archive"))
    );
    const statusRequest = {
      type: "object",
      required: ["status"],
      properties: {
        status: { type: "string", enum: requestable },
        reason: { type: "string", example: "Work signed off." },
      },
    };
    const decisions = (spec.workflowPolicy?.guards || []).filter(g => g.decision)
      .map(({ from, to, decision, auditEvent }) => ({ from, to, decision, ...(auditEvent && { auditEvent }) }));
    if (decisions.length) {
      statusRequest.description = "For a named decision, send the destination status, the current record version and a non-sensitive case reference as reason. Withdrawal and resubmission require the creator. Rejection, cancellation and reopening require an independent person.";
      statusRequest["x-kimepop-decisions"] = decisions;
      if (decisions.some(g => g.decision === "compensate"))
        statusRequest.description += " Three different reviewers perform a step, report a confirmed failure and compensate the local status. Each action checks the current receipt. Remote transactions are outside this workflow.";
      statusRequest.properties.version = { type: "integer", minimum: 1 };
      statusRequest.properties.reason.example = "Case.47";
    }
    schemas[`Change${S}StatusRequest`] = reviewTargets.length
      ? reviewerCommandSchema(statusRequest, reviewTargets, spec.workflowPolicy)
      : statusRequest;
  }

  // design §3 — a query action takes its input as query parameters, never a
  // body, so it gets no request schema; a record or collection action with
  // input gets one, named after its (possibly overridden) key.
  for (const action of customActions) {
    if (action.target !== "query" && action.input.length) {
      schemas[`${capitalize(action.key)}Request`] = actionRequestSchema(action, spec);
    }
  }

  // design §2/§3 — the built-in `GET /lookup` every module with a read
  // permission carries. The item schema is per module (`<S>LookupItem`) with
  // `title: LookupItem`: swagger-jsdoc merges every module's components into
  // one document, so a single shared `LookupItem` key would let one module's
  // status enum overwrite another's.
  const lookup = lookupAction(spec);
  if (lookup) {
    schemas[`${S}LookupItem`] = {
      title: "LookupItem",
      type: "object",
      properties: {
        id: { type: "string", example: "3f1c8b0e-9d2a-4f7e-8c11-2b6a5d4e7c90" },
        label: { type: "string", description: `Joined ${display.join(", ")}` },
        ...(statuses ? { status: { type: "string", enum: statuses } } : {}),
        isArchived: { type: "boolean", example: false },
      },
    };
  }

  // JSON is valid YAML, so the schema map is emitted verbatim and
  // swagger-jsdoc parses it without a YAML serialiser in the loop.
  sections.push(
    block(stringifyForSwaggerComment({ components: { schemas } }, 2).split("\n"))
  );

  const errorRefs = (codes) =>
    codes.map((c) => `      ${c}: { $ref: '#/components/responses/${
      { 400: "ValidationError", 401: "AuthenticationError", 403: "AuthorizationError", 404: "NotFoundError", 409: "ConflictError", 422: "BusinessRuleError" }[c]
    }' }`);

  const listResponse = [
    "      200:",
    "        description: Paginated result",
    "        content:",
    "          application/json:",
    "            schema:",
    "              allOf:",
    "                - $ref: '#/components/schemas/ResponseEnvelope'",
    "                - type: object",
    "                  properties:",
    "                    data:",
    "                      type: array",
    `                      items: { $ref: '#/components/schemas/${S}' }`,
    "                    meta: { $ref: '#/components/schemas/PaginationMeta' }",
  ];

  const singleResponse = (code, description) => [
    `      ${code}:`,
    `        description: ${description}`,
    "        content:",
    "          application/json:",
    "            schema:",
    "              allOf:",
    "                - $ref: '#/components/schemas/ResponseEnvelope'",
    "                - type: object",
    `                  properties:`,
    `                    data: { $ref: '#/components/schemas/${S}' }`,
  ];

  /* ---------- collection path ---------- */

  const collection = [`/api/v1/${routePath}:`];
  const relationMetadata = spec.relations ? [`    x-kimepop-relations: ${JSON.stringify(spec.relations)}`] : [];
  const expand = spec.relations ? [
    `      - { in: query, name: expand, schema: { type: string }, description: 'Comma-separated names from ${Object.keys(spec.relations).join(", ")}. Each requires target read access.' }`,
  ] : [];

  if (actions.includes("list")) {
    collection.push(
      "  get:",
      `    summary: List ${naming.camelPlural}`,
      operationId("list"),
      ...relationMetadata,
      `    description: Returns a paginated, archive-filtered list. Requires ${permissions.read}.`,
      `    tags: [${tag}]`,
      "    security: [{ bearerAuth: [] }]",
      "    parameters:",
      ...expand,
      "      - { in: query, name: page, schema: { type: integer, minimum: 1, default: 1 } }",
      "      - { in: query, name: limit, schema: { type: integer, minimum: 1, maximum: 100, default: 25 } }",
      "      - { in: query, name: sort, schema: { type: string, default: '-createdAt' } }",
      "      - { in: query, name: includeArchived, schema: { type: boolean, default: false } }",
      ...queryableFields
        .filter((f) => f.filterable)
        .map(
          (f) =>
            `      - { in: query, name: ${f.name}, schema: ${JSON.stringify(
              f.type === "enum" ? { type: "string", enum: f.values } : { type: "string" }
            )} }`
        ),
      ...(statuses
        ? [
            `      - { in: query, name: status, schema: { type: string, enum: ${JSON.stringify(statuses)} } }`,
          ]
        : []),
      "    responses:",
      ...listResponse,
      ...errorRefs([400, 401, 403])
    );
  }

  const replay = spec.idempotencySeconds ? [
    "      - { in: header, name: Idempotency-Key, description: 'Reuse this key for an identical request while the result is current and readable.', schema: { type: string, minLength: 1, maxLength: 200 } }",
    `    x-replay-seconds: ${spec.idempotencySeconds}`,
  ] : [];
  if (actions.includes("create")) {
    collection.push(
      "  post:",
      `    summary: Create ${article(naming.camelSingular)} ${naming.camelSingular}`,
      operationId("create"),
      `    description: Creates a record and publishes the CREATED domain event. Requires ${permissions.create}.`,
      `    tags: [${tag}]`,
      "    security: [{ bearerAuth: [] }]",
      ...(replay.length ? ["    parameters:", ...replay] : []),
      "    requestBody:",
      "      required: true",
      "      content:",
      "        application/json:",
      `          schema: { $ref: '#/components/schemas/Create${S}Request' }`,
      "    responses:",
      ...singleResponse(201, `${S} created`),
      ...errorRefs([400, 401, 403, 409])
    );
  }

  if (collection.length > 1) sections.push(block(collection));

  /* ---------- lookup path (design §2) ---------- */

  if (lookup) {
    sections.push(
      block([
        `/api/v1/${routePath}${actionRoutePath(lookup, `{${naming.idField}}`)}:`,
        "  get:",
        `    summary: Look ${naming.camelPlural} up by id or label`,
        `    operationId: ${lookup.key}`,
        `    description: >-`,
        `      Resolves ids to labels for a picker, or prefix-searches the first`,
        `      display field (\`${display[0]}\`). Exactly one of \`ids\` or \`q\` is`,
        `      required. Records the caller may not access are omitted rather than`,
        `      refused. Requires ${lookup.permission}.`,
        `    tags: [${tag}]`,
        "    security: [{ bearerAuth: [] }]",
        "    parameters:",
        `      - { in: query, name: ids, schema: { type: string }, description: '1 to ${MAX_IDS} comma-separated ids; archived records included' }`,
        `      - { in: query, name: q, schema: { type: string, minLength: 1, maxLength: ${MAX_Q} }, description: 'Case-insensitive prefix of the first display field (\`${display[0]}\`); non-archived only, at most ${SEARCH_LIMIT} results' }`,
        "    responses:",
        "      200:",
        "        description: Matching records",
        "        content:",
        "          application/json:",
        "            schema:",
        "              allOf:",
        "                - $ref: '#/components/schemas/ResponseEnvelope'",
        "                - type: object",
        "                  properties:",
        "                    data:",
        "                      type: array",
        `                      items: { $ref: '#/components/schemas/${S}LookupItem' }`,
        ...errorRefs([400, 401, 403]),
      ])
    );
  }

  /* ---------- item path ---------- */

  const item = [`/api/v1/${routePath}/{${naming.idField}}:`];
  const idParam = [
    "    parameters:",
    `      - { in: path, name: ${naming.idField}, required: true, schema: { type: string } }`,
  ];

  if (actions.includes("find")) {
    item.push(
      "  get:",
      `    summary: Get one ${naming.camelSingular}`,
      operationId("find"),
      ...relationMetadata,
      `    description: Requires ${permissions.read}.`,
      `    tags: [${tag}]`,
      "    security: [{ bearerAuth: [] }]",
      ...idParam,
      ...expand,
      "    responses:",
      ...singleResponse(200, `${S} found`),
      ...errorRefs(spec.relations ? [400, 401, 403, 404] : [401, 403, 404])
    );
  }

  if (actions.includes("update")) {
    item.push(
      "  patch:",
      `    summary: Update ${article(naming.camelSingular)} ${naming.camelSingular}`,
      operationId("update"),
      `    description: Partial update. Rejected when the record is archived. Requires ${permissions.update}.`,
      `    tags: [${tag}]`,
      "    security: [{ bearerAuth: [] }]",
      ...idParam,
      ...replay,
      "    requestBody:",
      "      required: true",
      "      content:",
      "        application/json:",
      `          schema: { $ref: '#/components/schemas/Update${S}Request' }`,
      "    responses:",
      ...singleResponse(200, `${S} updated`),
      ...errorRefs([400, 401, 403, 404, 409])
    );
  }

  if (actions.includes("delete")) {
    item.push(
      "  delete:",
      `    summary: Permanently delete ${article(naming.camelSingular)} ${naming.camelSingular}`,
      operationId("delete"),
      `    description: Restricted (§15.5) — prefer archiving. Requires ${permissions.delete}.`,
      `    tags: [${tag}]`,
      "    security: [{ bearerAuth: [] }]",
      ...idParam,
      "    requestBody:",
      "      required: true",
      "      content:",
      "        application/json:",
      `          schema: { $ref: '#/components/schemas/Delete${S}Request' }`,
      "    responses:",
      "      200: { description: Record permanently deleted }",
      ...errorRefs([400, 401, 403, 404])
    );
  }

  if (item.length > 1) sections.push(block(item));

  for (const lines of require("./documentSwagger")(spec, routePath, tag, errorRefs)) {
    sections.push(block(lines));
  }

  /* ---------- lifecycle paths ---------- */

  for (const [action, verb] of [
    ["archive", "Archive"],
    ["restore", "Restore"],
  ]) {
    if (!actions.includes(action)) continue;
    sections.push(
      block([
        `/api/v1/${routePath}/{${naming.idField}}/${action}:`,
        "  patch:",
        `    summary: ${verb} ${article(naming.camelSingular)} ${naming.camelSingular}`,
        operationId(action),
        `    description: ${
          action === "archive"
            ? "Soft archive; the record stays queryable via includeArchived."
            : "Returns an archived record to its initial status."
        } Requires ${permissions[action]}.`,
        `    tags: [${tag}]`,
        "    security: [{ bearerAuth: [] }]",
        ...idParam,
        ...(action === "archive"
          ? [
              "    requestBody:",
              "      required: true",
              "      content:",
              "        application/json:",
              `          schema: { $ref: '#/components/schemas/Archive${S}Request' }`,
            ]
          : []),
        "    responses:",
        ...singleResponse(200, `${S} ${action}d`),
        ...errorRefs([400, 401, 403, 404]),
      ])
    );
  }

  if (actions.includes("changeStatus")) {
    sections.push(
      block([
        `/api/v1/${routePath}/{${naming.idField}}/status:`,
        "  patch:",
        `    summary: Change the status of ${article(naming.camelSingular)} ${naming.camelSingular}`,
        operationId("changeStatus"),
        `    description: Moves the record along its status lifecycle (§6.4); the transition table, managed statuses and the archive route are enforced. Requires ${permissions.changeStatus}.`,
        `    tags: [${tag}]`,
        "    security: [{ bearerAuth: [] }]",
        ...idParam,
        "    requestBody:",
        "      required: true",
        "      content:",
        "        application/json:",
        `          schema: { $ref: '#/components/schemas/Change${S}StatusRequest' }`,
        "    responses:",
        ...singleResponse(200, reviewTargets.length ? `${S} review or status recorded` : `${S} status changed`),
        ...errorRefs([400, 401, 403, 404, 409, 422]),
      ])
    );
  }

  /* ---------- custom actions (design §3) ---------- */

  // A record action's path is never merged into the item path block above —
  // it gets its own block, one per action, like the lifecycle paths.
  for (const action of customActions) {
    const isRecord = action.target === "record";
    const isQuery = action.target === "query";
    const url = `/api/v1/${routePath}${actionRoutePath(action, `{${naming.idField}}`)}:`;

    const description = [
      action.from && action.to
        ? `Moves from ${action.from.join(", ")} to ${action.to.join(", ")}.`
        : action.to
          ? `Moves to ${action.to.join(", ")}.`
          : action.from
            ? `Requires status ${action.from.join(" or ")}.`
            : null,
      `Requires ${action.permission}${action.projection ? " and " + permissions.read : ""}.`,
    ]
      .filter(Boolean)
      .join(" ");

    const lines = [
      url,
      `  ${action.method}:`,
      `    summary: ${action.name} ${naming.camelSingular}`,
      `    operationId: ${action.key}`,
      `    description: ${description}`,
      `    tags: [${tag}]`,
      "    security: [{ bearerAuth: [] }]",
    ];

    if (isRecord) lines.push(...idParam);

    if (isQuery) {
      if (action.input.length) {
        lines.push(
          "    parameters:",
          ...action.input.map(
            (f) =>
              `      - { in: query, name: ${f.name}${
                f.required ? ", required: true" : ""
              }, schema: ${stringifyForSwaggerComment(fieldSchema(f, spec))} }`
          )
        );
      }
    } else if (action.input.length) {
      lines.push(
        "    requestBody:",
        "      required: true",
        "      content:",
        "        application/json:",
        `          schema: { $ref: '#/components/schemas/${capitalize(action.key)}Request' }`
      );
    }

    const projected = action.output ? {
      type: "object", additionalProperties: false,
      ...(action.output.some(f => f.required) ? { required: action.output.filter(f => f.required).map(f => f.name) } : {}),
      properties: Object.fromEntries(action.output.map(f => [f.name, fieldSchema(f, spec)])),
    } : action.projection && {
      type: "object", required: ["items", "truncated"],
      properties: {
        truncated: { type: "boolean" },
        items: { type: "array", maxItems: action.projection.limit, items: {
          type: "object", additionalProperties: false,
          properties: Object.fromEntries(Object.entries(action.projection.columns).map(([alias, key]) =>
            [alias, fieldSchema(spec.fields.find(f => f.name === key), spec)])),
        } },
      },
    };
    lines.push(
      "    responses:",
      "      200:",
      `        description: ${action.name} succeeded`,
      "        content:",
      "          application/json:",
      "            schema:",
      "              allOf:",
      "                - $ref: '#/components/schemas/ResponseEnvelope'",
      "                - type: object",
      "                  properties:",
      `                    data: ${isRecord ? `{ $ref: '#/components/schemas/${S}' }` : projected ? stringifyForSwaggerComment(projected) : "{}"}`,
      "                    meta: { type: object }"
    );

    const errorCodes = isRecord
      ? [400, 401, 403, 404, 409, 422]
      : isQuery
        ? [400, 401, 403, 422]
        : [400, 401, 403, 409, 422];
    lines.push(...errorRefs(errorCodes));

    sections.push(block(lines));
  }

  /* ---------- bulk ---------- */

  if (bulk) {
    const bulkBody = (schema) => [
      "    requestBody:",
      "      required: true",
      "      content:",
      "        application/json:",
      "          schema:",
      ...schema,
    ];

    const arrayResponse = (code, description) => [
      `      ${code}:`,
      `        description: ${description}`,
      "        content:",
      "          application/json:",
      "            schema:",
      "              allOf:",
      "                - $ref: '#/components/schemas/ResponseEnvelope'",
      "                - type: object",
      "                  properties:",
      "                    data:",
      "                      type: array",
      `                      items: { $ref: '#/components/schemas/${S}' }`,
    ];

    // POST /bulk and PATCH /bulk share a path; archive/restore/delete each
    // get their own so every bulk route is documented (§22.1).
    const bulkRoot = [`/api/v1/${routePath}/bulk:`];

    if (actions.includes("create")) {
      bulkRoot.push(
        "  post:",
        `    summary: Bulk create ${naming.camelPlural}`,
      operationId("create", true),
        `    description: Up to 100 records per request. Requires ${permissions.create}.`,
        `    tags: [${tag}]`,
        "    security: [{ bearerAuth: [] }]",
        ...bulkBody([
          "            type: object",
          "            required: [items]",
          "            properties:",
          "              items:",
          "                type: array",
          "                maxItems: 100",
          `                items: { $ref: '#/components/schemas/Create${S}Request' }`,
        ]),
        "    responses:",
        ...arrayResponse(201, `${P} created`),
        ...errorRefs([400, 401, 403])
      );
    }

    if (actions.includes("update")) {
      bulkRoot.push(
        "  patch:",
        `    summary: Bulk update ${naming.camelPlural}`,
      operationId("update", true),
        `    description: Each item must carry its ${naming.idField}. Requires ${permissions.update}.`,
        `    tags: [${tag}]`,
        "    security: [{ bearerAuth: [] }]",
        ...bulkBody([
          "            type: object",
          "            required: [items]",
          "            properties:",
          "              items:",
          "                type: array",
          "                items:",
          "                  allOf:",
          `                    - $ref: '#/components/schemas/Update${S}Request'`,
          "                    - type: object",
          `                      required: [${naming.idField}]`,
          "                      properties:",
          `                        ${naming.idField}: { type: string }`,
        ]),
        "    responses:",
        ...arrayResponse(200, `${P} updated`),
        ...errorRefs([400, 401, 403, 404])
      );
    }

    if (actions.includes("delete")) {
      bulkRoot.push(
        "  delete:",
        `    summary: Bulk permanent delete`,
      operationId("delete", true),
        `    description: Restricted (§15.5). Requires ${permissions.delete}.`,
        `    tags: [${tag}]`,
        "    security: [{ bearerAuth: [] }]",
        ...bulkBody([
          "            type: object",
          "            required: [ids, reason]",
          "            properties:",
          "              ids: { type: array, items: { type: string } }",
          "              reason: { type: string }",
        ]),
        "    responses:",
        "      200: { description: Records permanently deleted }",
        ...errorRefs([400, 401, 403])
      );
    }

    if (bulkRoot.length > 1) sections.push(block(bulkRoot));

    for (const [action, verb] of [
      ["archive", "Archive"],
      ["restore", "Restore"],
    ]) {
      if (!actions.includes(action)) continue;
      sections.push(
        block([
          `/api/v1/${routePath}/bulk/${action}:`,
          "  patch:",
          `    summary: Bulk ${action} ${naming.camelPlural}`,
          operationId(action, true),
          `    description: Requires ${permissions[action]}.`,
          `    tags: [${tag}]`,
          "    security: [{ bearerAuth: [] }]",
          ...bulkBody([
            "            type: object",
            `            required: [ids${action === "archive" ? ", reason" : ""}]`,
            "            properties:",
            "              ids: { type: array, items: { type: string } }",
            ...(action === "archive" ? ["              reason: { type: string }"] : []),
          ]),
          "    responses:",
          ...arrayResponse(200, `${P} ${action}d`),
          ...errorRefs([400, 401, 403]),
        ])
      );
    }
  }

  return `${block([
    "tags:",
    `  - name: ${tag}`,
    // The one free-text spec value written into YAML by hand rather than as
    // part of the JSON schema block, so it is quoted like the rest.
    `    description: ${stringifyForSwaggerComment(spec.description)}`,
  ])}

${sections.join("\n\n")}

// This file exists only to carry @swagger annotations; swagger-jsdoc reads
// them from the comments above. It is derived from the module spec.
module.exports = {};
`;
}

module.exports = { generateSwagger };
