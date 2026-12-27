// Internal service API. The application supplies the view, projection and
// verified principal scope. Never accept those three inputs from a request.
const valid = (condition) => {
  if (!condition) throw new TypeError("Invalid or unauthorized report query.");
};
const ident = (value) => typeof value === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(value);
const scalar = (value) =>
  value === null ||
  typeof value === "boolean" ||
  typeof value === "string" ||
  (Number.isFinite(value) && Math.abs(value) <= Number.MAX_SAFE_INTEGER);
function columns(keys) {
  valid(Array.isArray(keys) && keys.length > 0 && keys.length <= 64);
  const copy = Array.from(keys);
  valid(copy.every((k) => ident(k) && !/^kp_/i.test(k) && !(k in Object.prototype)));
  valid(new Set(copy.map((k) => k.toLowerCase())).size === copy.length);
  return copy;
}
const projection = (keys) => keys.map((k) => 'b."' + k + '"').join(",");
const operators = new Map([
  ["gt", ">"],
  ["gte", ">="],
  ["lt", "<"],
  ["lte", "<="],
  ["exact", "="],
]);
function conditionSQL(input, fields, args) {
  let nodes = 0;
  function compile(term, depth = 0) {
    valid(depth <= 8 && ++nodes <= 128 && term && Object.getPrototypeOf(term) === Object.prototype);
    const shape = Object.keys(term).sort().join(",");
    if (shape === "not") return "(NOT " + compile(term.not, depth + 1) + ")";
    if (shape === "all" || shape === "any") {
      const terms = term[shape];
      valid(Array.isArray(terms) && terms.length && terms.length <= 128);
      return (
        "(" + Array.from(terms, (t) => compile(t, depth + 1)).join(shape === "all" ? " AND " : " OR ") + ")"
      );
    }
    const { field, op, value } = term;
    valid(shape === "field,op,value" && fields.includes(field));
    const col = 'b."' + field + '"';
    if (op === "isnull") {
      valid(typeof value === "boolean");
      return col + (value ? " IS NULL" : " IS NOT NULL");
    }
    if (op === "in") {
      valid(Array.isArray(value) && value.length <= 1000 && Array.from(value).every(scalar));
      const members = [...new Set(value)];
      const values = members.filter((v) => v !== null);
      const parts = members.includes(null) ? [col + " IS NULL"] : [];
      if (values.length) {
        args.push(...values);
        parts.push("COALESCE(" + col + " IN (" + values.map(() => "?").join(",") + "),FALSE)");
      }
      return parts.length ? "(" + parts.join(" OR ") + ")" : "FALSE";
    }
    valid(scalar(value));
    if (op === "exact" && value === null) return col + " IS NULL";
    if (op === "icontains") {
      valid(typeof value === "string");
      args.push("%" + value.replace(/[~%_]/g, (c) => "~" + c) + "%");
      return "COALESCE(LOWER(" + col + ") LIKE LOWER(?) ESCAPE '~',FALSE)";
    }
    valid(operators.has(op) && (op === "exact" || typeof value === "string" || typeof value === "number"));
    args.push(value);
    return "COALESCE(" + col + operators.get(op) + "?,FALSE)";
  }
  return compile(input);
}
const internal = Symbol();
class ReportQuery {
  #state;
  constructor(key, state) {
    valid(key === internal && state.args.length <= 800 && state.steps <= 16);
    valid(state.order.every((term) => state.fields.includes(term.replace(/^-/, ""))));
    this.#state = state;
  }
  #branch(changes) {
    valid(!this.#state.sliced);
    return new ReportQuery(internal, { ...this.#state, ...changes });
  }
  #wrap(keys, expr, tail = "", args = this.#state.args, extraSteps = 0, model = null) {
    const { text, steps } = this.#state;
    return this.#branch({
      fields: columns(keys),
      model,
      text: "SELECT " + expr + " FROM (" + text + ") b" + tail,
      args,
      steps: steps + extraSteps + 1,
    });
  }
  #require(keys) {
    valid(keys.every((k) => this.#state.fields.includes(k)));
  }
  filter(term) {
    const { fields, args } = this.#state;
    const next = [...args];
    const where = conditionSQL(term, fields, next);
    return this.#wrap(fields, projection(fields), " WHERE " + where, next, 0, this.#state.model);
  }
  exclude(term) {
    return this.filter({ not: term });
  }
  having(term) {
    return this.filter(term);
  }
  values(...keys) {
    this.#require(keys);
    return this.#wrap(keys, projection(keys), "", this.#state.args, 0, this.#state.model);
  }
  distinct() {
    return this.#wrap(this.#state.fields, "DISTINCT " + projection(this.#state.fields));
  }
  annotate(alias, left, op, right) {
    this.#require([left, right]);
    valid(["+", "-", "*", "/"].includes(op));
    const fields = columns([...this.#state.fields, alias]);
    let a = 'b."' + left + '"',
      b = 'b."' + right + '"';
    if (op === "/") {
      a = "CAST(" + a + " AS DOUBLE PRECISION)";
      b = "NULLIF(" + b + ",0)";
    }
    return this.#wrap(fields, projection(this.#state.fields) + ",(" + a + op + b + ') AS "' + alias + '"');
  }
  #measure(prefix, expr) {
    valid(Array.isArray(expr));
    const [op, field] = expr;
    if (op === "count" && expr.length === 1) return "COUNT(*)";
    valid(expr.length === 2 && ["count", "sum", "min", "max", "avg"].includes(op));
    this.#require([field]);
    const value = op.toUpperCase() + "(" + prefix + '."' + field + '")';
    return op === "avg" || op === "sum" ? "CAST(" + value + " AS DOUBLE PRECISION)" : value;
  }
  correlate(alias, local, other, remote, expr) {
    this.#compatible(other);
    this.#require([local]);
    other.#require([remote]);
    const fields = columns([...this.#state.fields, alias]);
    const exists = Array.isArray(expr) && expr.length === 1 && expr[0] === "exists";
    const measure = exists ? "1" : other.#measure("d", expr);
    const aggregate =
      (exists ? "EXISTS " : "") +
      "(SELECT " +
      measure +
      " FROM (" +
      other.#state.text +
      ') d WHERE d."' +
      remote +
      '"=b."' +
      local +
      '") AS "' +
      alias +
      '"';
    return this.#wrap(
      fields,
      projection(this.#state.fields) + "," + aggregate,
      "",
      [...other.#state.args, ...this.#state.args],
      other.#state.steps,
    );
  }
  #compatible(other) {
    valid(
      other instanceof ReportQuery &&
        !other.#state.sliced &&
        other.#state.scope === this.#state.scope &&
        this.#state.steps + other.#state.steps < 16,
    );
  }
  #combine(other, fields, expr, tail) {
    return this.#wrap(fields, expr, tail, [...this.#state.args, ...other.#state.args], other.#state.steps);
  }
  join(other, local, remote, aliases, kind = "inner") {
    this.#compatible(other);
    this.#require([local]);
    other.#require([remote, ...Object.values(aliases)]);
    valid(["inner", "left"].includes(kind) && Object.keys(aliases).length > 0);
    const fields = columns([...this.#state.fields, ...Object.keys(aliases)]);
    const values = Object.entries(aliases).map(([alias, key]) => 'd."' + key + '" AS "' + alias + '"');
    const expr = projection(this.#state.fields) + "," + values.join(",");
    const tail =
      (kind === "left" ? " LEFT JOIN " : " JOIN ") +
      "(" +
      other.#state.text +
      ') d ON b."' +
      local +
      '"=d."' +
      remote +
      '"';
    return this.#combine(other, fields, expr, tail);
  }
  inQuery(local, other, remote) {
    this.#compatible(other);
    this.#require([local]);
    other.#require([remote]);
    const tail = ' WHERE b."' + local + '" IN (SELECT d."' + remote + '" FROM (' + other.#state.text + ") d)";
    return this.#combine(other, this.#state.fields, projection(this.#state.fields), tail);
  }
  #set(other, op) {
    this.#compatible(other);
    const { fields } = this.#state;
    valid(JSON.stringify(fields) === JSON.stringify(other.#state.fields));
    const tail = " " + op + " SELECT " + projection(fields) + " FROM (" + other.#state.text + ") b";
    return this.#combine(other, fields, projection(fields), tail);
  }
  union(other) {
    return this.#set(other, "UNION");
  }
  difference(other) {
    return this.#set(other, "EXCEPT");
  }
  intersection(other) {
    return this.#set(other, "INTERSECT");
  }
  window(alias, op, partition, order, field = "") {
    valid(Array.isArray(partition) && Array.isArray(order));
    const parts = partition.length ? columns(partition) : [];
    this.#require(parts);
    this.orderBy(...order);
    const fields = columns([...this.#state.fields, alias]);
    const terms = order.map(
      (term) => 'b."' + term.replace(/^-/, "") + '"' + (term.startsWith("-") ? " DESC" : "") + " NULLS LAST",
    );
    const over =
      (parts.length ? "PARTITION BY " + projection(parts) + " " : "") + "ORDER BY " + terms.join(",");
    let expr;
    if (op === "running_sum") {
      this.#require([field]);
      expr =
        'CAST(SUM(b."' +
        field +
        '") OVER (' +
        over +
        " ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS DOUBLE PRECISION)";
    } else {
      valid(["rank", "dense_rank", "row_number"].includes(op) && field === "");
      expr = op.toUpperCase() + "() OVER (" + over + ")";
    }
    return this.#wrap(fields, projection(this.#state.fields) + "," + expr + ' AS "' + alias + '"');
  }
  groupBy(...keys) {
    this.#require(keys);
    return {
      aggregate: (spec) => {
        const entries = Object.entries(spec);
        valid(entries.length > 0);
        const fields = columns([...keys, ...entries.map(([alias]) => alias)]);
        const items = entries.map(([alias, expr]) => this.#measure("b", expr) + ' AS "' + alias + '"');
        if (keys.length) items.unshift(projection(keys));
        return this.#wrap(fields, items.join(","), keys.length ? " GROUP BY " + projection(keys) : "");
      },
    };
  }
  aggregate(spec) {
    return this.groupBy().aggregate(spec);
  }
  orderBy(...order) {
    valid(order.every((term) => typeof term === "string"));
    const keys = columns(order.map((term) => term.replace(/^-/, "")));
    this.#require(keys);
    return this.#branch({ order });
  }
  slice(start, end) {
    valid(
      this.#state.order.length &&
        Number.isInteger(start) &&
        Number.isInteger(end) &&
        start >= 0 &&
        start <= end &&
        end - start <= 10000 &&
        end <= 10000000,
    );
    return this.#branch({ offset: start, limit: end - start, sliced: true });
  }
  #page(text, reverse = false, limit = this.#state.limit, offset = this.#state.offset) {
    const { order } = this.#state;
    const terms = order.map(
      (term) =>
        '"' +
        term.replace(/^-/, "") +
        '"' +
        (term.startsWith("-") !== reverse ? " DESC" : "") +
        (reverse ? " NULLS FIRST" : " NULLS LAST"),
    );
    const sort = terms.length ? " ORDER BY " + terms.join(",") : "";
    return text + sort + " LIMIT " + limit + " OFFSET " + offset;
  }
  // An explicit slice changes the result. The implicit delivery limit only caps returned rows.
  #source() {
    const { text, sliced } = this.#state;
    return sliced ? this.#page(text) : text;
  }
  sql() {
    return { text: this.#page(this.#state.text), args: [...this.#state.args] };
  }
  async list(db) {
    return this.#read(db, this.#page(this.#state.text));
  }
  async #read(db, text, fields = this.#state.fields, args = this.#state.args) {
    const dialect = db.client.config.client;
    valid(["pg", "better-sqlite3"].includes(dialect));
    const result = await db.raw(text, [...args]);
    const rows = dialect === "pg" ? result.rows : result;
    return rows.map((row) =>
      Object.fromEntries(
        fields.map((key) => {
          const v = row[key];
          // node-postgres returns INT8 as strings. Convert only PostgreSQL's
          // advertised INT8 columns, keeping identifiers such as "001" intact.
          const value =
            v !== null && dialect === "pg" && result.fields.find((f) => f.name === key)?.dataTypeID === 20
              ? Number(v)
              : v;
          valid(scalar(value));
          return [key, value];
        }),
      ),
    );
  }
  async #total(db, text) {
    const rows = await this.#read(db, text, ["total"]);
    valid(rows.length === 1 && Number.isSafeInteger(rows[0].total) && rows[0].total >= 0);
    return rows[0].total;
  }
  async count(db) {
    return this.#total(db, "SELECT COUNT(*) AS total FROM (" + this.#source() + ") b");
  }
  async exists(db) {
    return (
      (await this.#total(db, "SELECT CASE WHEN EXISTS (" + this.#source() + ") THEN 1 ELSE 0 END AS total")) >
      0
    );
  }
  async get(db, ...filter) {
    valid(filter.length <= 1);
    const q = filter.length ? this.filter(filter[0]) : this;
    const { text, limit } = q.#state;
    const rows = await q.#read(db, q.#page(text, false, Math.min(limit, 2)));
    if (rows.length === 1) return rows[0];
    const code = rows.length === 0 ? "NO_ROWS" : "MULTIPLE_ROWS";
    throw Object.assign(new Error("Expected one matching report row."), { code });
  }
  async #edge(db, reverse) {
    const { order, text, limit, offset, sliced } = this.#state;
    valid(order.length);
    const page = reverse && sliced;
    const source = page
      ? "SELECT " + projection(this.#state.fields) + " FROM (" + this.#source() + ") b"
      : text;
    const rows = await this.#read(db, this.#page(source, reverse, Math.min(limit, 1), page ? 0 : offset));
    return rows[0] ?? null;
  }
  async first(db) {
    return this.#edge(db, false);
  }
  async last(db) {
    return this.#edge(db, true);
  }
  async valuesList(db, ...fields) {
    valid(fields.length === 1);
    this.#require(fields);
    const text = "SELECT " + projection(fields) + " FROM (" + this.#state.text + ") b";
    const rows = await this.#read(db, this.#page(text), fields);
    return rows.map((row) => row[fields[0]]);
  }
  // The two reads use the supplied connection or transaction. The caller
  // chooses the isolation level when both reads need a shared snapshot.
  async prefetch(db, alias, local, child, remote, ...fields) {
    this.#compatible(child);
    this.#require([local]);
    child.#require([remote, ...columns(fields)]);
    const parent = this.#state,
      related = child.#state;
    const bindings = parent.args.length + related.args.length;
    valid(related.order.length && bindings <= 800);
    valid(columns([...parent.fields, alias]).length + fields.length <= 64);
    const maxRows = 10000;
    const parents = await this.#read(
      db,
      this.#page(parent.text, false, parent.sliced ? parent.limit : maxRows + 1),
    );
    valid(parents.length <= maxRows);
    const positions = new Map();
    for (const row of parents) {
      row[alias] = [];
      const key = row[local];
      if (key === null) continue;
      if (!positions.has(key)) {
        valid(bindings + positions.size < 800);
        positions.set(key, []);
      }
      positions.get(key).push(row);
    }
    if (!positions.size) return parents;
    let remaining = maxRows - parents.length;
    const selected = [...new Set([...fields, remote])];
    const sql =
      "SELECT " +
      projection(selected) +
      " FROM (" +
      related.text +
      ') b WHERE b."' +
      remote +
      '" IN (?' +
      ",?".repeat(positions.size - 1) +
      ")";
    const rows = await child.#read(db, child.#page(sql, false, remaining + 1), selected, [
      ...related.args,
      ...positions.keys(),
    ]);
    for (const row of rows) {
      const matches = positions.get(row[remote]);
      valid(matches && matches.length <= remaining);
      remaining -= matches.length;
      for (const match of matches)
        match[alias].push(Object.fromEntries(fields.map((field) => [field, row[field]])));
    }
    return parents;
  }
  static models(scope, grants, ...definitions) {
    valid(Array.isArray(grants) && definitions.length);
    const reports = new Map();
    const seen = new Set();
    const views = new Set();
    const models = new Map();
    const pinned = {
      tenant: scope.tenant,
      subject: scope.subject,
      purpose: scope.purpose,
      revision: scope.revision,
    };
    for (const { module: m, view, fields } of definitions) {
      const [name] = columns([m.module]);
      const direct = sqlReport(view, pinned, fields);
      const allowed = direct.#state.fields;
      valid(
        !seen.has(name.toLowerCase()) &&
          !views.has(view.toLowerCase()) &&
          typeof m.readGrant === "string" &&
          m.readGrant &&
          grants.includes(m.readGrant),
      );
      valid(
        allowed.includes(m.idField) && allowed.every((k) => k === m.idField || m.publicFields.includes(k)),
      );
      seen.add(name.toLowerCase());
      views.add(view.toLowerCase());
      models.set(name, m);
      reports.set(name, direct.#branch({ model: { id: m.idField, links: new Map() } }));
    }
    for (const { module: m } of definitions) {
      const state = reports.get(m.module).#state;
      columns([...state.fields, ...Object.keys(m.relations)]);
      for (const [alias, rel] of Object.entries(m.relations)) {
        const target = reports.get(rel.module);
        valid(
          target &&
            Object.keys(rel).every((k) => ["module", "via", "fields", "forward", "limit"].includes(k)),
        );
        const id = target.#state.model.id;
        const { forward = false, limit = forward ? 1 : 25 } = rel;
        valid(
          typeof forward === "boolean" &&
            Number.isInteger(limit) &&
            limit >= 1 &&
            limit <= (forward ? 1 : 100),
        );
        const local = forward ? rel.via : m.idField,
          remote = forward ? id : rel.via;
        const owner = forward ? m : models.get(rel.module);
        valid(
          Object.hasOwn(owner.references, rel.via) &&
            owner.references[rel.via] === (forward ? rel.module : m.module),
        );
        const fields = columns([id, ...columns(rel.fields)]);
        valid(state.fields.includes(local));
        target.#require([remote, ...fields]);
        state.model.links.set(alias, { target, local, remote, forward, fields, limit });
      }
    }
    return Object.freeze(Object.fromEntries(reports));
  }
  #relation(alias) {
    const { model, fields, steps } = this.#state;
    const link = model?.links.get(alias);
    if (
      link &&
      fields.includes(model.id) &&
      fields.includes(link.local) &&
      fields.length + 1 + link.fields.length <= 64 &&
      steps + link.target.#state.steps < 16
    )
      return link;
  }
  relatedNames() {
    return Array.from(this.#state.model?.links.keys() ?? [])
      .filter((k) => this.#relation(k))
      .sort();
  }
  async selectRelated(db, alias) {
    const link = this.#relation(alias);
    valid(link?.forward);
    const { target, local, remote, fields } = link;
    const parent = this.#state;
    const slots = fields.map((_, i) => "kp_target_" + i);
    const related = fields.map((key, i) => 'd."' + key + '" AS ' + slots[i]).join(",");
    const text =
      "SELECT * FROM (SELECT b.*," +
      related +
      ",d.kp_matches FROM (" +
      this.#source() +
      ') b LEFT JOIN (SELECT v.*, COUNT(*) OVER (PARTITION BY v."' +
      remote +
      '") AS kp_matches FROM (' +
      target.#state.text +
      ') v) d ON b."' +
      local +
      '"=d."' +
      remote +
      '") p';
    const args = [...parent.args, ...target.#state.args];
    valid(args.length <= 800);
    const rows = await this.#read(
      db,
      this.#page(text, false, 10001, 0),
      [...parent.fields, ...slots, "kp_matches"],
      args,
    );
    valid(rows.length <= 10000);
    const seen = new Set();
    return rows.map((row) => {
      registerID(row[parent.model.id], seen);
      const item = Object.fromEntries(parent.fields.map((key) => [key, row[key]]));
      item[alias] = null;
      if (row.kp_matches !== null) {
        valid(
          row.kp_matches === 1 &&
            typeof row.kp_target_0 === "string" &&
            row.kp_target_0 &&
            row.kp_target_0 === row[local],
        );
        item[alias] = Object.fromEntries(fields.map((key, i) => [key, row[slots[i]]]));
      }
      return item;
    });
  }
  async prefetchRelated(db, alias) {
    const link = this.#relation(alias);
    valid(link && !link.forward);
    const { target, local, remote, fields, limit } = link;
    const id = target.#state.model.id;
    const parents = new Set(),
      children = new Set();
    const rows = await this.prefetch(db, alias, local, target.orderBy(id), remote, ...fields);
    for (const row of rows) {
      registerID(row[this.#state.model.id], parents);
      for (const child of row[alias]) registerID(child[id], children);
      row[alias] = row[alias].slice(0, limit);
    }
    return rows;
  }
}
function registerID(id, seen) {
  valid(typeof id === "string" && id && !seen.has(id));
  seen.add(id);
}
export const modelReports = ReportQuery.models;
export function sqlReport(view, scope, fields) {
  valid(ident(view) && view.startsWith("kp_report_") && view.length > "kp_report_".length);
  const keys = columns(fields);
  const args = [scope.tenant, scope.subject, scope.purpose, scope.revision];
  valid(args.every((x) => typeof x === "string" && x.trim() && x.length <= 256));
  return new ReportQuery(internal, {
    scope: JSON.stringify(args),
    fields: keys,
    args,
    steps: 1,
    order: [],
    offset: 0,
    limit: 10000,
    sliced: false,
    text:
      "SELECT " +
      projection(keys) +
      ' FROM "' +
      view +
      '" b WHERE b.kp_tenant=? AND b.kp_subject=? AND b.kp_purpose=? AND b.kp_revision=?',
  });
}
