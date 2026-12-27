// A write rechecks the same private review inside the locked transaction.
// A separate status lookup verifies the committed journal entry and file.
// No method changes a service connection, access policy or deployment.
const { isDeepStrictEqual: same } = require("node:util");
const { UserError } = require("../utils/project");
const { digest } = require("./settings");
const { connection, withLease, maxBytes, maxRows } = require("./tenant-node-storage");
const { contract, split, counts, journal } = require("./tenant-node-data");
const archive = require("./tenant-node-archive");

function changed() {
  throw new UserError("The isolated deployment, archive or records changed. Review this tenant again.");
}
function binding(target, entry) {
  return digest([target.profile, target.revision, entry.id, entry.plan]);
}

async function transfer(target, { approve, recover } = {}) {
  const { node, summary } = target;
  const { dir, active, copy, key } = node;
  const model = contract(target);
  const name = target.archive;
  return withLease(dir, Boolean(approve), async (check) => {
    const visit = async (db, owner) => {
      const snapshot = await db.read();
      const { rows: stored, events, history } = split(snapshot, model);
      if (copy && !recover && (stored.length || events.size))
        throw new UserError("Use a separate, empty and migrated destination without a previous transfer.");
      const scope = [...model.scope, db.indexes];
      const incoming = copy || recover ? archive.load(name, key, scope) : undefined;
      if (!incoming) archive.unused(name);
      const rows = incoming?.rows ?? stored;
      const values = {
        ...summary,
        ...counts(rows, model),
        ...(copy && incoming.proof),
      };
      const plan = digest(values);
      const proof = incoming?.proof;
      if (recover) {
        const event = events.get(recover.id);
        if (
          !event ||
          event.binding !== binding(target, recover) ||
          event.action !== summary.action ||
          event.sha256 !== proof.sha256 ||
          event.bytes !== proof.bytes ||
          plan !== recover.plan ||
          (copy && !same(stored, rows))
        )
          changed();
        return { ...values, ...proof };
      }

      // Include destination history, the write guard and room for the
      // transaction-local receipt in the bounded preflight.
      const finalRows = copy ? snapshot.concat(rows) : snapshot;
      if (
        finalRows.length >= maxRows ||
        finalRows.reduce((n, row) => n + row.reduce((a, s) => a + Buffer.byteLength(s), 0), 0) >
          maxBytes - 1024
      )
        throw new UserError("The transfer and its journal entry exceed the offline database limits.");
      const body = copy ? null : archive.serialize(rows);
      const approval = digest([target.revision, db.identity, owner, db.indexes, history, plan, snapshot]);
      if (!approve) return { approval, values };
      if (approve.approval !== approval || approve.plan !== plan) changed();
      const encrypted = copy ? null : archive.seal(body, key, scope);
      check();
      approve.recheck();
      const evidence = copy ? proof : archive.evidence(encrypted);
      if (copy) {
        // Only the destination transaction can change. The verified active
        // tenant stays read-only, including its migration and access history.
        await db.insert(rows);
      }
      const event = {
        id: approve.id,
        action: summary.action,
        at: new Date().toISOString(),
        binding: binding(target, approve),
        ...evidence,
      };
      await db.insert([[journal, event.id, JSON.stringify(event)]]);
      const after = split(await db.read(), model);
      if (
        !same(after.events.get(event.id), event) ||
        after.events.size !== events.size + 1 ||
        after.history !== history ||
        !same(after.rows, rows)
      )
        changed();
      check();
      approve.recheck();
      if (!copy) archive.save(name, encrypted, approve.submitted);
      if (!same(archive.load(name, key, scope).proof, evidence)) changed();
      approve.submitted();
      return { values, evidence };
    };
    // Hold the receiving host's read-only connection through the transaction
    // to bind the deployment and verify its current revision separately.
    return connection(node, active, Boolean(approve && !copy), async (db) => {
      if (!copy) return visit(db);
      const { history } = split(await db.read(), model);
      return connection(node, copy, Boolean(approve), (target) =>
        visit(target, [db.identity, db.indexes, history]),
      );
    });
  });
}

module.exports = async function run(target, options) {
  try {
    return await transfer(target, options);
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError(
      "Cannot verify this transfer. Check the isolated deployment, database grants, migration state and archive.",
    );
  }
};
