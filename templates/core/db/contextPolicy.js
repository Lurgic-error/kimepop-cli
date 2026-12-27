// Compile only trusted declarations and the authenticated principal. The same
// subject tests drive the database predicate and the offline one-record check.
// No expression, query key or regular expression comes from a request.
function exact(grants, namespace, value, claim) {
  if (!value) return true;
  const key = namespace + ":";
  return (claim == null || claim === value) && grants.has(key + value) &&
    ![...grants].some(g => typeof g === "string" && g.startsWith(key) && g !== key + value);
}

const owner = "createdBy.userId", editor = "lastModifiedBy.userId";
const valid = s => typeof s === "string" && /\S/.test(s);
const scalar = field => ({ $expr: { $eq: [{ $type: "$" + field }, "string"] } });

function plan(policy, principal, moduleName, idField, action, now = Date.now()) {
  const { id, grants, organizationId, tenantId, purpose, type } = principal;
  const excluded = { filter: { [idField]: { $in: [] } }, accepts: () => false };
  if (!valid(id) || !Array.isArray(grants) || !Number.isFinite(now)) return excluded;
  const rights = new Set(grants);
  if (!exact(rights, "tenant", policy.tenant, tenantId) ||
      !exact(rights, "organization", policy.organization, organizationId)) return excluded;

  const allowed = [], denied = [];
  const constraints = [
    { [owner]: { $regex: "\\S" }, [idField]: { $regex: "\\S" } },
    scalar(owner), scalar(idField),
  ];
  const prefix = moduleName + ":assigned:";
  const ids = new Set((principal.assignments || grants)
    .filter(g => typeof g === "string" && g.startsWith(prefix))
    .map(g => g.slice(prefix.length)).filter(key => valid(key) && key !== "*"));
  const conditions = {
    any: { filter: { [idField]: { $exists: true } }, test: () => true },
    assigned: { filter: { [idField]: { $in: [...ids] } }, test: row => ids.has(row[idField]) },
    creator: { filter: { [owner]: id }, test: row => row.createdBy.userId === id },
    independent: {
      filter: { $and: [
        { [owner]: { $ne: id } },
        { [editor]: { $ne: id, $regex: "\\S" } },
        scalar(editor),
      ] },
      test: row => row.createdBy.userId !== id && valid(row.lastModifiedBy?.userId) && row.lastModifiedBy.userId !== id,
    },
  };

  for (const rule of policy.rules) {
    if (!rule.actions.includes(action) ||
        (rule.role && !rights.has("role:" + rule.role)) ||
        (rule.purpose && (!rights.has("purpose:" + rule.purpose) || (purpose != null && purpose !== rule.purpose))) ||
        (rule.subject === "independent" && type !== "human")) continue;
    if ((rule.from && !Number.isFinite(Date.parse(rule.from))) ||
        (rule.until && !Number.isFinite(Date.parse(rule.until))) ||
        !Object.hasOwn(conditions, rule.subject)) return excluded;
    if ((rule.from && now < Date.parse(rule.from)) || (rule.until && now >= Date.parse(rule.until))) continue;
    (rule.effect === "allow" ? allowed : denied).push(conditions[rule.subject]);
  }
  if (!allowed.length) return excluded;
  constraints.push({ $or: allowed.map(item => item.filter) });
  if (denied.length) constraints.push({ $nor: denied.map(item => item.filter) });
  return {
    filter: { $and: constraints },
    accepts: row => valid(row?.[idField]) && valid(row?.createdBy?.userId) &&
      allowed.some(item => item.test(row)) && !denied.some(item => item.test(row)),
  };
}

module.exports = { plan };
