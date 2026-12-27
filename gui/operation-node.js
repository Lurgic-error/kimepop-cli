// Runs only as a child of the console host in a trusted generated project.
const { createRequire } = require("node:module");
const path = require("node:path");
const fs = require("node:fs");
const project = createRequire(path.resolve("package.json"));
function send(data) {
  try {
    fs.writeSync(3, JSON.stringify(data) + "\n");
  } catch {
    /* Console disconnected. */
  }
}
async function start() {
  const policy =
    process.argv[2] === "verify" ? {} : JSON.parse(process.env.KIMEPOP_SIGNED_RESPONSE_POLICY || "{}");
  delete process.env.KIMEPOP_SIGNED_RESPONSE_POLICY;
  const extensions = new Set(policy.response || []);
  if (process.argv[2] === "verify") {
    const db = project("./src/db");
    await db.connectDatabase();
    await db.disconnectDatabase();
    return;
  }
  // Existing direct launchers read the port from the very first line.
  const progress = (startup) => {
    if (process.argv[4] === "--report-startup") send({ startup });
  };
  const store = process.argv[2],
    started = Number(process.argv[3]);
  // Register before loading the application so an authored resolver always
  // takes precedence. The generated persistence layer also checks read access.
  const hash = (value) => require("node:crypto").createHash("sha256").update(value).digest("hex");
  if (
    store &&
    Number.isSafeInteger(started) &&
    fs.existsSync(path.resolve("src/core/db/fieldPersistence.js"))
  ) {
    const readFile = async ({ actor, module, recordId, fileId, download }) => {
      if (typeof fileId !== "string" || !/^[a-f0-9-]{36}$/.test(fileId) || !actor?.userId) return null;
      const registry = JSON.parse(fs.readFileSync(path.join(store, "operations.json")));
      const file = registry.files.find((f) => f.id === fileId);
      if (
        !file ||
        file.grantStarted !== started ||
        !Number.isSafeInteger(file.expires) ||
        file.expires <= Date.now() ||
        !registry.storage.types.includes(file.type) ||
        file.size > registry.storage.limit ||
        (file.mirror && file.mirror.state !== "Verified") ||
        !file.grant ||
        file.grant !== hash(JSON.stringify([started, fileId, module, recordId, actor.userId]))
      )
        return null;
      const blob = path.join(store, "blobs", fileId);
      const stat = fs.lstatSync(blob);
      if (
        !stat.isFile() ||
        stat.size !== file.size ||
        stat.size > 524288 ||
        fs.realpathSync(blob) !== path.join(fs.realpathSync(store), "blobs", fileId)
      )
        return null;
      const bytes = fs.readFileSync(blob);
      if (file.sha256 !== hash(bytes)) return null;
      return {
        fileId,
        mimeType: file.type,
        contentType: file.type,
        sha256: file.sha256,
        size: file.size,
        createdAt: new Date(file.at).toISOString(),
        name: file.name,
        ...(download ? { bytes } : {}),
      };
    };
    project("./src/core/db/fieldPersistence").configureFileResolver(readFile, readFile);
  }
  const db = project("./src/db");
  const journalId = fs.existsSync(path.resolve("src/core/audit/durable.js"))
    ? project("./src/core/audit/durable").journalId
    : undefined;
  const { eventsHandler } = project("./src/core/events");
  const publish = eventsHandler.publish;
  eventsHandler.publish = function (name, ...args) {
    const event = args[0];
    if (
      typeof name === "string" &&
      event?.eventName === name &&
      typeof event.eventId === "string" &&
      event.eventId.length <= 128
    )
      send({ event: name, eventId: event.eventId, journalId: journalId?.(event.entity) });
    return publish.call(this, name, ...args);
  };
  progress("application");
  const { createApp } = project("./src/app");
  progress("database");
  await db.connectDatabase();
  progress("routes");
  const app = createApp();
  if (db.mongoose?.connection?.readyState === 1) {
    if (
      fs.existsSync(path.resolve("src/core/audit/durable.js")) &&
      !(await project("./src/core/db/withTransaction").supportsTransactions(db.mongoose))
    )
      send({ auditReadOnly: true });
    await Promise.all(Object.values(db.mongoose.models).map((model) => model.init()));
  }
  const server = require("node:http").createServer((req, res) => {
    if (policy.until && Date.now() >= policy.until) {
      res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end('{"error":"Managed service extension expired"}');
    }
    if (extensions.has("noIndex")) res.setHeader("X-Robots-Tag", "noindex, nofollow");
    if (extensions.has("requestId") || process.env.KIMEPOP_CONSOLE_REQUEST_ID === "1")
      res.setHeader("X-Request-ID", require("node:crypto").randomUUID());
    if (extensions.has("noStore") || process.env.KIMEPOP_CONSOLE_NOSTORE === "1")
      res.setHeader("Cache-Control", "no-store");
    app(req, res);
  });
  server.listen(0, "127.0.0.1", () =>
    send({ port: server.address().port, eventJournal: typeof journalId === "function" }),
  );
  require("../templates/core/utils/shutdown").handleShutdown(server, () => db.disconnectDatabase());
}
start().catch(() => process.exit(1));
