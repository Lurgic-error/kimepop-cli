const test = require("node:test");
const assert = require("node:assert/strict");

const buildMakeRepository = require("../templates/core/builders/buildMakeRepository");

/**
 * Regression coverage for a core bug (not a users-module bug): a module that
 * sets `defaultProjection` to hide a sensitive field (CLAUDE.md §7.2 — an
 * actor snapshot, a hash, anything a client must never see) only had that
 * projection honoured on reads. `updateById`, `archiveById` and
 * `restoreById` returned the full document, unprojected, straight into a
 * controller response and an event payload.
 *
 * These tests assert on what the repository *returns*, not on source text:
 * a fake mongoose model applies the `projection` option the same way real
 * Mongo would (it deletes excluded keys before the "query" resolves), so a
 * passing test proves the field never reached the caller — not merely that
 * some line of code mentions its name.
 */

function projectDoc(doc, projection) {
  if (!doc || !projection) return doc ? { ...doc } : doc;
  const out = { ...doc };
  for (const [key, value] of Object.entries(projection)) {
    if (value === 0 || value === false) delete out[key];
  }
  return out;
}

/** A minimal fake mongoose model, just enough to exercise every write path. */
function makeFakeModel(seedDocs) {
  const store = new Map(seedDocs.map((d) => [d.widgetId, { ...d }]));

  function fakeQuery(run) {
    return {
      session() {
        return this;
      },
      lean() {
        return this;
      },
      exec: async () => run(),
    };
  }

  return {
    modelName: "widget",

    async create([data]) {
      const doc = { ...data };
      store.set(doc.widgetId, doc);
      // Mirrors real mongoose: Model.create(arrayOfDocs) resolves to an
      // array of documents, one per input.
      return [{ toObject: () => ({ ...doc }) }];
    },

    findOneAndUpdate(filter, update, options = {}) {
      assert.equal(options.returnDocument, "after");
      assert.equal(Object.hasOwn(options, "new"), false);
      return fakeQuery(() => {
        const found = [...store.values()].find((d) => d.widgetId === filter.widgetId);
        if (!found) return null;
        const merged = { ...found, ...(update.$set || {}) };
        store.set(found.widgetId, merged);
        // The real Mongo driver applies `options.projection` server-side —
        // the excluded field never crosses the wire. Mirroring that here is
        // what makes this test prove the fix, rather than merely exercise
        // the code path.
        return projectDoc(merged, options.projection);
      });
    },

    findOne(filter, projection) {
      return fakeQuery(() => {
        const found = [...store.values()].find((d) => d.widgetId === filter.widgetId);
        return projectDoc(found, projection);
      });
    },
  };
}

function handleRepositoryError(error) {
  throw error;
}

const SECRET_PROJECTION = { secret: 0 };

test("updateById applies defaultProjection to the returned document", async () => {
  const model = makeFakeModel([
    { widgetId: "w1", name: "old", secret: "shh", isArchived: false, version: 1 },
  ]);
  const repository = buildMakeRepository({
    model,
    idField: "widgetId",
    handleRepositoryError,
    defaultProjection: SECRET_PROJECTION,
  });

  const updated = await repository.updateById("w1", { name: "new" });

  assert.equal(updated.name, "new");
  assert.equal("secret" in updated, false, "a projected field must not survive updateById");
});

test("archiveById applies defaultProjection to the returned document", async () => {
  const model = makeFakeModel([
    { widgetId: "w1", name: "old", secret: "shh", isArchived: false, version: 1 },
  ]);
  const repository = buildMakeRepository({
    model,
    idField: "widgetId",
    handleRepositoryError,
    defaultProjection: SECRET_PROJECTION,
  });

  const archived = await repository.archiveById("w1", { isArchived: true });

  assert.equal(archived.isArchived, true);
  assert.equal("secret" in archived, false, "a projected field must not survive archiveById");
});

test("restoreById applies defaultProjection to the returned document", async () => {
  const model = makeFakeModel([
    { widgetId: "w1", name: "old", secret: "shh", isArchived: true, version: 2 },
  ]);
  const repository = buildMakeRepository({
    model,
    idField: "widgetId",
    handleRepositoryError,
    defaultProjection: SECRET_PROJECTION,
  });

  const restored = await repository.restoreById("w1", { isArchived: false });

  assert.equal(restored.isArchived, false);
  assert.equal("secret" in restored, false, "a projected field must not survive restoreById");
});

test("create applies defaultProjection to the returned document", async () => {
  const model = makeFakeModel([]);
  const repository = buildMakeRepository({
    model,
    idField: "widgetId",
    handleRepositoryError,
    defaultProjection: SECRET_PROJECTION,
  });

  const created = await repository.create({ widgetId: "w2", name: "fresh", secret: "shh" });

  assert.equal(created.name, "fresh");
  assert.equal("secret" in created, false, "a projected field must not survive create");
});

test("a module with no projection is completely unaffected (regression guard)", async () => {
  const model = makeFakeModel([
    { widgetId: "w1", name: "old", secret: "shh", isArchived: false, version: 1 },
  ]);
  const repository = buildMakeRepository({ model, idField: "widgetId", handleRepositoryError });

  const created = await repository.create({ widgetId: "w3", name: "fresh", secret: "visible" });
  const updated = await repository.updateById("w1", { name: "new" });

  assert.equal(created.secret, "visible", "no projection set must mean no behaviour change");
  assert.equal(updated.secret, "shh", "no projection set must mean no behaviour change");
});
