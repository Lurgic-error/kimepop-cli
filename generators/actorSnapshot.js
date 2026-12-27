const { CORE_ACTOR_FIELDS, CORE_ACTOR_FIELD_DEFS } = require("../utils/projectConfig");
const { generatedBanner } = require("../utils/fs");
const { stringifyForSwaggerComment } = require("../utils/swaggerComment");

/**
 * Emits the project's actor snapshot shape.
 *
 * The data module is deliberately dependency-free so both halves of core can
 * read it: `utils/actorSnapshot.js` builds the reducer from it and must not
 * import mongoose (§3.3), while `schemas/actorSnapshot.schema.js` builds the
 * sub-schema from it and does.
 *
 * Unlike every other file this generator writes, `applyProjectConfig` does
 * not prepend a banner to this one — it lives under `src/core/`, reads like
 * hand-written framework source, and is the file most likely to be edited
 * directly. The banner is baked into the template string here so the emitted
 * file and the checked-in `templates/core/_generated/actorSnapshot.js`
 * default (which must byte-match `generateActorSnapshotData([])`) carry it
 * identically.
 */
function generateActorSnapshotData(fields = []) {
  const declared = fields
    .map(
      (f) =>
        `  ${f.name}: { type: ${JSON.stringify(f.mongooseType)}, index: ${f.index}, example: ${JSON.stringify(
          f.example
        )} },`
    )
    .join("\n");

  return `${generatedBanner("js", "kimepop.config.js")}/**
 * The actor snapshot's shape for this project (CLAUDE.md §7.2).
 *
 * CORE_FIELDS are what every system has. DECLARED_FIELDS come from the
 * \`actor\` block in kimepop.config.js — add a field there and re-run
 * \`kimepop generate\`.
 *
 * No imports: core reads this from both its mongoose-free and its
 * mongoose-bearing halves.
 */
const CORE_FIELDS = Object.freeze(${JSON.stringify(CORE_ACTOR_FIELDS)});

const DECLARED_FIELDS = Object.freeze({
${declared}
});

const ACTOR_FIELDS = Object.freeze([...CORE_FIELDS, ...Object.keys(DECLARED_FIELDS)]);

module.exports = { CORE_FIELDS, DECLARED_FIELDS, ACTOR_FIELDS };
`;
}

const OPENAPI_TYPES = Object.freeze({
  String: "string",
  Number: "number",
  Boolean: "boolean",
  Date: "string",
});

function renderSwaggerFieldLine(name, openapiType, { format, example, description } = {}) {
  const parts = [`type: ${openapiType}`];
  if (format) {
    parts.push(`format: ${format}`);
  }
  if (description) {
    parts.push(`description: ${stringifyForSwaggerComment(description)}`);
  }
  if (example !== undefined) {
    parts.push(`example: ${stringifyForSwaggerComment(example)}`);
  }
  return ` *         ${name}: { ${parts.join(", ")} }`;
}

function generateActorSwagger(fields = []) {
  const properties = [
    ...CORE_ACTOR_FIELD_DEFS.map((f) =>
      renderSwaggerFieldLine(f.name, f.openapiType, {
        format: f.format,
        example: f.example,
      })
    ),
    ...fields.map((f) => {
      const type = OPENAPI_TYPES[f.mongooseType] || "string";
      const format = f.mongooseType === "Date" ? "date-time" : undefined;
      return renderSwaggerFieldLine(f.name, type, {
        format,
        example: f.example,
        description: f.description,
      });
    }),
  ].join("\n");

  return `/**
 * @swagger
 * components:
 *   schemas:
 *     ActorSnapshot:
 *       type: object
 *       description: Who acted, captured at the moment of the action.
 *       properties:
${properties}
 */

module.exports = {};
`;
}

module.exports = { generateActorSnapshotData, generateActorSwagger };
