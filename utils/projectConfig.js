const path = require("path");
const fs = require("fs");
const { RESERVED_CLAIMS } = require("../templates/core/iam/reservedClaims");

/**
 * Project-level declarations — the things that are global rather than
 * per-module. Today that is only the actor snapshot's domain fields.
 *
 * Core assumes no business domain: `userId`, `fullName` and `email` are all
 * any system is guaranteed to have. An employee number, a directorate, a
 * tenant id are domain vocabulary and are declared here per project.
 */

const CONFIG_FILENAME = "kimepop.config.js";

/**
 * The single definition of the core actor fields — name, OpenAPI type, and
 * example (or `format`, for a field like `email` that is better documented
 * by format than by example). `CORE_ACTOR_FIELDS` and the Swagger rendering
 * in `generators/actorSnapshot.js` both derive from this array so the three
 * fields are declared in exactly one place (CLAUDE.md: "one derivation, one
 * place").
 */
const CORE_ACTOR_FIELD_DEFS = Object.freeze([
  Object.freeze({ name: "userId", openapiType: "string", example: "u-10231" }),
  Object.freeze({ name: "fullName", openapiType: "string", example: "Grace Mushi" }),
  Object.freeze({ name: "email", openapiType: "string", format: "email" }),
]);

const CORE_ACTOR_FIELDS = Object.freeze(CORE_ACTOR_FIELD_DEFS.map((f) => f.name));

const ACTOR_FIELD_TYPES = Object.freeze({
  string: "String",
  number: "Number",
  boolean: "Boolean",
  date: "Date",
});

class ConfigError extends Error {}

function defaultExample(name, type) {
  switch (type) {
    case "number":
      return 1;
    case "boolean":
      return true;
    case "date":
      return "2026-01-01T00:00:00.000Z";
    default:
      return `Example ${name}`;
  }
}

function normalizeActorConfig(actor = {}) {
  if (actor === null || typeof actor !== "object" || Array.isArray(actor)) {
    throw new ConfigError(`${CONFIG_FILENAME}: "actor" must be an object.`);
  }

  return Object.entries(actor).map(([name, raw]) => {
    if (CORE_ACTOR_FIELDS.includes(name)) {
      throw new ConfigError(
        `Actor field "${name}" is provided by core and cannot be redeclared.`
      );
    }
    if (!/^[a-z][A-Za-z0-9]*$/.test(name)) {
      throw new ConfigError(
        `Invalid actor field name "${name}". Use camelCase, starting with a lowercase letter.`
      );
    }
    if (RESERVED_CLAIMS.includes(name)) {
      throw new ConfigError(
        `Actor field "${name}" collides with a reserved JWT claim (${RESERVED_CLAIMS.join(
          ", "
        )}). signAccessToken would reject it at sign-in time; choose a different name.`
      );
    }

    // Validate that raw is either a string or a plain object
    if (
      typeof raw !== "string" &&
      (raw === null || typeof raw !== "object" || Array.isArray(raw))
    ) {
      throw new ConfigError(
        `Actor field "${name}" must be a string or object. Declare it as a type string like "string" or as an object like { type: "string", index: true }.`
      );
    }

    const field = typeof raw === "string" ? { type: raw } : { ...raw };
    const type = field.type || "string";

    if (!ACTOR_FIELD_TYPES[type]) {
      throw new ConfigError(
        `Actor field "${name}" has unknown type "${type}". Known types: ${Object.keys(
          ACTOR_FIELD_TYPES
        ).join(", ")}`
      );
    }

    return {
      name,
      type,
      mongooseType: ACTOR_FIELD_TYPES[type],
      index: Boolean(field.index),
      example: field.example ?? defaultExample(name, type),
      description: field.description || null,
    };
  });
}

/** Absent config is valid: it means no domain fields, which is the default. */
function loadProjectConfig(root) {
  const configPath = path.join(root, CONFIG_FILENAME);
  if (!fs.existsSync(configPath)) {
    return { configPath: null, actor: [] };
  }

  let raw;
  try {
    delete require.cache[require.resolve(configPath)];
    raw = require(configPath);
  } catch (error) {
    throw new ConfigError(
      `${CONFIG_FILENAME} failed to load: ${error.message}`
    );
  }

  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    let typeDescription = typeof raw;
    if (raw === null) {
      typeDescription = "null";
    } else if (Array.isArray(raw)) {
      typeDescription = "an array";
    }
    throw new ConfigError(
      `${CONFIG_FILENAME} default export must be an object, not ${typeDescription}.`
    );
  }

  return { configPath, actor: normalizeActorConfig(raw.actor || {}) };
}

module.exports = {
  loadProjectConfig,
  normalizeActorConfig,
  CONFIG_FILENAME,
  CORE_ACTOR_FIELDS,
  CORE_ACTOR_FIELD_DEFS,
  ACTOR_FIELD_TYPES,
  ConfigError,
};
