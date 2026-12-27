const path = require("node:path");
const { findSnippet, replaceSnippet } = require("./engine");

const connections = [
  [
    `const connectDatabase = () => sql.connect(config.database);`,
    `async function connectDatabase() {
  await sql.connect(config.database);
  try {
    await sql.verifySchema();
  } catch (error) {
    await sql.disconnect();
    throw error;
  }
}`,
  ],
  [
    `await mongoose.connect(config.database.uri, config.database.options);`,
    `await mongoose.connect(config.database.uri, config.database.options);
  try {
    await require("./core/db/revisions").verify(mongoose.connection.db, "mongodb");
  } catch (error) {
    await mongoose.disconnect();
    throw error;
  }`,
  ],
];
module.exports = {
  id: "verify-schema-revision",
  description: "Verify the active schema before starting the service",
  phase: "code",
  targets({ project }) {
    return [{ file: path.join(project.srcDir, "db.js") }];
  },
  isApplied(source) {
    return connections.some(([, after]) => findSnippet(source, after) !== null);
  },
  apply(source) {
    const matches = connections.filter(([before]) => findSnippet(source, before) !== null);
    if (matches.length !== 1) return null;
    return replaceSnippet(source, ...matches[0]);
  },
  manual() {
    return 'In src/db.js, after connecting and before serving, await sql.verifySchema() for SQL or await require("./core/db/revisions").verify(mongoose.connection.db, "mongodb") for MongoDB. Disconnect if verification fails.';
  },
};
