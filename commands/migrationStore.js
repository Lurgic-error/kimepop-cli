const fs = require("node:fs");
const path = require("node:path");
const { UserError } = require("../utils/project");
const ledger = require("../templates/core/db/revisions");
const receipts = "_request_receipts";

module.exports = async function withDatabase({ local, layout: { driver } }, action, run) {
  if (process.env.KIMEPOP_TENANT_MODE === undefined) local("dotenv").config({ path: path.resolve(".env"), quiet: true });
  if (process.env.DB_DRIVER && process.env.DB_DRIVER !== driver)
    throw new UserError("DB_DRIVER differs from the project.");
  const uri =
    driver === "mongodb"
      ? process.env.MONGO_URI
      : process.env.DATABASE_URL || (process.env.KIMEPOP_TENANT_MODE === undefined && driver === "sqlite" && "app.db");
  if (!uri) throw new UserError("Configure a dedicated database first.");
  if (driver === "mongodb") {
    const { mongo } = local("mongoose");
    const client = new mongo.MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
    try {
      await client.connect();
      const db = client.db();
      const hello = await db.admin().command({ hello: 1 });
      if (
        ["admin", "local", "config"].includes(db.databaseName) ||
        (!hello.setName && hello.msg !== "isdbgrid")
      )
        throw new UserError("Use a dedicated database on a replica set or mongos.");
      return await client.withSession((session) =>
        session.withTransaction(
          () =>
            run({
              history: () => ledger.historyMongo(db, session),
              record: (event) => db.collection(ledger.mongoBucket).insertOne(event, { session }),
              receiptScope: () => [client.options.hosts.map(String), db.databaseName],
              async receipts(read) {
                const cursor = db.collection(receipts).find({}, { session }).sort({ _id: 1 });
                try {
                  for await (const row of cursor) await read(row._id, row.data);
                } finally {
                  await cursor.close();
                }
              },
              async removeReceipt(key, data) {
                if (action !== "prune-receipts") return false;
                const result = await db.collection(receipts).deleteOne({ _id: key, data }, { session });
                return result.deletedCount === 1;
              },
              async visit(collection, check, review) {
                const cursor = db.collection(collection).find({}, { session });
                if (review) cursor.sort({ _id: 1 });
                try {
                  for await (const row of cursor) {
                    review?.update(mongo.BSON.serialize(row));
                    check(row);
                  }
                } finally {
                  await cursor.close();
                }
              },
            }),
          { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
        ),
      );
    } finally {
      await client.close();
    }
  }
  const initialize = action === "apply" && !process.env.KIMEPOP_REVIEWED_DATA;
  if (driver === "sqlite" && !initialize && !fs.existsSync(uri))
    throw new UserError("SQLite database not found.");
  const config = { driver, uri, mysqlPublicKey: process.env.MYSQL_SERVER_PUBLIC_KEY_FILE };
  const sql = local("./src/core/db/sql");
  const work = (tx) =>
    run({
      history: () => ledger.historySQL(tx),
      relational: (plans, install) => require("../templates/core/db/relational").reconcile(tx, driver, plans, install),
      record: (event) =>
        tx("kp_documents").insert({
          collection: ledger.sqlBucket,
          record: event._id,
          payload: JSON.stringify(event),
        }),
      receiptScope() {
        if (driver === "sqlite") return fs.realpathSync(uri);
        const { protocol, host, pathname } = new URL(uri);
        return [protocol, host, pathname];
      },
      receipts(read) {
        return this.visit(receipts, (data, key) => read(key, data));
      },
      async removeReceipt(key, data) {
        if (action !== "prune-receipts") return false;
        const count = await tx("kp_documents")
          .where({ collection: receipts, record: key, payload: JSON.stringify(data) })
          .del();
        return count === 1;
      },
      async visit(collection, check, review) {
        let last;
        for (;;) {
          const query = tx("kp_documents")
            .where({ collection })
            .select("payload", "record")
            .orderBy("record")
            .limit(500);
          if (last !== undefined) query.where("record", ">", last);
          const rows = await query;
          for (const row of rows) {
            review?.update(JSON.stringify([row.record, row.payload]));
            const result = check(JSON.parse(row.payload), row.record);
            if (result) await result;
          }
          if (rows.length < 500) break;
          last = rows.at(-1).record;
        }
      },
    });
  if (action === "apply" || action === "rollback" || action === "prune-receipts") {
    await sql.connect(config, initialize);
    try {
      return await sql.transaction(work);
    } finally {
      await sql.disconnect();
    }
  }
  const connection =
    driver === "sqlite"
      ? { filename: uri, readonly: true, fileMustExist: true }
      : driver === "mysql" && config.mysqlPublicKey
        ? { uri, serverPublicKey: fs.readFileSync(config.mysqlPublicKey, "utf8") }
        : uri;
  const db = local("knex")({
    client: { sqlite: "better-sqlite3", postgres: "pg", mysql: "mysql2" }[driver],
    connection,
    useNullAsDefault: driver === "sqlite",
    // Knex joins isolation and read-only clauses with a space. MySQL
    // requires separate characteristics, so set isolation on checkout.
    ...(driver === "mysql"
      ? {
          pool: {
            afterCreate(conn, done) {
              conn.query("SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ", (err) => done(err, conn));
            },
          },
        }
      : {}),
  });
  try {
    return await db.transaction(
      async (tx) => {
        const guard = await tx("kp_documents").where({ collection: "_control", record: "write" }).first();
        if (guard?.payload !== "1") throw Error("Missing write guard");
        return work(tx);
      },
      driver === "sqlite"
        ? {}
        : driver === "mysql"
          ? { readOnly: true }
          : { isolationLevel: "repeatable read", readOnly: true },
    );
  } finally {
    await db.destroy();
  }
};
