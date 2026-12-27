// Go MongoDB stores an opaque JSON document alongside its envelope. Only
// public index keys are projected into BSON. Updates match the reviewed
// payload and revision and never replace the actual business document.
const { randomUUID } = require("node:crypto");
const { isDeepStrictEqual } = require("node:util");
const { connect } = require("../gui/database");
const { UserError } = require("./project");

module.exports = async function mongoIndexes(ctx, operation) {
  const { config, bucket, desired, prefix } = ctx;
  return connect("mongodb", config, ctx.env, async (db) => {
    const docs = db.collection("kp_documents");
    const catalog = db.collection("kp_index_registry");
    const names = [...new Set(desired.flatMap((item) => Object.keys(item.fields)))];
    const hello = await db.admin().command({ hello: 1 });
    if (!hello.setName && hello.msg !== "isdbgrid")
      throw new UserError("Use a replica set or mongos for Go MongoDB.");
    const physical = async () =>
      new Map(
        (await docs.listIndexes().toArray()).filter((i) => i.name.startsWith(prefix)).map((i) => [i.name, i]),
      );
    const registry = async () =>
      catalog
        .find({ name: { $regex: "^" + prefix } }, { projection: { _id: 0 } })
        .sort({ name: 1 })
        .toArray();
    let snapshot;
    const rows = async () => {
      snapshot = (await docs.find({ bucket }).sort({ _id: 1 }).limit(10001).toArray()).map((doc) => {
        const value = JSON.parse(doc.data.payload);
        const indexed = Object.fromEntries(
          names.filter((name) => value[name] != null).map((name) => [name, value[name]]),
        );
        return { id: doc._id, value, indexed, doc, version: doc };
      });
      return snapshot;
    };
    const projection = ({ doc, indexed }) => !isDeepStrictEqual(doc.indexed || {}, indexed);
    async function install(plan) {
      const updates = snapshot.filter(projection).map(({ id, doc, indexed }) => ({
        updateOne: {
          filter: { _id: id, bucket, "data.revision": doc.data.revision, "data.payload": doc.data.payload },
          update: names.length ? { $set: { indexed } } : { $unset: { indexed: "" } },
        },
      }));
      if (updates.length) {
        const session = db.client.startSession();
        try {
          await session.withTransaction(async () => {
            const result = await docs.bulkWrite(updates, { session });
            if (result.matchedCount !== updates.length)
              throw new UserError("Records changed since review. Inspect again.");
          });
        } finally {
          await session.endSession();
        }
      }
      for (const item of plan.create) {
        const keys = Object.entries(item.fields).map(([name, dir]) => ["indexed." + name, dir]);
        const partialFilterExpression = { bucket };
        if (item.unique) for (const [field] of keys) partialFilterExpression[field] = { $exists: true };
        await docs.createIndex(keys, { name: item.name, unique: item.unique, partialFilterExpression });
        const fingerprint = ctx.digest((await physical()).get(item.name));
        await catalog.replaceOne({ _id: item.name }, { ...item, fingerprint }, { upsert: true });
      }
      for (const item of plan.drop) {
        const owner = await catalog.findOne({ _id: item.name });
        if (!owner || owner.fingerprint !== ctx.digest((await physical()).get(item.name)))
          throw new UserError("The index changed during installation. Inspect again.");
        await docs.dropIndex(item.name);
        await catalog.deleteOne({ _id: item.name });
      }
    }
    if (!ctx.apply) return operation({ registry, physical, rows, projection, install });
    const lease = { _id: "lock:" + prefix, owner: randomUUID() };
    await catalog.insertOne(lease);
    try {
      return await operation({ registry, physical, rows, projection, install });
    } finally {
      await catalog.deleteOne(lease);
    }
  });
};
