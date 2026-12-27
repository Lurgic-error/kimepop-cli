const { CORE_ACTOR_FIELD_DEFS } = require("../utils/projectConfig");
const { usesDepNames } = require("./actionRegistry");
const { actionRoutePath, orderActionsForRouting } = require("../templates/core/utils/actionRoutes");
const { lookupAction } = require("../utils/customActions");
const { hasReferenceChecks, referencedByLabels } = require("./references");
const { hasCopySync } = require("../utils/references");

/**
 * Emits tests that are actually derivable from the spec (§21).
 *
 * These assert the mechanical guarantees: required fields reject, enums
 * reject, archived records reject updates, illegal status transitions
 * reject, versions increment, every route carries a permission. Business
 * rules that are not in the spec belong in the authored test file, which
 * this never overwrites.
 */

/**
 * A plausible example value for a core actor field that has none declared
 * (only `email` lacks one — CORE_ACTOR_FIELD_DEFS documents it by `format`
 * instead of `example`).
 */
const ACTOR_FIXTURE_FALLBACKS = Object.freeze({
  email: "actor@example.org",
});

/**
 * The ACTOR fixture every derived entity test uses. Built from
 * CORE_ACTOR_FIELDS rather than hardcoded, so a generated project's first
 * actor object reflects what core actually carries (userId, fullName,
 * email) instead of teaching an organisational shape the framework no
 * longer assumes.
 */
function actorFixtureLiteral() {
  const entries = CORE_ACTOR_FIELD_DEFS.map(
    (f) =>
      `  ${f.name}: ${JSON.stringify(f.example ?? ACTOR_FIXTURE_FALLBACKS[f.name])},`
  );
  return `{\n${entries.join("\n")}\n}`;
}

/**
 * A date field's `example` as a fixture value, or null when it is not a date
 * at all. A fixture has to pass the field's own "must be a valid date" rule,
 * so an example that would not is ignored rather than emitted.
 */
function dateExample(example) {
  if (typeof example !== "string" && !(example instanceof Date)) return null;
  if (Number.isNaN(require("./fieldRules").fieldDate(example).getTime())) return null;
  return typeof example === "string" ? example : example.toISOString();
}

/**
 * One valid value for a field. Its `example` wins whenever it is a value the
 * field's own rule accepts: that is how a spec describes a record whose
 * fields agree with each other (endsAt after startsAt, an internal
 * durationMinutes matching both) for an authored `validate` rule to accept.
 */
function fixtureValue(field) {
  const one = (example) => {
    if (field.type === "secret" || field.type === "encrypted") return "synthetic-field-value";
    if (field.classification && field.type === "phone") return require("../utils/advancedFields").example(field);
    if (Object.hasOwn(require("../utils/advancedFields").types, field.type)) return example;
    switch (field.type) {
      case "number":
      case "integer":
        return typeof example === "number" ? example : 1;
      case "boolean":
        return typeof example === "boolean" ? example : true;
      case "date":
        return dateExample(example) ?? "2026-04-27T00:00:00.000Z";
      case "enum":
        return field.values.includes(example) ? example : field.values[0];
      case "objectId":
        return "665f1c2e9a4b1c0012ab34cd";
      case "email":
        return "person@example.org";
      case "object":
        return Object.fromEntries(field.children.map(c => [c.name, fixtureValue(c)]));
      case "actor":
      case "attachment":
        // Older spec files generated a text placeholder for these records.
        // Keep authored object examples and repair only the test input.
        return example && typeof example === "object" && !Array.isArray(example)
          ? example
          : require("../utils/spec").normalizeField(field.name, field.type).example;
      case "json":
        return {};
      default:
        return typeof example === "string" ? example : "value";
    }
  };
  if (!field.array) return one(field.example);

  // An array field's example is the list it holds or one item of it. Reading
  // only a scalar here turned `example: ["client:read"]` into ["value"], and
  // a field with a `pattern` then failed the derived tests on its own
  // fixture. A type with one fixed fixture (an email, an objectId) yields it
  // once however long the list is.
  const examples = Array.isArray(field.example) ? field.example : [field.example];
  const items = [...new Set(examples.map(one))];
  return items.length ? items : [one()];
}

function invalidValue(field) {
  switch (field.type) {
    case "number":
    case "integer":
      return field.array ? ["not-a-number"] : "not-a-number";
    case "boolean":
      return field.array ? ["yes"] : "yes";
    case "date":
      return field.array ? ["not-a-date"] : "not-a-date";
    case "enum":
      return field.array ? ["__not_a_member__"] : "__not_a_member__";
    case "objectId":
      return field.array ? ["nope"] : "nope";
    case "email":
      return field.array ? ["nope"] : "nope";
    default:
      return field.array ? [42] : 42;
  }
}

function fixtureLiteral(fields) {
  const entries = fields.map(
    (f) => `  ${f.name}: ${JSON.stringify(fixtureValue(f))},`
  );
  return `{\n${entries.join("\n")}\n}`;
}

/**
 * Validators coerce input (dates become Date objects, numbers become
 * numbers), so the expected shape is not the raw fixture.
 */
function coercedFixtureLiteral(fields) {
  const entries = fields.map((f) => {
    const raw = JSON.stringify(fixtureValue(f));
    if (f.type === "date") {
      return f.array
        ? `  ${f.name}: ${raw}.map((d) => new Date(d)),`
        : `  ${f.name}: new Date(${raw}),`;
    }
    return `  ${f.name}: ${raw},`;
  });
  return `{\n${entries.join("\n")}\n}`;
}

// The entity test constructs entities directly, so its fixture must keep
// every field the entity actually carries — it genuinely owns, say, a
// passwordHash. It must NOT keep an inputOnly field: nothing persists one,
// and the create use case strips it before the entity is ever built (see
// generators/useCases.js), so a "valid entity" fixture that includes it
// would describe something that never happens on the real path — built
// from persistedFields, not the raw field list, for exactly that reason.
// The validator test only ever sees what a request could carry, so its
// fixture (and the coerced shape it expects back) must be built from
// settableFields instead, inputOnly fields included: that request *is* a
// real one. Two fixtures, not one, because those are two different
// questions: "what does this entity look like?" versus "what can a client
// send?" (CLAUDE.md — one derivation, one place: the settable/persisted
// split itself still comes from utils/spec.js).
function rateFixtureFields(spec, fields, entity = false) {
  const prices = spec.calculations?.filter(({ op }) => op === "tierCharge" || op === "countShare") || [];
  if (!prices.length) return fields;
  const values = new Map();
  let effective = "";
  for (const { op, args, rate } of prices) {
    if (op === "countShare") {
      values.set(args[0], 1);
      values.set(args[1], 1);
    } else {
      // A zero amount reconciles exactly for every supported rate. Pin a
      // valid creation date for a future rate only in entity-level tests.
      const [amount, currency, unit, declared] = args;
      values.set(amount, 0);
      if (declared) values.set(declared, 0);
      values.set(currency, rate.currency);
      values.set(unit, rate.unit);
      if (effective < rate.effective) effective = rate.effective;
    }
  }
  // A test constructing a new record must let the service issue the
  // first price. A prefilled result requires trusted historical terms.
  const result = fields.filter(f => f.computed?.op !== "tierCharge").map(f => {
    if (!values.has(f.name)) return f;
    const sample = values.get(f.name);
    const example = f.type === "decimal" ? sample.toFixed(f.scale || 0) : sample;
    return { ...f, example };
  });
  if (entity && effective) result.push({ name: "createdAt", type: "date", example: effective + "T00:00:00.000Z" });
  return result;
}

function entityFixtureLiteral(spec) {
  return fixtureLiteral(rateFixtureFields(spec, spec.persistedFields, true));
}

// Keep authored scenarios independent of the current list of required fields.
// A fresh object per call also isolates nested data between tests.
function generateEntityFixture(spec) {
  return `module.exports = function entityFixture() {
  return ${indentLiteral(entityFixtureLiteral(spec), 2)};
};
`;
}

function settableFixtureLiteral(spec) {
  return fixtureLiteral(rateFixtureFields(spec, spec.settableFields));
}

function settableCoercedFixtureLiteral(spec) {
  return coercedFixtureLiteral(rateFixtureFields(spec, spec.settableFields));
}

const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** Indents every line but the first of a multi-line literal by `by` spaces. */
function indentLiteral(literal, by) {
  if (literal === "{\n\n}") return "{}";
  return literal.split("\n").map((line, i) => (i ? " ".repeat(by) + line : line)).join("\n");
}

/* ---------- entity ---------- */

function generateEntityTest(spec) {
  const { naming, persistedFields, statuses, initialStatus, transitions } = spec;
  const S = naming.singular;
  const c = naming.camelSingular;
  // The entity never carries an inputOnly field (see entityFixtureLiteral
  // above), so this test — which builds entities directly from VALID — must
  // reason about persistedFields, not the raw field list.
  const fields = persistedFields;

  const requiredFields = fields.filter((f) => f.required && !f.computed && !f.classification && !["secret","encrypted","sequence"].includes(f.type));
  const typedFields = fields.filter((f) =>
    ["number", "integer", "boolean", "date", "enum", "objectId", "email", "json", "actor", "attachment"].includes(
      f.type
    )
  );

  const firstEditable = rateFixtureFields(spec, fields).find(
    (f) => !f.required || f.type === "string" || f.type === "text"
  );

  // A transition the table forbids, if one exists.
  let illegal = null;
  if (statuses && transitions) {
    for (const from of statuses) {
      const allowed = transitions[from] || [];
      const target = statuses.find((s) => s !== from && !allowed.includes(s));
      if (target) {
        illegal = { from, to: target };
        break;
      }
    }
  }

  return `const { make${S} } = require("../../entities");

const ACTOR = ${actorFixtureLiteral()};

const VALID = ${entityFixtureLiteral(spec)};

describe("make${S} — derived from ${c}.spec.js", () => {
  describe("construction", () => {
    it("builds a frozen entity from valid props", () => {
      const entity = make${S}({ ...VALID, createdBy: ACTOR });
      expect(Object.isFrozen(entity)).toBe(true);
      expect(entity.${naming.idField}).toEqual(expect.any(String));
      expect(entity.version).toBe(1);
      expect(entity.isArchived).toBe(false);
    });

    it("discards persistence bookkeeping fields", () => {
      const entity = make${S}({ ...VALID, _id: "abc", __v: 7, id: "xyz" });
      expect(entity.toObject()).not.toHaveProperty("_id");
      expect(entity.toObject()).not.toHaveProperty("__v");
      expect(entity.toObject()).not.toHaveProperty("id");
    });
${
  statuses
    ? `
    it("defaults status to ${initialStatus}", () => {
      expect(make${S}({ ...VALID }).status).toBe(${JSON.stringify(initialStatus)});
    });

    it("rejects a status outside the declared set", () => {
      expect(() => make${S}({ ...VALID, status: "__nope__" })).toThrow(
        /Invalid ${S} status/
      );
    });`
    : ""
}
  });

  describe("required fields", () => {
${
  requiredFields.length
    ? requiredFields
        .map(
          (f) => `    it("rejects a missing ${f.name}", () => {
      const { ${f.name}, ...rest } = VALID;
      expect(() => make${S}(rest)).toThrow(/${f.name} is required/);
    });`
        )
        .join("\n\n")
    : `    it("has no required domain fields declared in the spec", () => {
      expect(() => make${S}(${spec.calculations?.some(c => ["tierCharge","countShare"].includes(c.op)) ? "{ ...VALID }" : "{}"})).not.toThrow();
    });`
  }
  });
${
  typedFields.length
    ? `
  describe("field types", () => {
${typedFields
  .map(
    (f) => `    it("rejects a ${f.name} of the wrong type", () => {
      expect(() =>
        make${S}({ ...VALID, ${f.name}: ${JSON.stringify(invalidValue(f))} })
      ).toThrow();
    });`
  )
  .join("\n\n")}
  });`
    : ""
}

  describe("update", () => {
    it("requires an actor", () => {
      const entity = make${S}({ ...VALID });
      expect(() => entity.update({}, null)).toThrow(/Actor is required/);
    });

    it("bumps version and stamps the modifier", () => {
      const entity = make${S}({ ...VALID });
      const updated = entity.update(${
        firstEditable
          ? `{ ${firstEditable.name}: ${JSON.stringify(fixtureValue(firstEditable))} }`
          : "{}"
      }, ACTOR);
      expect(updated.version).toBe(entity.version + 1);
      expect(updated.lastModifiedBy).toEqual(ACTOR);
    });

    it("does not mutate the original", () => {
      const entity = make${S}({ ...VALID });
      const before = entity.toObject();
      entity.update({}, ACTOR);
      expect(entity.toObject()).toEqual(before);
    });

    it("refuses to change the identifier or creation stamps", () => {
      const entity = make${S}({ ...VALID, createdBy: ACTOR });
      const updated = entity.update(
        { ${naming.idField}: "hijacked", createdBy: { userId: "attacker" } },
        ACTOR
      );
      expect(updated.${naming.idField}).toBe(entity.${naming.idField});
      expect(updated.createdBy).toEqual(ACTOR);
    });

    it("refuses to update an archived record", () => {
      const archived = make${S}({ ...VALID }).archive(ACTOR, "no longer in use");
      expect(() => make${S}(archived.toObject()).update({}, ACTOR)).toThrow(
        /archived/
      );
    });
  });

  describe("archive and restore", () => {
    it("requires a reason to archive", () => {
      expect(() => make${S}({ ...VALID }).archive(ACTOR)).toThrow(
        /reason is required/i
      );
    });

    it("sets the archive fields", () => {
      const archived = make${S}({ ...VALID }).archive(ACTOR, "superseded");
      expect(archived.isArchived).toBe(true);
      expect(archived.archivedBy).toEqual(ACTOR);
      expect(archived.archiveReason).toBe("superseded");
      expect(archived.archivedAt).toBeInstanceOf(Date);
    });

    it("refuses to archive twice", () => {
      const archived = make${S}({ ...VALID }).archive(ACTOR, "superseded");
      expect(() =>
        make${S}(archived.toObject()).archive(ACTOR, "again")
      ).toThrow(/already archived/);
    });

    it("clears the archive fields on restore", () => {
      const archived = make${S}({ ...VALID }).archive(ACTOR, "superseded");
      const restored = make${S}(archived.toObject()).restore(ACTOR);
      expect(restored.isArchived).toBe(false);
      expect(restored.archivedAt).toBeNull();
      expect(restored.archiveReason).toBeNull();
    });

    it("refuses to restore a record that is not archived", () => {
      expect(() => make${S}({ ...VALID }).restore(ACTOR)).toThrow(
        /not archived/
      );
    });
  });
${
  statuses && transitions
    ? `
  describe("status transitions", () => {
${Object.entries(transitions)
  .filter(([, targets]) => targets.length)
  .map(
    ([from, targets]) => `    it("allows ${from} -> ${targets.join(" | ")}", () => {
      const entity = make${S}({ ...VALID, status: ${JSON.stringify(from)} });
${targets
  .map(
    (t) =>
      `      expect(entity.changeStatus(${JSON.stringify(t)}, ACTOR).status).toBe(${JSON.stringify(t)});`
  )
  .join("\n")}
    });`
  )
  .join("\n\n")}
${
  illegal
    ? `
    it("refuses ${illegal.from} -> ${illegal.to}", () => {
      const entity = make${S}({ ...VALID, status: ${JSON.stringify(illegal.from)} });
      expect(() => entity.changeStatus(${JSON.stringify(illegal.to)}, ACTOR)).toThrow(
        /Cannot change ${S} status/
      );
    });

    it("refuses the same illegal move through update()", () => {
      const entity = make${S}({ ...VALID, status: ${JSON.stringify(illegal.from)} });
      expect(() =>
        entity.update({ status: ${JSON.stringify(illegal.to)} }, ACTOR)
      ).toThrow(/Cannot change ${S} status/);
    });`
    : ""
}
  });`
    : ""
}
});
`;
}

/* ---------- validators ---------- */

function generateValidatorTest(spec) {
  const { naming, settableFields, actions, statuses, managedStatuses, bulk } = spec;
  const statusOwners = spec.statusOwners || {};
  const S = naming.singular;
  const P = naming.plural;
  const id = naming.idField;
  // §13 — a request can only ever carry settable fields, so "required on
  // create" here must mean "required and settable", not "required" alone:
  // an internal required field (e.g. passwordHash) is never demanded of the
  // client and asserting otherwise would fail against the real validator.
  const required = settableFields.filter((f) => f.required && f.default === undefined && !f.dynamicDefault);

  const blocks = [];

  for (const action of ["find", "restore"]) {
    if (!actions.includes(action)) continue;
    const validator = `validate${upper(action)}${S}`;
    blocks.push(`  describe("${validator}", () => {
    it("requires a record identifier", () => {
      expect(() => validators.${validator}({})).toThrow(/${id}/);
    });

    it("keeps only the requested identifier", () => {
      expect(validators.${validator}({ ${id}: "id-1", isArchived: true })).toEqual({ ${id}: "id-1" });
    });
  });`);
  }

  if (actions.includes("delete")) {
    blocks.push(`  describe("validateDelete${S}", () => {
    it("requires both a record identifier and a reason", () => {
      expect(() => validators.validateDelete${S}({ reason: "Duplicate" })).toThrow(/${id}/);
      expect(() => validators.validateDelete${S}({ ${id}: "id-1", reason: " " })).toThrow(/reason/i);
      expect(validators.validateDelete${S}({ ${id}: "id-1", reason: " Duplicate " })).toEqual({
        ${id}: "id-1", reason: "Duplicate",
      });
    });
  });`);
  }

  if (actions.includes("create")) {
    blocks.push(`  describe("validateCreate${S}", () => {
    it("accepts a complete payload and coerces it", () => {
      expect(validators.validateCreate${S}({ ...VALID })).toMatchObject(COERCED);
    });

    it("drops unknown keys rather than trusting them", () => {
      const out = validators.validateCreate${S}({ ...VALID, isArchived: true, version: 99 });
      expect(out).not.toHaveProperty("isArchived");
      expect(out).not.toHaveProperty("version");
    });
${
  required.length
    ? `
${required
  .map(
    (f) => `    it("rejects a payload missing ${f.name}", () => {
      const { ${f.name}, ...rest } = VALID;
      expect(() => validators.validateCreate${S}(rest)).toThrow(/${f.name}/);
    });`
  )
  .join("\n\n")}`
    : ""
}
  });`);
  }

  if (actions.includes("list")) {
    blocks.push(`  describe("validateList${P}", () => {
    it("defaults page and limit", () => {
      expect(validators.validateList${P}({})).toMatchObject({ page: 1, limit: 25 });
    });

    it("caps limit at 100 (§8.5)", () => {
      expect(validators.validateList${P}({ limit: "5000" }).limit).toBe(100);
    });

    it("floors page at 1", () => {
      expect(validators.validateList${P}({ page: "-3" }).page).toBe(1);
    });

    it("rejects sorting by an undeclared field", () => {
      expect(() => validators.validateList${P}({ sort: "-__injected" })).toThrow(
        /Cannot sort by/
      );
    });
${
  spec.parentField && spec.parentField.filterable
    ? `
    it("filters by the parent ${spec.parentField.name}", () => {
      expect(validators.validateList${P}({ ${spec.parentField.name}: "parent-1" }).filter).toMatchObject({ ${spec.parentField.name}: "parent-1" });
    });
`
    : ""
}${
  statuses
    ? `
    it("rejects a status outside the declared set", () => {
      expect(() => validators.validateList${P}({ status: "__nope__" })).toThrow(
        /status must be one of/
      );
    });`
    : ""
}
  });`);
  }

  if (actions.includes("update")) {
    // §13 — the generic PATCH must refuse status moves (they go through
    // /status, or a use case, so transitions and managed statuses hold) and
    // any field the spec marked `updatable: false` (it stays as created,
    // per the module spec — see NON_UPDATABLE in generators/validators.js).
    const locked = settableFields.filter((f) => !f.updatable);
    blocks.push(`  describe("validateUpdate${S}", () => {
    it("requires an identifier", () => {
      expect(() => validators.validateUpdate${S}({ ...VALID })).toThrow(
        /${id} is required/
      );
    });

    it("rejects an empty change set", () => {
      expect(() =>
        validators.validateUpdate${S}({ ${id}: "id-1" })
      ).toThrow(/No updatable fields/);
    });
${
  statuses
    ? `
    it("rejects status on the generic update", () => {
      expect(() => validators.validateUpdate${S}({ ${id}: "id-1", status: ${JSON.stringify(statuses[0])} })).toThrow(/status cannot be changed here/);
    });`
    : ""
}
${
  locked.length
    ? `
${locked
  .map(
    (f) => `    it("rejects a change to ${f.name}", () => {
      expect(() =>
        validators.validateUpdate${S}({ ${id}: "id-1", ${f.name}: VALID.${f.name} })
      ).toThrow(/${f.name} cannot be changed after creation/);
    });`
  )
  .join("\n\n")}`
    : ""
}
  });`);
  }

  if (actions.includes("changeStatus")) {
    // §13 — the /status endpoint refuses statuses the entity's own use
    // cases set (managedStatuses) and, when archive is a separate action,
    // "archived" too — see validateChange${S}Status in generators/validators.js.
    const unmanaged = statuses.filter(
      (s) => !managedStatuses.includes(s) && s !== "archived"
    );
    blocks.push(`  describe("validateChange${S}Status", () => {${
      unmanaged.length
        ? `
    it("accepts an unmanaged status", () => {
      expect(
        validators.validateChange${S}Status({ ${id}: "id-1", status: ${JSON.stringify(unmanaged[0])} })
      ).toMatchObject({ ${id}: "id-1", status: ${JSON.stringify(unmanaged[0])} });
    });`
        : ""
    }
${managedStatuses
  .map((s) =>
    // A status a custom action produces is refused naming that action
    // (spec.statusOwners); only a managed status no action owns keeps the
    // generic message.
    statusOwners[s]
      ? `    it("rejects the owned status ${s}", () => {
      expect(() =>
        validators.validateChange${S}Status({ ${id}: "id-1", status: ${JSON.stringify(s)} })
      ).toThrow(/${s} is set by the ${statusOwners[s]} action, not directly/);
    });`
      : `    it("rejects the managed status ${s}", () => {
      expect(() =>
        validators.validateChange${S}Status({ ${id}: "id-1", status: ${JSON.stringify(s)} })
      ).toThrow(/set by a business action/);
    });`
  )
  .join("\n\n")}
  });`);
  }

  if (actions.includes("archive")) {
    blocks.push(`  describe("validateArchive${S}", () => {
    it("requires a reason (§6.5)", () => {
      expect(() =>
        validators.validateArchive${S}({ ${naming.idField}: "id-1" })
      ).toThrow(/reason is required/i);
    });

    it("accepts an identifier with a reason", () => {
      expect(
        validators.validateArchive${S}({ ${naming.idField}: "id-1", reason: "  superseded  " })
      ).toEqual({ ${naming.idField}: "id-1", reason: "superseded" });
    });
  });`);
  }

  if (bulk && actions.includes("create")) {
    blocks.push(`  describe("validateCreate${P}", () => {
    it("rejects an empty batch", () => {
      expect(() => validators.validateCreate${P}({ items: [] })).toThrow(
        /non-empty array/
      );
    });

    it("rejects a batch over 100 items", () => {
      const items = Array.from({ length: 101 }, () => ({ ...VALID }));
      expect(() => validators.validateCreate${P}({ items })).toThrow(/100 items/);
    });
  });`);
  }

  // Custom actions (design §2): each validator rejects every missing required
  // input and accepts a complete request.
  for (const action of spec.customActions || []) {
    const K = upper(action.key);
    const record = action.target === "record";
    const idArg = record ? `${id}: "id-1", ` : "";
    const required = action.input.filter((f) => f.required);
    blocks.push(`  describe("validate${K}", () => {
    const INPUT = ${indentLiteral(fixtureLiteral(action.input), 4)};

    it("accepts a complete ${action.name} request", () => {
      expect(validators.validate${K}({ ${idArg}...INPUT })).toMatchObject({
${record ? `        ${id}: "id-1",\n` : ""}        input: ${indentLiteral(coercedFixtureLiteral(action.input), 8)},
      });
    });
${required
  .map(
    (f) => `
    it("rejects a${/^[aeiou]/.test(action.name) ? "n" : ""} ${action.name} request missing ${f.name}", () => {
      const { ${f.name}, ...rest } = INPUT;
      expect(() => validators.validate${K}(${record ? `{ ${idArg}...rest }` : "rest"})).toThrow(/${f.name}/);
    });`
  )
  .join("\n")}${required.length ? "\n" : ""}  });`);
  }

  if (!blocks.length) {
    blocks.push(`  it("exposes no generated request validators for this closed module", () => {
    const generated = require("../../_generated/validators");
    expect(Object.keys(generated).filter((name) => /^validate[A-Z]/.test(name))).toEqual([]);
  });`);
  }

  return `const validators = require("../../validators");

const VALID = ${settableFixtureLiteral(spec)};

// What the validators return once coercion has run.
const COERCED = ${settableCoercedFixtureLiteral(spec)};

describe("${naming.camelSingular} request validators — derived from the spec", () => {
${blocks.join("\n\n")}
});
`;
}

/* ---------- routes ---------- */

function generateRoutesTest(spec) {
  const { naming, actions, permissions, bulk } = spec;
  const S = naming.singular;
  const P = naming.plural;

  const expected = [];
  // Custom actions register before the CRUD routes, in buildMakeRoutes'
  // order: query and collection actions first, then record actions. The
  // built-in lookup (design §2) is one of them, listed first exactly as
  // _generated/actions.js lists it.
  const lookup = lookupAction(spec);
  const customActions = [...(lookup ? [lookup] : []), ...(spec.customActions || [])];
  for (const action of orderActionsForRouting(customActions)) {
    const path = actionRoutePath(action, `:${naming.idField}`);
    expected.push(`[${JSON.stringify(action.method)}, ${JSON.stringify(path)}, ${JSON.stringify(action.permission)}]`);
  }
  if (actions.includes("list")) expected.push(`["get", "/", ${JSON.stringify(permissions.read)}]`);
  if (actions.includes("find"))
    expected.push(`["get", "/:${naming.idField}", ${JSON.stringify(permissions.read)}]`);
  if (actions.includes("create")) {
    if (bulk) expected.push(`["post", "/bulk", ${JSON.stringify(permissions.create)}]`);
    expected.push(`["post", "/", ${JSON.stringify(permissions.create)}]`);
  }
  if (actions.includes("update")) {
    if (bulk) expected.push(`["patch", "/bulk", ${JSON.stringify(permissions.update)}]`);
    expected.push(`["patch", "/:${naming.idField}", ${JSON.stringify(permissions.update)}]`);
  }
  if (actions.includes("archive")) {
    if (bulk) expected.push(`["patch", "/bulk/archive", ${JSON.stringify(permissions.archive)}]`);
    expected.push(`["patch", "/:${naming.idField}/archive", ${JSON.stringify(permissions.archive)}]`);
  }
  if (actions.includes("restore")) {
    if (bulk) expected.push(`["patch", "/bulk/restore", ${JSON.stringify(permissions.restore)}]`);
    expected.push(`["patch", "/:${naming.idField}/restore", ${JSON.stringify(permissions.restore)}]`);
  }
  // Same order as buildMakeRoutes' ROUTE_CONFIG: status after restore, before delete.
  if (actions.includes("changeStatus"))
    expected.push(`["patch", "/:${naming.idField}/status", ${JSON.stringify(permissions.changeStatus)}]`);
  if (actions.includes("delete")) {
    if (bulk) expected.push(`["delete", "/bulk", ${JSON.stringify(permissions.delete)}]`);
    expected.push(`["delete", "/:${naming.idField}", ${JSON.stringify(permissions.delete)}]`);
  }

  return `const express = require("express");
const request = require("supertest");

const { buildMakeRoutes } = require("${spec.coreTestPath || '../../../../core'}");
const { authorize } = require("${spec.coreTestPath || '../../../../core'}/utils/authorize");
const { permissions } = require("../../policies");
const { ${naming.camelSingular}Controllers } = require("../../controllers");
const { actionControllers, actionRoutes } = require("../../_generated/actions");

const EXPECTED_ROUTES = [
${expected.map((e) => `  ${e},`).join("\n")}
];

function mount({ user } = {}) {
  const app = express();
  app.use(express.json());
  if (user) app.use((req, _res, next) => { req.user = user; next(); });

  const router = buildMakeRoutes({
    controllers: { ...${naming.camelSingular}Controllers, ...actionControllers },
    actions: actionRoutes,
    makeControllerCallback: () => (_req, res) => res.status(200).json({ ok: true }),
    idField: ${JSON.stringify(naming.idField)},
    entityName: ${JSON.stringify(S)},
    entityPlural: ${JSON.stringify(naming.plural)},
    policies: { permissions },
    authorize,
  });

  app.use("/", router);
  return app;
}

describe("${naming.camelSingular} routes — derived from the spec", () => {
  it("registers exactly the routes the spec declares", () => {
    const router = buildMakeRoutes({
      controllers: { ...${naming.camelSingular}Controllers, ...actionControllers },
      actions: actionRoutes,
      makeControllerCallback: () => (_req, res) => res.end(),
      idField: ${JSON.stringify(naming.idField)},
      entityName: ${JSON.stringify(S)},
      entityPlural: ${JSON.stringify(naming.plural)},
      // As at runtime: a controller whose action declares no permission is not routed.
      policies: { permissions },
      authorize,
    });

    const registered = router.stack
      .filter((layer) => layer.route)
      .map((layer) => [Object.keys(layer.route.methods)[0], layer.route.path]);

    expect(registered).toEqual(EXPECTED_ROUTES.map(([m, p]) => [m, p]));
  });

  it("registers /bulk before /:${naming.idField} within each HTTP method", () => {
    // Express matches in registration order, so a literal /bulk must be
    // registered before the /:${naming.idField} pattern for the same method —
    // otherwise "bulk" is swallowed as an identifier. Only the bare
    // /:${naming.idField} path can swallow it; /:${naming.idField}/status cannot.
    const byMethod = EXPECTED_ROUTES.reduce((acc, [method, p], index) => {
      (acc[method] ||= []).push({ path: p, index });
      return acc;
    }, {});

    for (const routes of Object.values(byMethod)) {
      const bulk = routes.find((r) => r.path.startsWith("/bulk"));
      const param = routes.find((r) => r.path === "/:${naming.idField}");
      if (bulk && param) expect(bulk.index).toBeLessThan(param.index);
    }
  });

${expected.length
    ? `  describe.each(EXPECTED_ROUTES)("%s %s", (method, path, permission) => {
    const url = path.replace(/:[A-Za-z]+/g, "sample-id");

    it("answers 401 without an authenticated user", async () => {
      const res = await request(mount())[method](url).send({});
      expect(res.status).toBe(401);
      expect(res.body).toMatchObject({
        success: false,
        error: { code: "AUTHENTICATION_ERROR" },
      });
    });

    it(\`answers 403 without \${permission}\`, async () => {
      const app = mount({ user: { userId: "u1", permissions: [] } });
      const res = await request(app)[method](url).send({});
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe("AUTHORIZATION_ERROR");
    });

    it(\`allows a caller holding \${permission}\`, async () => {
      const app = mount({ user: { userId: "u1", permissions: [permission] } });
      const res = await request(app)[method](url).send({});
      expect(res.status).toBe(200);
    });
  });`
    : `  it("keeps record and collection routes closed even to a privileged caller", async () => {
    const app = mount({ user: { userId: "u1", permissions: ["*"] } });
    await request(app).get("/sample-id").expect(404);
    await request(app).post("/").send({}).expect(404);
  });`}
});
`;
}

/* ---------- events & permissions ---------- */

function generateEventsTest(spec) {
  const { naming, actions, domain } = spec;
  const S = naming.singular;
  // What each custom action's permission must be: its declared value, or the
  // default formula written out here — never read back from the normalised
  // spec, so a wrong default in utils/customActions.js is caught.
  const declared = (spec.customActions || []).map((a) => [
    a.name,
    a.permissionDeclared
      ? a.permission
      : a.target === "query"
        ? `${naming.camelSingular}:read`
        : `${naming.camelSingular}:${a.name}`,
  ]);

  return `const { ${S}Events } = require("../../events");
const { permissions } = require("../../policies");

describe("${naming.camelSingular} events and permissions — derived from the spec", () => {
  it("names every event <DOMAIN>_<ENTITY>_<ACTION> in upper snake case (§5.4)", () => {
    for (const name of Object.values(${S}Events)) {
      expect(name).toMatch(/^[A-Z][A-Z0-9_]*$/);
      expect(name).toContain(${JSON.stringify(naming.eventPrefix)});
    }
  });

  it("publishes an event for every mutating action the spec declares", () => {
    const mutating = ${JSON.stringify(
      actions.filter((a) => !["find", "list"].includes(a))
    )};
    const suffixes = {
      create: "CREATED",
      update: "UPDATED",
      archive: "ARCHIVED",
      restore: "RESTORED",
      changeStatus: "STATUS_CHANGED",
      delete: "DELETED",
    };
    for (const action of mutating) {
      expect(${S}Events).toHaveProperty(suffixes[action]);
    }
  });

${
  (spec.customActions || []).some((a) => a.event)
    ? `  it("publishes an event for every custom action that declares one", () => {
${spec.customActions
  .filter((a) => a.event)
  .map((a) => `    expect(${S}Events).toHaveProperty(${JSON.stringify(a.event)}, ${JSON.stringify(a.eventName)});`)
  .join("\n")}
  });

`
    : ""
}  it("names permissions <entity>:<action> (§15.2)", () => {
    for (const [action, permission] of Object.entries(permissions)) {
${
  declared.length || spec.permissionOverrides
    ? `      // The module or a custom action may declare a permission.
      const expected = ${JSON.stringify({...spec.permissionOverrides,...Object.fromEntries(declared)})}[action];
      expect(permission).toBe(expected ?? \`${naming.camelSingular}:\${action}\`);`
    : `      expect(permission).toBe(\`${naming.camelSingular}:\${action}\`);`
}
    }
  });
});
`;
}

/* ---------- custom actions ---------- */

/**
 * The status a record action's success path starts from: its first `from`
 * status, or — when it declares none — a status from which every `to` is a
 * legal move (or no move at all).
 */
function startingStatus(spec, action) {
  const { statuses, transitions, initialStatus } = spec;
  if (!statuses) return null;
  if (action.from && action.from.length) return action.from[0];
  const to = action.to || [];
  const reaches = (s) =>
    to.every((t) => t === s || !transitions || (transitions[s] || []).includes(t));
  return (
    statuses.find((s) => s !== "archived" && reaches(s)) ||
    statuses.find(reaches) ||
    initialStatus ||
    statuses[0]
  );
}

/**
 * Drives each record action's authored use case (actions/<name>/<key>.js)
 * with an in-memory repository, the real entity factory and real core
 * helpers. The use case is authored and may be edited, so this asserts only
 * the pipeline's invariants: from-status refusal, the write carrying `to`
 * and `set` with version moved on once, the action event published once
 * after the write, and a hook status outside `to` refused.
 */
function generateActionsTest(spec) {
  const tests = renderActionsTest(spec);
  if (!spec.scenarios?.length) return tests;
  // Keep fictional facts in test output only. The actions suite is regenerated
  // after every edit, including removal of the final scenario.
  const path = (spec.coreTestPath || "../../../../core") + "/utils/workflow-policy.mjs";
  const data = {
    types: Object.fromEntries(spec.fields.map((field) => [field.name, field.type])),
    rules: spec.workflowPolicy.rules,
    scenarios: spec.scenarios,
  };
  // An older outcome-only runtime may lack evaluateRulePath. Emit a
  // comparison trace only when the evaluator actually supplied it.
  const pinned = spec.scenarios.some((s) => s.expectedPath);
  const evaluator = pinned ? "evaluateRulePath" : "(typeof evaluateRulePath === 'function' ? evaluateRulePath : evaluateRule)";
  const reason = pinned ? "if (expectedPath) expect(observed.path).toBe(expectedPath);" : "";
  const requests = spec.scenarios.filter(s => s.requests?.length);
  const settings = {
    name: spec.naming.camelSingular,
    id: spec.naming.idField,
    path: spec.basePath,
    assigned: spec.recordScope === "assigned",
    routes: Object.fromEntries((spec.customActions || []).filter(a =>
      a.method === "patch" && a.target === "record" && !a.uses?.length).map(a => [a.name, a.path])),
  };
  const http = !requests.length ? "" : `
describe("HTTP scenarios", () => {
  const replay = require("./httpReplay");
  const settings = JSON.parse(${JSON.stringify(JSON.stringify(settings))});
  const requests = JSON.parse(${JSON.stringify(JSON.stringify(requests))});
  for (const entry of requests) {
    it(entry.id + " · HTTP", () => {
      const report = replay(settings, entry);
      if (process.env.KIMEPOP_CAPTURE_SCENARIOS === "1")
        process.stdout.write("kp-http " + JSON.stringify({id:entry.id, ...report}) + "\\n");
      if (report.error) throw Error(report.error);
    }, 60000);
  }
});
`;
  return tests + `
describe("Business scenarios", () => {
  // Jest 29's CommonJS transformer cannot parse .mjs. Load this pure
  // interpreter with the same Node loader used by the generated service.
  const nativeRequire = process.getBuiltinModule("module").createRequire(__filename);
  const { evaluateRulePath${pinned ? "" : ", evaluateRule"} } = nativeRequire(${JSON.stringify(path)});
  const { types, rules, scenarios } = JSON.parse(${JSON.stringify(JSON.stringify(data))});
  for (const { id, rule, facts, at, expected${pinned ? ", expectedPath" : ""} } of scenarios) {
    it(id + " · " + rule + " should " + expected, () => {
      const active = rules.find((entry) => entry.id === rule);
      if (!active) throw Error("Missing scenario rule " + rule);
      const observed = ${evaluator}(active, types, facts, at);
      if (process.env.KIMEPOP_CAPTURE_SCENARIOS === "1" && observed.path && Array.isArray(observed.trace)) {
        const steps = observed.trace.map(({ result }) => result === true ? "T" : result === false ? "F" : "U").join("");
        process.stdout.write("kp-rule " + id + " " + observed.path + " ." + steps + "\\n");
      }
      ${reason}
      expect(observed.allowed).toBe(expected === "allow");
    });
  }
});
` + http;
}

function renderActionsTest(spec) {
  const { naming } = spec;
  const S = naming.singular;
  const c = naming.camelSingular;
  const id = naming.idField;
  const records = (spec.customActions || []).filter((a) => a.target === "record");
  const title = `${c} custom actions — derived from the spec`;

  if (!records.length) {
    return `const { actionRoutes } = require("../../_generated/actions");

describe(${JSON.stringify(title)}, () => {
  it("declares no record actions", () => {
    expect(actionRoutes.filter((route) => route.target === "record")).toEqual([]);
  });
});
`;
  }

  const coreTestPath = spec.coreTestPath || "../../../../core";

  const blocks = records.map((action) => {
    const from = action.from || [];
    const to = action.to || [];
    const start = startingStatus(spec, action);
    const outside = spec.statuses ? spec.statuses.find((st) => !from.includes(st)) : null;
    const uses = action.uses.flatMap((used) => usesDepNames(spec, used));
    const extraDeps = [
      ...uses.map((name) => `      ${name}: {},`),
      ...(action.transaction
        ? ["      withTransaction: async (_m, work) => work(null),", "      mongoose: null,"]
        : []),
    ];

    const tests = [];
    if (from.length && outside) {
      tests.push(`    it("refuses a record outside its from statuses", async () => {
      const { call } = build({ record: { ...RECORD, status: ${JSON.stringify(outside)} } });
      const error = await call().then(() => null, (e) => e);
      expect(error).not.toBeNull();
      expect(error.name).toBe("BusinessRuleError");
    });`);
    }
    tests.push(`    it("writes its ${to.length ? "to status and " : ""}set fields and moves version on by one", async () => {
      const { call, calls, stored } = build();
      await expect(call()).resolves.toBeDefined();
      const write = calls.find((entry) => entry.op === "updateById");
      expect(write).toBeDefined();
${to.length ? "      expect(TO).toContain(write.data.status);\n" : ""}      for (const field of SET_FIELDS) expect(write.data).toHaveProperty(field);
      expect(stored().version).toBe(RECORD.version + 1);
    });`);
    tests.push(`    it("publishes ${action.eventName} once, after the write", async () => {
      const { call, calls } = build();
      await call();
      const published = calls.filter((entry) => entry.op === "publish" && entry.name === ${S}Events.${action.event});
      expect(published).toHaveLength(1);
      const writeAt = calls.findIndex((entry) => entry.op === "updateById");
      expect(writeAt).toBeGreaterThanOrEqual(0);
      expect(calls.indexOf(published[0])).toBeGreaterThan(writeAt);
    });`);
    if (to.length) {
      tests.push(`    it("rejects a hook status outside its to statuses", async () => {
      const { call } = build({ hook: async () => ({ status: "__not_a_status__" }) });
      // handleServiceError logs the wrapped failure; keep the test output quiet.
      const quiet = jest.spyOn(logger, "error").mockImplementation(() => {});
      try {
        const error = await call().then(() => null, (e) => e);
        expect(error).not.toBeNull();
        expect(error.name).not.toBe("BusinessRuleError");
      } finally {
        quiet.mockRestore();
      }
    });`);
    }

    return `  describe(${JSON.stringify(action.name)}, () => {
    const TO = ${JSON.stringify(to)};
    const SET_FIELDS = ${JSON.stringify(action.set.map((entry) => entry.field))};
    const INPUT = ${indentLiteral(fixtureLiteral(action.input), 4)};
    const RECORD = {
      ...VALID,
      ${id}: "rec-1",
${start ? `      status: ${JSON.stringify(start)},\n` : ""}      version: 3,
      isArchived: false,
    };
    // The spec's own hook contract: nothing to add when \`to\` has one entry,
    // otherwise the hook picks a status.
    const passThrough = async () => (TO.length > 1 ? { status: TO[0] } : undefined);

    function build({ record = RECORD, hook = passThrough } = {}) {
      const fakes = makeFakes(record);
      const run = require(${JSON.stringify(`../../actions/${action.name}/${action.key}`)})({
        ...coreDeps(fakes),
${extraDeps.length ? `${extraDeps.join("\n")}\n` : ""}        hook,
      });
      const call = () => run({ ${id}: "rec-1", actor: ACTOR, input: INPUT });
      return { ...fakes, call };
    }

${tests.join("\n\n")}
  });`;
  });

  return `const { make${S} } = require("../../entities");
const { ${S}Events } = require("../../events");
const {
  enforcePolicy,
  applyActionSet,
  makeEvent,
  clock,
  handleServiceError,
  BusinessRuleError,
  ValidationError,
  logger,
} = require(${JSON.stringify(coreTestPath)});

const ACTOR = ${actorFixtureLiteral()};

const VALID = ${entityFixtureLiteral(spec)};

// A dependency a developer adds to an authored use case must be reflected in
// the spec (\`uses\`), or this derived test needs updating to pass it.

/** An in-memory repository and a recording events handler sharing one call log. */
function makeFakes(record) {
  const calls = [];
  let stored = { ...record };
  const repository = {
    async findById(${id}, options = {}) {
      calls.push({ op: "findById", ${id}, options });
      return { ...stored };
    },
    async updateById(${id}, data, options = {}) {
      calls.push({ op: "updateById", ${id}, data, options });
      stored = { ...stored, ...data };
      return { ...stored };
    },
  };
  const eventsHandler = {
    publish(name, event) {
      calls.push({ op: "publish", name, event });
    },
  };
  return { calls, repository, eventsHandler, stored: () => stored };
}

/** What _generated/actions.js passes every action, with the fakes swapped in. */
function coreDeps({ repository, eventsHandler }) {
  return {
    ${c}Repository: repository,
    make${S},
    ${S}Events,
    assertCanAccess${S}: () => true,
    enforcePolicy,
    eventsHandler,
    makeEvent,
    applyActionSet,
    clock,
    handleServiceError,
    BusinessRuleError,
    ValidationError,${
    hasReferenceChecks(spec)
      ? `
    // A reference an action moves is re-checked by _generated/references.js,
    // which has its own derived tests; stubbed here so these measure the
    // action's own pipeline and need no other module's records.
    resolveReferences: async () => ({}),`
      : ""
  }
  };
}

describe(${JSON.stringify(title)}, () => {
${blocks.join("\n\n")}
});
`;
}

/* ---------- references, referenced-by, copy sync and lookup (design §3) ---------- */

/**
 * A target record the ref accepts: its id, the lifecycle fields the checks
 * read, every copy source and — for a `within` ref — the partner field the
 * target must agree on.
 */
function targetRecordLiteral(spec, ref, index) {
  const target = spec.refTargets[ref.target];
  const record = { [target.naming.idField]: `${ref.name}-${index}` };
  if (target.statuses) {
    record.status = ref.refStatus ? ref.refStatus[0] : target.statuses[0];
  }
  record.isArchived = false;
  for (const { source } of ref.copy || []) {
    const field = (target.fields || []).find((f) => f.name === source);
    record[source] = field ? fixtureValue(field) : "value";
  }
  // The partner's value on this record's own write (see BASE below).
  if (ref.within) record[ref.within] = `${ref.within}-1`;
  return record;
}

/** A target status the ref refuses, or null when it accepts every one. */
function refusedStatus(spec, ref) {
  if (!ref.refStatus) return null;
  const statuses = spec.refTargets[ref.target].statuses || [];
  return statuses.find((status) => !ref.refStatus.includes(status)) ?? null;
}

/**
 * Drives the module's own `_generated/references.js`, `referencedBy.js` and
 * `copySync.js` with in-memory repositories (through their optional
 * `repositories` argument), and the lookup query with `buildMakeLookup` from
 * core. Always written: every module has all three derived files, and every
 * module with a read permission has `GET /lookup`.
 *
 * Only the mechanical guarantees, as everywhere in tests/_generated: what the
 * spec says must be refused, copied, counted and returned. The database
 * behaviour behind these fakes (the archive filter, the regex escaping in
 * `searchPrefix`) belongs to core and is tested there.
 */
function generateReferencesTest(spec) {
  const { naming } = spec;
  const S = naming.singular;
  const c = naming.camelSingular;
  const coreTestPath = spec.coreTestPath || "../../../../core";
  const refs = (spec.refFields || []).filter((ref) => ref.check && !ref.hierarchyDepth && !ref.authorizeLink);
  const entries = spec.referencedBy || [];
  const labels = referencedByLabels(entries);
  const deleteRestricted = entries
    .map((entry, index) => ({ ...entry, label: labels[index] }))
    .filter((entry) => entry.onDelete === "restrict");
  const archiveRestricted = entries
    .map((entry, index) => ({ ...entry, label: labels[index] }))
    .filter((entry) => entry.onArchive === "restrict");
  const syncs = hasCopySync(spec) ? spec.refFields.filter((ref) => ref.mode === "sync") : [];
  const lookup = lookupAction(spec);

  const coreImports = [
    ...(syncs.length ? ["eventsHandler"] : []),
    ...(lookup ? ["buildMakeLookup", "enforcePolicy"] : []),
  ];

  const header = [
    `const { resolveReferences, resolveReferencesMany } = require("../../_generated/references");`,
    `const { assertNotReferenced } = require("../../_generated/referencedBy");`,
    `const { subscriptions } = require("../../_generated/copySync");`,
    ...(syncs.length ? [`const { ${S}Events } = require("../../events");`] : []),
    ...(coreImports.length
      ? [`const { ${coreImports.join(", ")} } = require(${JSON.stringify(coreTestPath)});`]
      : []),
  ].join("\n");

  const blocks = [];

  /* ---------- what the spec declares ---------- */

  const declares = [];
  if (!refs.length || !entries.length) {
    // Every no-op assertion runs against UNTOUCHABLE rather than the real
    // repositories: a generated file left stale by a command that forgot to
    // refresh it would otherwise reach another module's mongoose model and
    // hang the suite on a buffering timeout instead of failing.
    declares.push(`  /**
   * A repositories override whose every access throws. Passing it proves the
   * function queried nothing — and keeps this test from ever reaching a real
   * repository if the file is stale.
   */
  const UNTOUCHABLE = new Proxy(
    {},
    {
      get(_target, key) {
        throw new Error(\`nothing should be queried here, but \${String(key)} was\`);
      },
    }
  );`);
  }
  if (!refs.length) {
    const label = spec.refFields?.some(ref => ref.authorizeLink)
      ? "defers junction authorization to the audited write transaction"
      : spec.refFields?.some(ref => ref.hierarchyDepth)
      ? "defers parent checks to the audited write transaction"
      : "declares no reference fields, so nothing is resolved";
    declares.push(`  it("${label}", async () => {
    await expect(
      resolveReferences({ next: {}, repositories: UNTOUCHABLE })
    ).resolves.toEqual({});
    await expect(
      resolveReferencesMany([{}, {}], { repositories: UNTOUCHABLE })
    ).resolves.toEqual([{}, {}]);
  });`);
  }
  if (!entries.length) {
    declares.push(`  it("is referenced by nothing, so neither archive nor delete is guarded", async () => {
    for (const operation of ["delete", "archive"]) {
      await expect(
        assertNotReferenced({ id: "x", operation, repositories: UNTOUCHABLE })
      ).resolves.toBeUndefined();
    }
  });`);
  }
  if (!syncs.length) {
    declares.push(`  it("declares no synced copies, so it subscribes to nothing", () => {
    expect(subscriptions).toEqual([]);
  });`);
  }
  if (declares.length) blocks.push(declares.join("\n\n"));

  /* ---------- references ---------- */

  if (refs.length) {
    const base = {};
    for (const ref of refs) {
      base[ref.name] = ref.array ? [`${ref.name}-1`] : `${ref.name}-1`;
    }

    // One record per ref, plus a second record for every ref another ref
    // uses as its `within` partner (the update that moves only the partner).
    const partners = new Set(refs.map((ref) => ref.within).filter(Boolean));
    const records = {};
    for (const ref of refs) {
      (records[ref.target] ||= []).push(targetRecordLiteral(spec, ref, 1));
      if (partners.has(ref.name)) {
        records[ref.target].push(targetRecordLiteral(spec, ref, 2));
      }
    }

    const copies = {};
    for (const ref of refs) {
      const record = targetRecordLiteral(spec, ref, 1);
      for (const { local, source } of ref.copy || []) copies[local] = record[source] ?? null;
      if (ref.mode === "sync") (copies._copyVersions ||= {})[ref.name] = {
        targetId: record[spec.refTargets[ref.target].naming.idField], version: record.version ?? 1,
      };
    }

    const table = refs.map((ref) => ({
      field: ref.name,
      target: ref.target,
      array: Boolean(ref.array),
      id: `${ref.name}-1`,
      idField: spec.refTargets[ref.target].naming.idField,
      // Each case drives one ref in isolation, and a `within` ref is only
      // meaningful alongside the partner it is judged against.
      within: ref.within || null,
      restricted: Boolean(ref.refStatus?.length || ref.within),
    }));

    const statusRefs = refs
      .filter((ref) => refusedStatus(spec, ref))
      .map((ref) => ({
        field: ref.name,
        target: ref.target,
        array: Boolean(ref.array),
        id: `${ref.name}-1`,
        idField: spec.refTargets[ref.target].naming.idField,
        within: ref.within || null,
        allowed: ref.refStatus,
        refused: refusedStatus(spec, ref),
      }));

    const withinRefs = refs
      .filter((ref) => ref.within)
      .map((ref) => ({
        field: ref.name,
        target: ref.target,
        array: Boolean(ref.array),
        id: `${ref.name}-1`,
        idField: spec.refTargets[ref.target].naming.idField,
        within: ref.within,
        moved: `${ref.within}-2`,
      }));

    const targetIdFields = Object.fromEntries(
      [...new Set(refs.map((ref) => ref.target))].map((target) => [
        target,
        spec.refTargets[target].naming.idField,
      ])
    );

    blocks.push(`  const BASE = ${JSON.stringify(base, null, 2).replace(/\n/g, "\n  ")};

  /** Every target record the checks above accept, keyed by module path. */
  const RECORDS = ${JSON.stringify(records, null, 2).replace(/\n/g, "\n  ")};

  const TARGET_IDS = ${JSON.stringify(targetIdFields, null, 2).replace(/\n/g, "\n  ")};

  /**
   * In-memory target repositories, passed through the \`repositories\`
   * argument the derived files accept for exactly this. \`includeArchived\`
   * is honoured, as the real repository does, so an archived target reads
   * as missing.
   */
  function fakeTargets(records) {
    const calls = [];
    const repositories = {};
    for (const [target, idField] of Object.entries(TARGET_IDS)) {
      repositories[target] = {
        async findByIds(ids, options = {}) {
          calls.push({ target, ids: [...ids], options });
          return (records[target] || []).filter(
            (record) =>
              ids.includes(record[idField]) && (options.includeArchived || !record.isArchived)
          );
        },
      };
    }
    return { repositories, calls };
  }

  async function resolve({ next, previous = null, records = RECORDS }) {
    const { repositories, calls } = fakeTargets(records);
    const copies = await resolveReferences({ next, previous, repositories });
    return { copies, calls };
  }

  async function refusal(args) {
    try {
      await resolve(args);
      return null;
    } catch (error) {
      return error;
    }
  }

  /** RECORDS with one target's record swapped for \`record\`. */
  function seeded(target, idField, record) {
    return {
      ...RECORDS,
      [target]: (RECORDS[target] || [])
        .filter((existing) => existing[idField] !== record[idField])
        .concat([record]),
    };
  }

  const REFS = ${JSON.stringify(table, null, 2).replace(/\n/g, "\n  ")};

  const withinOf = (field) => (REFS.find((entry) => entry.field === field) || {}).within || null;

  /**
   * A write carrying one ref alone, plus the \`within\` partners it is judged
   * against. \`resolveReferences\` throws on the first failing ref in REFS
   * order, so a case that set every ref at once would report whichever ref
   * happens to be declared first rather than the one it is about — and
   * changing one ref's value is exactly what makes a ref that names it as its
   * \`within\` partner wrong.
   */
  function only(ref, id) {
    const next = { [ref.field]: ref.array ? [id] : id };
    const seen = new Set([ref.field]);
    for (let partner = ref.within; partner && !seen.has(partner); partner = withinOf(partner)) {
      seen.add(partner);
      next[partner] = BASE[partner];
    }
    return next;
  }

  describe.each(REFS.map((ref) => [ref.field, ref]))("%s", (_field, ref) => {
    it("refuses an id no record carries", async () => {
      const error = await refusal({ next: only(ref, "nowhere") });
      expect(error).not.toBeNull();
      expect(error.name).toBe("BusinessRuleError");
      expect(error.message).toBe(ref.restricted
        ? \`\${ref.field} reference is unavailable\`
        : \`\${ref.field} nowhere does not exist\`);
    });

    it("refuses an archived target — it reads as missing", async () => {
      const archived = { ...RECORDS[ref.target].find((r) => r[ref.idField] === ref.id), isArchived: true };
      const error = await refusal({
        next: only(ref, ref.id),
        records: seeded(ref.target, ref.idField, archived),
      });
      expect(error).not.toBeNull();
      expect(error.message).toBe(ref.restricted
        ? \`\${ref.field} reference is unavailable\`
        : \`\${ref.field} \${ref.id} does not exist\`);
    });
  });

  it("returns every copied value from the target it points at", async () => {
    const { copies } = await resolve({ next: BASE });
    expect(copies).toEqual(${JSON.stringify(copies)});
  });

  it("queries each target once for a bulk create, however many items", async () => {
    const { repositories, calls } = fakeTargets(RECORDS);
    const many = await resolveReferencesMany([{ ...BASE }, { ...BASE }], { repositories });
    expect(many).toEqual([${JSON.stringify(copies)}, ${JSON.stringify(copies)}]);
    expect(calls).toHaveLength(Object.keys(TARGET_IDS).length);
  });

  it("does not query a reference the update leaves alone", async () => {
    const { calls } = await resolve({ next: {}, previous: { ...BASE } });
    expect(calls).toEqual([]);
  });
${
  statusRefs.length
    ? `
  const STATUS_REFS = ${JSON.stringify(statusRefs, null, 2).replace(/\n/g, "\n  ")};

  describe.each(STATUS_REFS.map((ref) => [ref.field, ref]))("%s status", (_field, ref) => {
    it("refuses a target outside the statuses the spec allows", async () => {
      const wrong = {
        ...RECORDS[ref.target].find((r) => r[ref.idField] === ref.id),
        status: ref.refused,
      };
      const error = await refusal({
        next: only(ref, ref.id),
        records: seeded(ref.target, ref.idField, wrong),
      });
      expect(error).not.toBeNull();
      expect(error.name).toBe("BusinessRuleError");
      // An in-memory test carries no authenticated request principal.
      expect(error.message).toBe(\`\${ref.field} reference is unavailable\`);
    });
  });
`
    : ""
}${
  withinRefs.length
    ? `
  const WITHIN_REFS = ${JSON.stringify(withinRefs, null, 2).replace(/\n/g, "\n  ")};

  describe.each(WITHIN_REFS.map((ref) => [ref.field, ref]))("%s within", (_field, ref) => {
    it("refuses a target that belongs to a different partner record on create", async () => {
      const elsewhere = {
        ...RECORDS[ref.target].find((r) => r[ref.idField] === ref.id),
        [ref.within]: "elsewhere",
      };
      const error = await refusal({
        next: only(ref, ref.id),
        records: seeded(ref.target, ref.idField, elsewhere),
      });
      expect(error).not.toBeNull();
      expect(error.message).toBe(\`\${ref.field} reference is unavailable\`);
    });

    it("re-checks it when an update moves only the partner reference", async () => {
      // The reference itself is untouched; its partner moving is what makes
      // the stored target wrong.
      const error = await refusal({
        next: { [ref.within]: ref.moved },
        previous: only(ref, ref.id),
      });
      expect(error).not.toBeNull();
      expect(error.message).toBe(\`\${ref.field} reference is unavailable\`);
    });
  });
`
    : ""
}`);
  }

  /* ---------- referenced-by ---------- */

  if (entries.length) {
    const referrers = entries.map((entry, index) => ({
      module: entry.module,
      field: entry.field,
      label: labels[index],
      onDelete: entry.onDelete,
      onArchive: entry.onArchive,
    }));
    const guardId = `${c}-1`;
    const message = (restricted) => restricted.some(entry => entry.authorizeLink)
      ? "Record still has dependent references." :
      `${c} ${guardId} is referenced by ${restricted
        .map((entry, index) => `${index + 1} ${entry.label}`)
        .join(", ")}`;

    blocks.push(`  const REFERRERS = ${JSON.stringify(referrers, null, 2).replace(/\n/g, "\n  ")};
  const GUARD_ID = ${JSON.stringify(guardId)};

  /**
   * One counting repository per referring module, keyed as
   * \`_generated/referencedBy.js\` keys them. \`counts\` is keyed
   * \`<module>.<field>\`, so two modules referring through the same field
   * name stay distinct.
   */
  function fakeReferrers(counts = {}) {
    const calls = [];
    const repositories = {};
    for (const module of [...new Set(REFERRERS.map((entry) => entry.module))]) {
      repositories[module] = {
        async countWhere(filter, options = {}) {
          const field = Object.keys(filter)[0];
          calls.push({ module, field, id: filter[field], options });
          return counts[\`\${module}.\${field}\`] || 0;
        },
      };
    }
    return { repositories, calls };
  }

  async function guard(operation, counts) {
    const { repositories, calls } = fakeReferrers(counts);
    const error = await assertNotReferenced({
      id: GUARD_ID,
      operation,
      repositories,
    }).then(() => null, (error_) => error_);
    return { error, calls };
  }

  describe("referenced-by guards", () => {
    it("allows both operations while nothing refers to this ${c}", async () => {
      expect((await guard("delete", {})).error).toBeNull();
      expect((await guard("archive", {})).error).toBeNull();
    });
${
  deleteRestricted.length
    ? `
    it("refuses a delete while other records reference this ${c}, ${deleteRestricted.some(entry => entry.authorizeLink) ? "hiding the link counts" : "naming the counts"}", async () => {
      const restricted = REFERRERS.filter((entry) => entry.onDelete === "restrict");
      const counts = Object.fromEntries(
        restricted.map((entry, index) => [\`\${entry.module}.\${entry.field}\`, index + 1])
      );
      const { error, calls } = await guard("delete", counts);
      expect(error).not.toBeNull();
      expect(error.name).toBe("BusinessRuleError");
      expect(error.message).toBe(${JSON.stringify(message(deleteRestricted))});
      // Only the restricting refs are counted, and a delete counts archived
      // referrers too — the record would be gone for them as well.
      expect(calls.map((call) => [call.module, call.field])).toEqual(
        restricted.map((entry) => [entry.module, entry.field])
      );
      for (const call of calls) expect(call.options.includeArchived).toBe(true);
      for (const call of calls) expect(call.id).toBe(GUARD_ID);
    });`
    : `
    it("refuses no delete — every reference to this ${c} allows it", async () => {
      const counts = Object.fromEntries(
        REFERRERS.map((entry) => [\`\${entry.module}.\${entry.field}\`, 9])
      );
      const { error, calls } = await guard("delete", counts);
      expect(error).toBeNull();
      expect(calls).toEqual([]);
    });`
}
${
  archiveRestricted.length
    ? `
    it("refuses an archive only for refs declaring onArchive restrict, counting live referrers", async () => {
      const restricted = REFERRERS.filter((entry) => entry.onArchive === "restrict");
      const counts = Object.fromEntries(
        REFERRERS.map((entry, index) => [\`\${entry.module}.\${entry.field}\`, index + 1])
      );
      const { error, calls } = await guard("archive", counts);
      expect(error).not.toBeNull();
      expect(error.name).toBe("BusinessRuleError");
      expect(calls.map((call) => [call.module, call.field])).toEqual(
        restricted.map((entry) => [entry.module, entry.field])
      );
      for (const call of calls) expect(call.options.includeArchived).toBe(false);
    });`
    : `
    it("never refuses an archive — no reference to this ${c} restricts one", async () => {
      const counts = Object.fromEntries(
        REFERRERS.map((entry) => [\`\${entry.module}.\${entry.field}\`, 9])
      );
      const { error, calls } = await guard("archive", counts);
      expect(error).toBeNull();
      expect(calls).toEqual([]);
    });`
}
  });`);
  }

  /* ---------- copy sync ---------- */

  if (syncs.length) {
    const syncTable = syncs.map((ref) => ({
      field: ref.name,
      targetIdField: spec.refTargets[ref.target].naming.idField,
      copy: ref.copy.map(({ local, source }) => ({ local, source })),
    }));
    // A ref pointing back at this module is the one case where the target's
    // event names *are* this module's: only then can subscribing to
    // COPIES_SYNCED loop, and only then is asserting that it does not mean
    // anything.
    const selfSync = syncs.some((ref) => ref.target === spec.modulePath);

    blocks.push(`  const SYNCS = ${JSON.stringify(syncTable, null, 2).replace(/\n/g, "\n  ")};

  describe("copy sync", () => {
    /**
     * One handler per sync ref, subscribed to each of its target's events
     * that could have changed a copied field — keyed by the ref it belongs
     * to, not by position: a target that publishes no such event (no update,
     * no changeStatus, no custom action) contributes no subscription at all,
     * and the ref is a snapshot in practice. \`kimepop doctor\` reports that
     * degradation; here there is simply nothing to drive.
     */
    const handles = new Map();
    for (const entry of subscriptions) {
      if (!handles.has(entry.field)) handles.set(entry.field, entry.handle);
    }

    it("subscribes each synced reference's own handler to its target's events", () => {
      const declared = SYNCS.map((sync) => sync.field);
      for (const entry of subscriptions) {
        expect(declared).toContain(entry.field);
        expect(typeof entry.eventName).toBe("string");
        expect(entry.eventName.length).toBeGreaterThanOrEqual(1);
        // All of one ref's events share the one handler.
        expect(entry.handle).toBe(handles.get(entry.field));
      }
      // \`eventNamesFor\` de-duplicates: no ref subscribes twice to one event.
      const pairs = subscriptions.map((entry) => \`\${entry.field} \${entry.eventName}\`);
      expect(new Set(pairs).size).toBe(pairs.length);
      expect(handles.size).toBeLessThanOrEqual(SYNCS.length);
    });
${
  selfSync
    ? `
    it("never follows its own COPIES_SYNCED — a sync of this module cannot loop", () => {
      for (const entry of subscriptions) {
        expect(entry.eventName).not.toBe(${S}Events.COPIES_SYNCED);
      }
    });
`
    : ""
}
    describe.each(SYNCS.map((sync) => [sync.field, sync]))(
      "%s",
      (_field, sync) => {
        const handle = handles.get(sync.field);
        // Nothing subscribed for this ref: its target publishes no event a
        // copy could follow, so there is no handler to exercise.
        const when = handle ? it : it.skip;
        /** This module's own repository, recording what the sync writes. */
        function fakeOwn(count) {
          const writes = [];
          return {
            writes,
            repositories: {
              ${c}Repository: {
                async syncCopies(filter, set, options) {
                  writes.push({ filter, set, options });
                  return { count };
                },
              },
            },
          };
        }

        const event = (values) => ({
          entity: {
            version: 2,
            [sync.targetIdField]: "target-1",
            ...Object.fromEntries(sync.copy.map(({ source }) => [source, values.after])),
          },
          previous: {
            [sync.targetIdField]: "target-1",
            ...Object.fromEntries(sync.copy.map(({ source }) => [source, values.before])),
          },
        });

        async function run(count, values) {
          const published = [];
          const listener = (payload) => published.push(payload);
          eventsHandler.subscribe(${S}Events.COPIES_SYNCED, listener);
          const { writes, repositories } = fakeOwn(count);
          try {
            await handle(event(values), { repositories });
          } finally {
            eventsHandler.off(${S}Events.COPIES_SYNCED, listener);
          }
          return { writes, published };
        }

        when("rewrites only the copied fields, never version", async () => {
          const { writes } = await run(2, { before: "before", after: "after" });
          expect(writes).toHaveLength(1);
          expect(writes[0].filter).toEqual({ [sync.field]: "target-1" });
          expect(writes[0].options.source).toEqual({ field: sync.field, targetId: "target-1", version: 2 });
          // The set is exactly the copies — which is also why it carries no
          // \`version\`.
          expect(Object.keys(writes[0].set).sort()).toEqual(
            sync.copy.map(({ local }) => local).sort()
          );
        });

        when("publishes COPIES_SYNCED once, with the rows it touched", async () => {
          const { published } = await run(2, { before: "before", after: "after" });
          expect(published).toHaveLength(1);
          expect(published[0].eventName).toBe(${S}Events.COPIES_SYNCED);
          expect(published[0].metadata).toMatchObject({
            field: sync.field,
            targetId: "target-1",
            count: 2,
          });
        });

        when("writes nothing when no copied field changed", async () => {
          const { writes, published } = await run(2, { before: "same", after: "same" });
          expect(writes).toEqual([]);
          expect(published).toEqual([]);
        });

        when("publishes nothing when no record needed rewriting", async () => {
          const { writes, published } = await run(0, { before: "before", after: "after" });
          expect(writes).toHaveLength(1);
          expect(published).toEqual([]);
        });
      }
    );
  });`);
  }

  /* ---------- lookup ---------- */

  if (lookup) {
    const display = spec.display && spec.display.length ? spec.display : [naming.idField];
    const d0 = display[0];
    const id = naming.idField;
    // When the spec has no string field to label a record by, `display` is
    // the id field itself — then the label *is* the id and there is no
    // separate column to seed, so the prefix cases search ids instead.
    const labelsAreIds = d0 === id;
    const dotQuery = labelsAreIds ? "look-dot" : "a.";
    const manyQuery = labelsAreIds ? "look-" : "Prefixed";
    const dotLabel = labelsAreIds ? "look-dot" : "a.b";
    blocks.push(`  describe("lookup", () => {
    /**
     * Two labels a regex-special prefix must tell apart, an archived record,
     * a record the policy will deny, and more than 20 sharing a prefix.
     */
    const LOOKUP_RECORDS = [
      { id: "look-dot", label: "a.b" },
      { id: "look-any", label: "axb" },
      { id: "look-archived", label: "Archived label", isArchived: true },
      { id: "look-denied", label: "Denied label" },
      ...Array.from({ length: 22 }, (_, index) => ({
        id: \`look-\${index + 1}\`,
        label: \`Prefixed \${String(index + 1).padStart(2, "0")}\`,
      })),
    ].map(({ id, label, isArchived = false }) => ({
      ${JSON.stringify(id)}: id,${labelsAreIds ? "" : `
      ${JSON.stringify(d0)}: label,`}${
      spec.statuses ? `
      status: ${JSON.stringify(spec.statuses[0])},` : ""
    }
      isArchived,
    }));

    /**
     * \`buildMakeLookup\` from core with this module's display fields and an
     * in-memory repository. \`searchPrefix\` is a literal, case-insensitive
     * prefix match, which is the contract the real repository implements by
     * anchoring and regex-escaping \`q\` — so a \`q\` full of metacharacters
     * must match only a label that literally starts with it.
     */
    function makeLookup({ deny = [] } = {}) {
      const calls = [];
      const repository = {
        async findByIds(ids, options = {}) {
          calls.push({ op: "findByIds", ids: [...ids], options });
          return LOOKUP_RECORDS.filter(
            (record) =>
              ids.includes(record[${JSON.stringify(id)}]) &&
              (options.includeArchived || !record.isArchived)
          );
        },
        async searchPrefix(field, q, options = {}) {
          calls.push({ op: "searchPrefix", field, q, options });
          return LOOKUP_RECORDS.filter(
            (record) =>
              !record.isArchived &&
              String(record[field] ?? "").toLowerCase().startsWith(String(q).toLowerCase())
          )
            .sort((a, b) => String(a[field]).localeCompare(String(b[field])))
            .slice(0, options.stream ? undefined : options.limit);
        },
      };
      return {
        calls,
        lookup: buildMakeLookup({
          repository,
          idField: ${JSON.stringify(id)},
          display: ${JSON.stringify(display)},
          hasStatus: ${Boolean(spec.statuses)},
          policy: (_actor, record) => !deny.includes(record[${JSON.stringify(id)}]),
          enforcePolicy,
        }),
      };
    }

    const ACTOR = { userId: "u1" };

    it("resolves ids in the order asked, archived records included", async () => {
      const { lookup } = makeLookup();
      const { data } = await lookup({ actor: ACTOR, input: { ids: "look-archived,look-dot" } });
      expect(data.map((item) => item.id)).toEqual(["look-archived", "look-dot"]);
      expect(data[0].isArchived).toBe(true);
      expect(data[1].isArchived).toBe(false);
      expect(data[1].label).toBe(${JSON.stringify(dotLabel)});
      expect("status" in data[0]).toBe(${Boolean(spec.statuses)});
    });

    it("omits a record the policy denies rather than refusing the request", async () => {
      const { lookup } = makeLookup({ deny: ["look-denied"] });
      const { data } = await lookup({ actor: ACTOR, input: { ids: "look-denied,look-dot" } });
      expect(data.map((item) => item.id)).toEqual(["look-dot"]);
    });

    it("prefix-searches the first display field, passing q through untouched", async () => {
      const { lookup, calls } = makeLookup();
      await lookup({ actor: ACTOR, input: { q: ${JSON.stringify(dotQuery)} } });
      // What this module is responsible for: q reaches searchPrefix exactly as
      // asked, on the first display field. Turning a regex-special q into a
      // literal prefix is the repository's job, and core tests it there.
      expect(calls[0]).toMatchObject({ op: "searchPrefix", field: ${JSON.stringify(d0)}, q: ${JSON.stringify(dotQuery)} });
      expect(calls).toHaveLength(1);
    });

    it("asks for at most 20 matches", async () => {
      const { lookup, calls } = makeLookup();
      const { data } = await lookup({ actor: ACTOR, input: { q: ${JSON.stringify(manyQuery)} } });
      expect(calls[0].options.limit).toBe(20);
      expect(data).toHaveLength(20);
    });

    it("refuses a request that is not exactly one of ids or q", async () => {
      const { lookup } = makeLookup();
      await expect(lookup({ actor: ACTOR, input: {} })).rejects.toThrow(
        "lookup takes exactly one of ids or q."
      );
      await expect(
        lookup({ actor: ACTOR, input: { ids: "look-dot", q: "a" } })
      ).rejects.toThrow("lookup takes exactly one of ids or q.");
    });
  });`);
  }

  return `${header}

describe(${JSON.stringify(`${c} references — derived from the spec`)}, () => {
${blocks.join("\n\n")}
});
`;
}

module.exports = {
  generateEntityFixture,
  generateEntityTest,
  generateValidatorTest,
  generateRoutesTest,
  generateEventsTest,
  generateActionsTest,
  generateReferencesTest,
};
