// Use only after authorization. The caller supplies a permission and purpose
// revision in scope, and all filters, ordering and projections in selector.
const { createHash } = require("node:crypto");
const maximum = 1 << 20;
const versionKey = "kp:node:cache:epoch";

class Absent extends Error {
  constructor() {
    super("No record in current scope.");
  }
}

function digest(key) {
  const { tenant, subject, scope, kind, resource, selector } = key;
  const parts = [tenant, subject, scope, kind, resource, selector];
  if (
    !["record", "reference", "query"].includes(kind) ||
    !parts.every((part) => typeof part === "string" && part.trim() && part.length <= 16384)
  )
    throw Error("Invalid cache scope.");
  const encoded = JSON.stringify(parts);
  if (Buffer.byteLength(encoded) > 16384) throw Error("Invalid cache scope.");
  return "kp:node:cache:" + createHash("sha256").update(encoded).digest("hex");
}

function memory(limit) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error("Set a positive cache capacity.");
  const entries = new Map();
  let epoch = 0n;
  return {
    read(key) {
      return { epoch, entry: entries.get(key) };
    },
    write(key, expected, entry) {
      if (epoch !== expected) return;
      entries.delete(key);
      if (entries.size >= limit) entries.delete(entries.keys().next().value);
      entries.set(key, entry);
    },
    drop(key) {
      epoch++;
      entries.delete(key);
    },
  };
}

// Dedicated node-redis client. Use a standalone instance with no independent
// eviction of the invalidation epoch. Publish validates that no drop occurred
// between the atomic read and the completion of the application loader.
function redis(client) {
  const publish =
    'if (redis.call("GET",KEYS[1]) or "") ~= ARGV[1] then return 0 end ' +
    'redis.call("SET",KEYS[2],ARGV[2],"PX",ARGV[3]); return 1';
  const drop = 'redis.call("INCR",KEYS[1]); return redis.call("DEL",KEYS[2])';
  return {
    async read(key) {
      const [epoch, value] = await client.mGet([versionKey, key]);
      if (value === null) return { epoch: epoch ?? "" };
      if (typeof value !== "string" || value.length > 2 * maximum) throw Error("Invalid cache entry.");
      let entry;
      try {
        entry = JSON.parse(value);
        if (
          !Number.isSafeInteger(entry.until) ||
          typeof entry.missing !== "boolean" ||
          typeof entry.data !== "string"
        )
          throw Error();
        entry.data = Buffer.from(entry.data, "base64");
        if (entry.data.length > maximum) throw Error();
      } catch {
        throw Error("Invalid cache entry.");
      }
      return { epoch: epoch ?? "", entry };
    },
    write(key, epoch, entry, ttl) {
      const encoded = JSON.stringify({ ...entry, data: entry.data.toString("base64") });
      return client.eval(publish, { keys: [versionKey, key], arguments: [epoch, encoded, String(ttl)] });
    },
    drop(key) {
      return client.eval(drop, { keys: [versionKey, key], arguments: [] });
    },
  };
}

class Cache {
  #pending = new Map();
  #hits = 0;
  #misses = 0;
  constructor(storage, now = Date.now) {
    this.storage = storage;
    this.now = now;
  }
  metrics() {
    return { hits: this.#hits, misses: this.#misses };
  }

  async fetch(key, ttl, load, { bypass = false } = {}) {
    const id = digest(key);
    if (!Number.isSafeInteger(ttl) || ttl < 1 || ttl > 86400000 || typeof load !== "function")
      throw Error("Supply a loader and a TTL in milliseconds up to 24 hours.");
    if (bypass) return load();
    const { epoch, entry } = await this.storage.read(id);
    if (entry && entry.until > this.now()) {
      this.#hits++;
      if (entry.missing) throw new Absent();
      return Buffer.from(entry.data);
    }
    // A new epoch must never join the request invalidated while loading.
    const flight = id + ":" + epoch;
    let pending = this.#pending.get(flight);
    if (!pending) {
      this.#misses++;
      pending = this.#load(id, epoch, ttl, load).finally(() => this.#pending.delete(flight));
      this.#pending.set(flight, pending);
    }
    return Buffer.from(await pending);
  }

  async #load(id, epoch, ttl, load) {
    const started = this.now();
    let data,
      missing = false;
    try {
      const value = await load();
      if (!(value instanceof Uint8Array)) throw Error("Return bytes from the cache loader.");
      data = Buffer.from(value);
    } catch (error) {
      if (!(error instanceof Absent)) throw error;
      missing = true;
      data = Buffer.alloc(0);
      ttl = Math.min(ttl, 10000);
    }
    const until = started + ttl;
    const remaining = until - this.now();
    if (remaining > 0 && data.length <= maximum)
      await this.storage.write(id, epoch, { data, until, missing }, remaining);
    if (missing) throw new Absent();
    return data;
  }

  async warm(key, ttl, load) {
    await this.fetch(key, ttl, load);
  }
  async invalidate(tenant, key) {
    if (tenant !== key.tenant) throw Error("Invalid cache scope.");
    await this.storage.drop(digest(key));
  }
  async afterCommit(key, error) {
    if (error) throw error;
    await this.invalidate(key.tenant, key);
  }
}
module.exports = { Cache, Absent, memory, redis };
