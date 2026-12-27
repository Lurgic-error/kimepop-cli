const { createHash, timingSafeEqual } = require("node:crypto");
const mongoose = require("mongoose");
const sql = require("../db/sql");
const { withTransaction } = require("../db/withTransaction");
const { ConflictError, ValidationError } = require("../builders/errors/types");
const { invoke, mapFields, randomHex } = require("./transport");
const { firstSlot } = require("./contract");
const EFFECTS = "_kp_link_effects";
const OUT = "_kp_link_outbox";
const CONFIRMED = "_kp_link_confirmed";
const DEAD = "_kp_link_dead";
const RECEIPTS = "_kp_link_receipts";
const STATS = "_kp_link_metrics";
const REDRIVES = "_kp_link_redrives";
const deliveryPageSize = 32;
const deliveryID = /^[a-f0-9]{64}$/;

const digest = (...parts) => createHash("sha256").update(parts.join("\0")).digest("hex");
const binding = (link) => digest(JSON.stringify(link));
const atomic = (work) => withTransaction(mongoose, work, { requireTransaction: true });
const collection = (name) => mongoose.connection.db.collection(name);

async function read(tx, name, key) {
  if (!sql.ready()) return (await collection(name).findOne({ _id: key }, { session: tx }))?.data;
  const found = await tx("kp_documents").where({ collection: name, record: key }).first();
  return found && JSON.parse(found.payload);
}
async function save(tx, name, key, data, insert = false) {
  if (!sql.ready()) {
    if (insert) return collection(name).insertOne({ _id: key, data }, { session: tx });
    return collection(name).updateOne({ _id: key }, { $set: { data } }, { session: tx, upsert: true });
  }
  const row = { collection: name, record: key, payload: JSON.stringify(data) };
  if (insert) return tx("kp_documents").insert(row);
  return tx("kp_documents").insert(row).onConflict(["collection", "record"]).merge(["payload"]);
}
async function remove(tx, name, key) {
  if (!sql.ready()) return collection(name).deleteOne({ _id: key }, { session: tx });
  return tx("kp_documents").where({ collection: name, record: key }).delete();
}
async function* pending(tx, now, first) {
  if (first) {
    const task = await read(tx, OUT, first);
    if (task?.attempts === 0) yield task;
    return;
  }
  if (!sql.ready()) {
    const cursor = collection(OUT).find({ "data.next": { $lte: now } }, { session: tx });
    try {
      for await (const { data } of cursor) yield data;
    } finally {
      await cursor.close();
    }
    return;
  }
  for await (const data of sqlRecords(tx, OUT)) {
    if (data.next <= now) yield data;
  }
}

async function* sqlRecords(tx, name, after = "") {
  for (;;) {
    const rows = await tx("kp_documents")
      .where({ collection: name })
      .where("record", ">", after)
      .orderBy("record")
      .limit(64);
    for (const row of rows) {
      yield JSON.parse(row.payload);
      after = row.record;
    }
    if (rows.length < 64) return;
  }
}

async function* queueRecords(tx, name, link, key, after) {
  if (sql.ready()) {
    for await (const row of sqlRecords(tx, name, after)) {
      if (row.link === link && row.binding === key) yield row;
    }
    return;
  }
  const cursor = collection(name)
    .find({ _id: { $gt: after }, "data.link": link, "data.binding": key },
      { session: tx, projection: { "data.payload": 0 } })
    .sort({ _id: 1 }).limit(deliveryPageSize + 1);
  try {
    for await (const { data } of cursor) yield data;
  } finally {
    await cursor.close();
  }
}

// A claim has no confirmed result yet. Keep application fields, lease
// credentials and any previous attempt's HTTP status out of this view.
function deliveryMetadata(task, queue) {
  const { attempts, cycleStart = 0, traceId = "", next = 0 } = task;
  if (!Number.isSafeInteger(attempts) || attempts < 0 ||
      !Number.isSafeInteger(cycleStart) || cycleStart < 0 || cycleStart > attempts ||
      typeof traceId !== "string" || (traceId && !/^[a-f0-9]{32}$/.test(traceId))) throw Error();
  const row = { deliveryId: task.id, traceId, attempts, status: null, at: null };
  if (queue === "confirmed") {
    if (attempts < 1 || !traceId || !/^[a-f0-9]{32}$/.test(task.eventGroup) ||
        !Number.isInteger(task.lastStatus) || task.lastStatus < 200 || task.lastStatus >= 300 ||
        typeof task.confirmedAt !== "string" || new Date(task.confirmedAt).toISOString() !== task.confirmedAt) throw Error();
    return { ...row, state: "confirmed", at: task.confirmedAt, status: task.lastStatus, eventGroup: task.eventGroup };
  }
  if (queue === "failed") {
    if (task.lease || attempts <= cycleStart || typeof task.failedAt !== "string" ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(task.failedAt)) throw Error();
    row.state = "failed";
    row.at = new Date(task.failedAt).toISOString();
  } else {
    if (task.failedAt || !Number.isSafeInteger(next) || next < 0 || next > 253402300799999) throw Error();
    if (next) row.at = new Date(next).toISOString();
    if (task.lease) {
      if (!next || attempts <= cycleStart) throw Error();
      row.state = "leased";
    } else if (!attempts) row.state = "queued";
    else if (attempts === cycleStart) row.state = "replay";
    else {
      if (!next) throw Error();
      row.state = "retry";
    }
  }
  if (row.state === "failed" || row.state === "retry") {
    const code = task.lastStatus;
    if (code !== 0 && (!Number.isInteger(code) || code < 100 || code > 599)) throw Error();
    row.status = code;
  }
  return row;
}

async function* failures(tx) {
  if (sql.ready()) {
    yield* sqlRecords(tx, DEAD);
    return;
  }
  const cursor = collection(DEAD).find({}, { session: tx }).sort({ _id: 1 }).batchSize(64);
  try {
    for await (const { data } of cursor) yield data;
  } finally {
    await cursor.close();
  }
}

async function boundCount(tx, name, link, key) {
  if (!sql.ready())
    return collection(name).countDocuments({ "data.link": link.id, "data.binding": key }, { session: tx });
  let count = 0;
  for await (const row of sqlRecords(tx, name)) {
    if (row.link === link.id && row.binding === key) count++;
  }
  return count;
}
async function stats(tx, link, change) {
  const key = binding(link);
  const stored = await read(tx, STATS, key);
  const counts = stored || {
    sent: 0,
    received: 0,
    succeeded: 0,
    failed: 0,
    retried: 0,
    pending: 0,
    dead: 0,
    consecutive: 0,
    openUntil: 0,
    generation: 0,
    trial: false,
  };
  const before = counts.trace;
  if (change) change(counts);
  if (before !== counts.trace) counts.history = [...(counts.history || []), counts.trace].slice(-12);
  // Retain unscoped history without attributing it to a new version. On
  // upgrade the queue already includes any mutation in this transaction.
  if (!stored && (await read(tx, STATS, digest(link.id)))) {
    counts.pending = await boundCount(tx, OUT, link, key);
    counts.dead = await boundCount(tx, DEAD, link, key);
  }
  if (change) await save(tx, STATS, key, counts);
  return counts;
}

function createWorker(cfg) {
  const active = new Map(
    cfg.integrations.filter((l) => l.enabled && l.source === cfg.service).map((l) => [l.id, l]),
  );
  let running = false;
  function incoming(link, key, body, parentSpanId) {
    return {
      link,
      key,
      parentSpanId,
      id: digest(link.id, String(link.version), link.source, key),
      hash: digest(JSON.stringify(body, Object.keys(body).sort())),
    };
  }
  async function check(tx, delivery) {
    const receipt = await read(tx, RECEIPTS, delivery.id);
    if (!receipt) return false;
    if (receipt.hash !== delivery.hash)
      throw new ConflictError("This delivery ID belongs to a different message.");
    return true;
  }
  async function receive(tx, delivery, trace) {
    const at = new Date().toISOString();
    await save(tx, RECEIPTS, delivery.id, { hash: delivery.hash, at }, true);
    await stats(tx, delivery.link, (state) => {
      state.received++;
      state.trace = {
        id: delivery.link.id,
        traceId: trace,
        spanId: randomHex(8),
        ...(delivery.parentSpanId ? { parentSpanId: delivery.parentSpanId } : {}),
        operation: "receive",
        status: 201,
        durationMs: 0,
        attempt: 1,
        at,
      };
    });
  }
  const reversible = new Set([...active.values()].map(l=>l.compensates).filter(Boolean));
  async function stage(tx, link, row, event, trace, eventGroup, recordID) {
    let payload;
    try {
      payload = mapFields(link, row);
    } catch {
      throw new ValidationError("Check required integration fields and types.");
    }
    const id = digest(link.id, String(link.version), event);
    const original = link.compensates || (reversible.has(link.id+"@"+link.version) && link.id+"@"+link.version);
    let effect;
    if (original) {
      if (!recordID) throw new ConflictError("Missing effect identity.");
      effect = digest(original, recordID);
      const prior = await read(tx,EFFECTS,effect);
      const hash = digest(JSON.stringify(payload));
      if (link.compensates) {
        if (prior?.state !== "confirmed" || prior.digest !== hash)
          throw new ConflictError("Check the original delivery and mapped values before reversing.");
        await save(tx,EFFECTS,effect,{state:"reversing",delivery:id});
      } else {
        if (prior) throw new ConflictError("The previous effect is still active.");
        await save(tx,EFFECTS,effect,{state:"pending",delivery:id,digest:hash},true);
      }
    }
    const next = link.protocol === "rest" ? Date.now() + 3000 : firstSlot(link.deliverAt, Date.now());
    await save(
      tx,
      OUT,
      id,
      {
        id,
        ...(effect && {effect}),
        link: link.id,
        binding: binding(link),
        traceId: trace,
        eventGroup,
        payload,
        attempts: 0,
        next,
        cycleStart: 0,
        lease: "",
      },
      true,
    );
    await stats(tx, link, (state) => state.pending++);
    return id;
  }
  async function claim(tx, first) {
    const now = Date.now();
    const blocked = new Set();
    for await (const task of pending(tx, now, first)) {
      const link = active.get(task.link);
      if (!link || blocked.has(link.id) || binding(link) !== task.binding) continue;
      const state = await stats(tx, link);
      if (state.openUntil > now) {
        blocked.add(link.id);
        continue;
      }
      task.attempts++;
      task.lease = randomHex(16);
      task.next = now + link.timeoutMs + 30000;
      await save(tx, OUT, task.id, task);
      state.sent++;
      if (task.attempts > 1) state.retried++;
      if (state.openUntil) {
        state.generation++;
        state.trial = true;
        state.openUntil = task.next;
      }
      await save(tx, STATS, binding(link), state);
      return { ...task, generation: state.generation };
    }
  }
  async function settle(tx, { generation, ...task }, result, ok, durationMs) {
    if ((await read(tx, OUT, task.id))?.lease !== task.lease) return "queued";
    const link = active.get(task.link);
    const terminal = !ok && (!result.retryable || task.attempts - task.cycleStart > link.retries);
    const now = Date.now();
    task.lastStatus = result.status;
    task.lease = "";
    if (ok || terminal) {
      if (ok && task.effect) {
        const current = await read(tx,EFFECTS,task.effect);
        if (current?.delivery !== task.id || current.state !== (link.compensates ? "reversing" : "pending"))
          throw new ConflictError("The active effect has changed.");
        if (link.compensates) await remove(tx,EFFECTS,task.effect);
        else await save(tx,EFFECTS,task.effect,{...current,state:"confirmed"});
      }
      if (ok && link.auditReceipts) {
        // Commit a minimal receipt and release the outbox lease together.
        const { id, link: name, binding, traceId, eventGroup, attempts, lastStatus } = task;
        await save(tx, CONFIRMED, id, { id, link: name, binding, traceId, eventGroup, attempts, lastStatus,
          confirmedAt: new Date(now).toISOString() }, true);
      }
      if (terminal) await save(tx, DEAD, task.id, { ...task, failedAt: new Date(now).toISOString() }, true);
      await remove(tx, OUT, task.id);
    } else {
      task.next =
        now + Math.min(60000, link.backoffMs * 2 ** Math.min(10, task.attempts - task.cycleStart - 1));
      await save(tx, OUT, task.id, task);
    }
    await stats(tx, link, (state) => {
      state.trace = {
        id: link.id,
        traceId: task.traceId,
        spanId: result.spanId,
        ...(task.eventGroup ? { eventGroup: task.eventGroup } : {}),
        operation: link.protocol,
        status: result.status,
        durationMs,
        attempt: task.attempts,
        at: new Date(now).toISOString(),
      };
      if (ok) {
        state.succeeded++;
        state.pending--;
      } else {
        state.failed++;
        if (terminal) {
          state.dead++;
          state.pending--;
        }
      }
      // Late results still count, but only the current claim generation
      // may release its trial or start a new cooldown.
      if (generation !== state.generation) return;
      if (ok) {
        state.consecutive = 0;
        state.openUntil = 0;
        state.trial = false;
        return;
      }
      state.consecutive++;
      if (state.trial || state.consecutive >= link.breakerThreshold) {
        state.generation++;
        state.trial = false;
        state.openUntil = now + link.cooldownMs;
      }
    });
    return ok ? "confirmed" : terminal ? "failed" : "queued";
  }
  async function deliver(first) {
    const task = await atomic((tx) => claim(tx, first));
    if (!task) return;
    const start = Date.now();
    let result,
      ok = false;
    try {
      result = await invoke(active.get(task.link), task.id, task.payload, task.traceId);
      ok = true;
    } catch (error) {
      result = error;
    }
    const duration = Date.now() - start;
    return atomic((tx) => settle(tx, task, result, ok, duration));
  }
  async function immediate(id) {
    let timer;
    try {
      return (
        (await Promise.race([
          deliver(id),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve("queued"), 3000);
          }),
        ])) || "queued"
      );
    } catch {
      return "queued";
    } finally {
      clearTimeout(timer);
    }
  }
  async function run() {
    if (running) return;
    running = true;
    try {
      for (let i = 0; i < 32; i++) {
        if (!(await deliver())) break;
      }
    } catch {
      // An unavailable store cannot confirm a delivery. The same lease
      // becomes eligible again, with the same key, once the store recovers.
      require("../logging/logger").logger.warn("Integration work deferred. Check the service's database.");
    } finally {
      running = false;
    }
  }
  async function deliveryPage(params, res) {
    const id = params.get("link"), queue = params.get("queue"), after = params.get("after") || "";
    const version = Number(params.get("version"));
    const keys = Array.from(params.keys()).sort().join(",");
    if (!id || !["failed", "pending", "confirmed"].includes(queue) ||
        !Number.isSafeInteger(version) || version < 1 || String(version) !== params.get("version") ||
        (keys !== "link,queue,version" && (keys !== "after,link,queue,version" || !deliveryID.test(after))))
      return res.status(400).json({ success: false, message: "Choose one queue and integration." });
    const link = active.get(id);
    if (!link || link.version !== version || (queue === "confirmed" && !link.auditReceipts))
      return res.status(409).json({ success: false, message: "Check the current delivery contract." });
    const name = queue === "failed" ? DEAD : queue === "confirmed" ? CONFIRMED : OUT;
    const key = binding(link);
    try {
      const page = await atomic(async (tx) => {
        if (after) {
          const cursor = await read(tx, name, after);
          if (cursor?.id !== after || cursor.link !== id || cursor.binding !== key) throw new ConflictError();
        }
        const rows = [];
        let previous = after, next = "";
        for await (const task of queueRecords(tx, name, id, key, after)) {
          if (task.link !== id || task.binding !== key || typeof task.id !== "string" ||
              !deliveryID.test(task.id) || task.id <= previous) throw Error();
          if (rows.length === deliveryPageSize) {
            next = previous;
            break;
          }
          rows.push(deliveryMetadata(task, queue));
          previous = task.id;
        }
        return { service: cfg.service, link: id, version, queue, after, next, rows, observedAt: new Date().toISOString() };
      });
      return res.json(page);
    } catch (error) {
      return res.status(error instanceof ConflictError ? 409 : 503)
        .json({ success: false, message: "Refresh the delivery queue." });
    }
  }
  async function monitor(req, res) {
    res.set("Cache-Control", "no-store");
    const token = process.env.KIMEPOP_INTEGRATION_MONITOR_TOKEN || "";
    const auth = Buffer.from(req.get("authorization") || "");
    const expected = Buffer.from("Bearer " + token);
    if (token.length < 32 || expected.length !== auth.length || !timingSafeEqual(auth, expected)) {
      return res.status(401).json({ success: false, message: "Monitoring authorization required." });
    }
    const query = req.originalUrl.indexOf("?");
    if (query >= 0 && req.originalUrl.length > query + 1)
      return deliveryPage(new URLSearchParams(req.originalUrl.slice(query + 1)), res);
    try {
      const output = await atomic(async (tx) => {
        const integrations = [],
          traces = [];
        for (const link of cfg.integrations) {
          const state = await stats(tx, link);
          const { openUntil, trial, trace, history } = state;
          if (history) traces.push(...history);
          integrations.push({
            id: link.id,
            version: link.version,
            enabled: link.enabled,
            sent: state.sent,
            received: state.received,
            succeeded: state.succeeded,
            failed: state.failed,
            retried: state.retried,
            pending: state.pending,
            dead: state.dead,
            breaker: openUntil > Date.now() && !trial ? "open" : openUntil ? "half-open" : "closed",
            lastStatus: trace?.status || 0,
            latencyMs: trace?.durationMs || 0,
          });
        }
        // Retired contracts can retain failures. Bound the visible result
        // after matching the current binding so they cannot hide active work.
        const deadLetters = [];
        for await (const task of active.size ? failures(tx) : []) {
          const link = active.get(task.link);
          if (!link || task.binding !== binding(link)) continue;
          deadLetters.push({
            id: task.link,
            deliveryId: task.id,
            attempts: task.attempts,
            status: task.lastStatus,
            at: task.failedAt,
          });
          if (deadLetters.length === 64) break;
        }
        return {
          service: cfg.service,
          deliveryPageSize,
          integrations,
          traces: traces.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 64),
          deadLetters,
        };
      });
      return res.json(output);
    } catch {
      return res.status(503).json({ success: false, message: "Integration status unavailable." });
    }
  }
  async function redrive(req, res) {
    res.set("Cache-Control", "no-store");
    const token = process.env.KIMEPOP_INTEGRATION_OPERATOR_TOKEN || "";
    const auth = Buffer.from(req.get("authorization") || "");
    const expected = Buffer.from("Bearer " + token);
    if (
      token.length < 32 ||
      token === process.env.KIMEPOP_INTEGRATION_MONITOR_TOKEN ||
      expected.length !== auth.length ||
      !timingSafeEqual(auth, expected)
    ) {
      return res.status(401).json({ success: false, message: "Operator authorization required." });
    }
    const writing = req.method === "POST";
    const command = req.body || {};
    const requestId = writing ? command.requestId : req.params.request;
    if (
      typeof requestId !== "string" ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(requestId) ||
      req.originalUrl.includes("?") ||
      (writing &&
        (!req.is("application/json") ||
          Object.keys(command).sort().join(",") !== "attempts,deliveryId,id,requestId" ||
          !Number.isSafeInteger(command.attempts) ||
          command.attempts < 1 ||
          typeof command.id !== "string" ||
          typeof command.deliveryId !== "string" ||
          !/^[0-9a-f]{64}$/.test(command.deliveryId)))
    )
      return res.status(400).json({ success: false, message: "Choose one reviewed delivery." });
    try {
      const receipt = await atomic(async (tx) => {
        const original = await read(tx, REDRIVES, requestId);
        if (!writing) return original;
        if (original) {
          if (Object.keys(command).some((key) => original[key] !== command[key])) throw new ConflictError();
          return original;
        }
        const link = active.get(command.id);
        const task = await read(tx, DEAD, command.deliveryId);
        if (
          !link ||
          !task ||
          task.link !== command.id ||
          task.id !== command.deliveryId ||
          task.attempts !== command.attempts ||
          task.binding !== binding(link)
        )
          throw new ConflictError();
        task.cycleStart = task.attempts;
        task.next = 0;
        delete task.failedAt;
        await save(tx, OUT, task.id, task, true);
        await remove(tx, DEAD, task.id);
        await stats(tx, link, (state) => {
          state.dead--;
          state.pending++;
        });
        const result = { ...command, status: "queued", at: new Date().toISOString() };
        await save(tx, REDRIVES, requestId, result, true);
        return result;
      });
      if (!receipt) return res.status(404).json({ success: false, message: "No receipt found." });
      if (writing) setImmediate(run);
      return res.status(writing ? 202 : 200).json(receipt);
    } catch (error) {
      return res
        .status(error instanceof ConflictError ? 409 : 503)
        .json({ success: false, message: "Refresh the delivery status." });
    }
  }
  return {
    incoming,
    check,
    receive,
    stage,
    monitor,
    redrive,
    immediate,
    start() {
      setInterval(run, 1000).unref();
    },
    wake() {
      setImmediate(run);
    },
  };
}
module.exports = { createWorker };
