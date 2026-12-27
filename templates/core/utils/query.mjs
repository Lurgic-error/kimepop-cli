// The caller supplies one authorised snapshot and an explicit field allowlist.
// No endpoint, SQL, predicate code or property path is accepted from the user.
const check = (ok) => {
  if (!ok) throw new TypeError("Invalid query field, value or operation.");
};
const scalar = (x) =>
  x === null ||
  typeof x === "boolean" ||
  typeof x === "string" ||
  (Number.isFinite(x) && Math.abs(x) <= Number.MAX_SAFE_INTEGER);
const name = (key) =>
  typeof key === "string" && /^[A-Za-z_][\w]{0,99}$/.test(key) && !(key in Object.prototype);
function columns(keys) {
  check(
    Array.isArray(keys) &&
      keys.length &&
      keys.length <= 256 &&
      keys.every(name) &&
      new Set(keys).size === keys.length,
  );
  return [...keys];
}
const project = (row, keys) =>
  Object.fromEntries(
    keys.map((k) => {
      const value = Object.hasOwn(row, k) ? (row[k] ?? null) : null;
      check(scalar(value));
      return [k, value];
    }),
  );
export const condition = (field, op, value) => ({ field, op, value });
export const all = (...terms) => ({ all: terms });
export const any = (...terms) => ({ any: terms });
export const not = (term) => ({ not: term });

function predicate(input, fields) {
  let nodes = 0;
  function compile(term, depth = 0) {
    check(depth <= 8 && ++nodes <= 128 && term && Object.getPrototypeOf(term) === Object.prototype);
    const shape = Object.keys(term).sort().join(",");
    if (shape === "not") {
      const test = compile(term.not, depth + 1);
      return (row) => !test(row);
    }
    if (shape === "all" || shape === "any") {
      const terms = term[shape];
      check(Array.isArray(terms) && terms.length && terms.length <= 128);
      const tests = Array.from(terms, (t) => compile(t, depth + 1));
      return shape === "all"
        ? (row) => tests.every((test) => test(row))
        : (row) => tests.some((test) => test(row));
    }
    const { field, op, value } = term;
    check(shape === "field,op,value" && fields.includes(field));
    if (op === "in") {
      check(Array.isArray(value) && value.length <= 1000 && value.every(scalar));
      const allowed = new Set(value);
      return (row) => allowed.has(row[field]);
    }
    check(scalar(value));
    if (op === "isnull") {
      check(typeof value === "boolean");
      return (row) => (row[field] === null) === value;
    }
    if (op === "exact") return (row) => row[field] === value;
    if (["contains", "icontains", "startswith", "endswith"].includes(op)) {
      check(typeof value === "string");
      const match =
        op === "startswith"
          ? (x) => x.startsWith(value)
          : op === "endswith"
            ? (x) => x.endsWith(value)
            : op === "icontains"
              ? (x) => x.toLowerCase().includes(value.toLowerCase())
              : (x) => x.includes(value);
      return (row) => typeof row[field] === "string" && match(row[field]);
    }
    check(["lt", "lte", "gt", "gte"].includes(op) && ["number", "string"].includes(typeof value));
    return (row) => {
      const x = row[field];
      if (typeof x !== typeof value) return false;
      return op === "lt" ? x < value : op === "lte" ? x <= value : op === "gt" ? x > value : x >= value;
    };
  }
  return compile(input);
}

function measure([op, field], rows) {
  const values = field ? rows.map((r) => r[field]).filter((v) => v !== null) : rows;
  if (op === "count") return values.length;
  if (!values.length) return null;
  if (op === "min" || op === "max")
    return values.reduce((a, b) => {
      check(typeof a === typeof b);
      return (op === "min" ? a < b : a > b) ? a : b;
    });
  check(values.every(Number.isFinite));
  const sum = values.reduce((a, b) => a + b, 0);
  check(scalar(sum));
  return op === "avg" ? sum / values.length : sum;
}

class QuerySet {
  #load;
  #keys;
  #depth;
  constructor(keys, load, depth = 0) {
    check(depth <= 64);
    this.#keys = columns(keys);
    this.#load = load;
    this.#depth = depth;
  }
  #step(fn, keys = this.#keys, extra = 0) {
    return new QuerySet(keys, () => fn(this.#load()), this.#depth + 1 + extra);
  }
  #require(keys) {
    check(keys.every((k) => this.#keys.includes(k)));
  }
  filter(term) {
    const test = predicate(term, this.#keys);
    return this.#step((rows) => rows.filter(test));
  }
  exclude(term) {
    return this.filter(not(term));
  }
  having(term) {
    return this.filter(term);
  }
  values(...keys) {
    this.#require(keys);
    return this.#step((rows) => rows.map((r) => project(r, keys)), keys);
  }
  orderBy(...terms) {
    const keys = columns(terms.map((k) => k.replace(/^-/, "")));
    this.#require(keys);
    return this.#step((rows) =>
      rows.sort((a, b) => {
        for (const [i, k] of keys.entries()) {
          if (a[k] === b[k]) continue;
          if (a[k] === null) return 1;
          if (b[k] === null) return -1;
          check(typeof a[k] === typeof b[k]);
          return (a[k] < b[k] ? -1 : 1) * (terms[i].startsWith("-") ? -1 : 1);
        }
        return 0;
      }),
    );
  }
  window(alias, op, partition, order, field = "") {
    check(Array.isArray(partition) && Array.isArray(order));
    const parts = partition.length ? columns(partition) : [];
    this.#require(parts);
    if (op === "running_sum") this.#require([field]);
    else check(["row_number", "rank", "dense_rank"].includes(op) && field === "");
    const sorted = this.orderBy(...order);
    const keys = order.map((term) => term.replace(/^-/, ""));
    return sorted.#step(
      (rows) => {
        const groups = new Map();
        for (const row of rows) {
          const key = JSON.stringify(project(row, parts));
          const state = groups.get(key) ?? { position: 0, dense: 0, sum: null };
          state.position++;
          if (op === "row_number") row[alias] = state.position;
          else if (op === "running_sum") {
            if (row[field] !== null) {
              check(typeof row[field] === "number");
              state.sum = (state.sum ?? 0) + row[field];
              check(scalar(state.sum));
            }
            row[alias] = state.sum;
          } else {
            const tie = JSON.stringify(project(row, keys));
            if (tie !== state.last) {
              state.last = tie;
              state.rank = state.position;
              state.dense++;
            }
            row[alias] = op === "rank" ? state.rank : state.dense;
          }
          groups.set(key, state);
        }
        return rows;
      },
      [...this.#keys, alias],
    );
  }
  slice(start, end = 10000) {
    check(Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end >= start && end <= 10000);
    return this.#step((rows) => rows.slice(start, end));
  }
  distinct() {
    return this.#step((rows) => {
      const seen = new Set();
      return rows.filter((row) => {
        const key = JSON.stringify(row);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    });
  }
  join(other, local, remote, aliases, kind = "inner") {
    check(other instanceof QuerySet && ["inner", "left"].includes(kind));
    const pairs = Object.entries(aliases);
    check(pairs.length);
    this.#require([local]);
    other.#require([remote, ...Object.values(aliases)]);
    return this.#step(
      (rows) => {
        const lookup = new Map();
        for (const r of other.#load()) {
          if (r[remote] === null) continue;
          check(!lookup.has(r[remote]));
          lookup.set(r[remote], r);
        }
        return rows.flatMap((row) => {
          const target = lookup.get(row[local]);
          if (!target && kind === "inner") return [];
          return [{ ...row, ...Object.fromEntries(pairs.map(([alias, k]) => [alias, target?.[k] ?? null])) }];
        });
      },
      [...this.#keys, ...Object.keys(aliases)],
      other.#depth,
    );
  }
  #combine(other, fn) {
    return this.#step(
      (rows) => {
        const related = other.#load();
        check(rows.length + related.length <= 10000);
        return fn(rows, related);
      },
      this.#keys,
      other.#depth,
    );
  }
  inQuery(field, other, otherField) {
    this.#require([field]);
    other.#require([otherField]);
    return this.#combine(other, (rows, related) => {
      const allowed = new Set(related.map((r) => r[otherField]));
      allowed.delete(null);
      return rows.filter((r) => allowed.has(r[field]));
    });
  }
  #set(other, operation) {
    check(JSON.stringify(this.#keys) === JSON.stringify(other.#keys));
    return this.#combine(other, (rows, related) => {
      const included = new Set(related.map((r) => JSON.stringify(r)));
      const seen = new Set();
      const candidates = operation === "union" ? rows.concat(related) : rows;
      return candidates.filter((row) => {
        const key = JSON.stringify(row);
        if (seen.has(key)) return false;
        seen.add(key);
        return operation === "union" || included.has(key) === (operation === "intersection");
      });
    });
  }
  union(other) {
    return this.#set(other, "union");
  }
  difference(other) {
    return this.#set(other, "difference");
  }
  intersection(other) {
    return this.#set(other, "intersection");
  }
  groupBy(...keys) {
    this.#require(keys);
    return {
      aggregate: (spec) => {
        const entries = Object.entries(spec).map(([alias, expr]) => {
          check(Array.isArray(expr) && ["sum", "avg", "count", "min", "max"].includes(expr[0]));
          if (expr.length === 2) this.#require([expr[1]]);
          else check(expr.length === 1 && expr[0] === "count");
          return [alias, [...expr]];
        });
        check(entries.length);
        return this.#step(
          (rows) => {
            const groups = new Map();
            if (!keys.length) groups.set("{}", []);
            for (const row of rows) {
              const id = JSON.stringify(project(row, keys));
              if (!groups.has(id)) groups.set(id, []);
              groups.get(id).push(row);
            }
            return Array.from(groups, ([id, group]) => ({
              ...JSON.parse(id),
              ...Object.fromEntries(entries.map(([alias, expr]) => [alias, measure(expr, group)])),
            }));
          },
          [...keys, ...Object.keys(spec)],
        );
      },
    };
  }
  aggregate(spec) {
    return this.groupBy().aggregate(spec);
  }
  list() {
    return this.#load();
  }
  count() {
    return this.list().length;
  }
  exists() {
    return this.count() > 0;
  }
  first() {
    return this.list()[0] ?? null;
  }
  last() {
    return this.list().at(-1) ?? null;
  }
  get(...filter) {
    check(filter.length <= 1);
    const rows = (filter.length ? this.filter(filter[0]) : this).list();
    if (rows.length === 1) return rows[0];
    const code = rows.length === 0 ? "NO_ROWS" : "MULTIPLE_ROWS";
    throw Object.assign(new Error("Expected one matching snapshot row."), { code });
  }
  valuesList(...fields) {
    check(fields.length === 1);
    this.#require(fields);
    return this.list().map((row) => row[fields[0]]);
  }
  // Commands are detached from the read snapshot. Only the owning service
  // can authorize and apply them through its matching bulk route.
  update(idField, patch) {
    return this.#mutation(idField, "update", () => patch);
  }
  bulkUpdate(idField, patches) {
    check(patches instanceof Map);
    const command = this.#mutation(idField, "update", (id) => patches.get(id));
    check(command.queryBatch.length === patches.size);
    return command;
  }
  archive(idField, reason) {
    return this.#mutation(idField, "archive", null, reason);
  }
  restore(idField) {
    return this.#mutation(idField, "restore");
  }
  delete(idField, reason) {
    return this.#mutation(idField, "delete", null, reason);
  }
  #mutation(idField, op, changes, reason) {
    this.#require([idField, "version"]);
    const selection = this.inBulk(idField);
    check(selection.size && selection.size <= 100);
    const queryBatch = [];
    for (const [id, { version }] of selection) {
      check(id === id.trim() && Number.isSafeInteger(version) && version > 0);
      const item = { [idField]: id, version };
      if (changes) {
        const patch = changes(id);
        check(patch && Object.getPrototypeOf(patch) === Object.prototype && Object.keys(patch).length);
        for (const [key, value] of Object.entries(patch)) {
          this.#require([key]);
          check(![idField, "version", "status", "metadata", "isArchived", "createdAt", "updatedAt",
            "createdBy", "updatedBy", "archivedBy", "archivedAt"].includes(key) && scalar(value));
          item[key] = value;
        }
      }
      queryBatch.push(Object.freeze(item));
    }
    const command = { op, queryBatch: Object.freeze(queryBatch) };
    if (op === "archive" || op === "delete") {
      check(typeof reason === "string" && reason.trim() && [...reason.trim()].length <= 1000);
      command.reason = reason.trim();
    }
    return Object.freeze(command);
  }
  inBulk(...fields) {
    check(fields.length === 1);
    this.#require(fields);
    const index = new Map();
    for (const row of this.list()) {
      const id = row[fields[0]];
      check(typeof id === "string" && id.trim() && !index.has(id));
      index.set(id, row);
    }
    return index;
  }
}

export function query(rows, accessible) {
  const keys = columns(accessible);
  check(Array.isArray(rows) && rows.length <= 10000);
  // Capture the projection once. Each evaluation gets fresh working rows.
  const snapshot = Array.from(rows, (row) => {
    check(row && typeof row === "object" && !Array.isArray(row));
    return project(row, keys);
  });
  return new QuerySet(keys, () => snapshot.map((row) => ({ ...row })));
}
