// Only the trusted deployment selects a tenant and service purpose. Claims
// forwarded by clients can prove scope but cannot select another database.
const fields = {
  tenant: ["tenantId", "tenant_id", "kpTenant"],
  purpose: ["servicePurpose", "service_purpose", "kpPurpose"],
};
const valid = (value) => typeof value === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(value);

function isolatedClaims(env, actorFields = []) {
  if (env.KIMEPOP_TENANT_MODE === undefined) return null;
  const tenant = env.TENANT_ID,
    purpose = env.SERVICE_PURPOSE;
  if (
    env.KIMEPOP_TENANT_MODE !== "isolated" ||
    env.AUTH_MODE !== "jwt" ||
    env.KIMEPOP_API_KEYS ||
    !valid(tenant) ||
    !valid(purpose) ||
    !env.JWT_ISSUER?.trim() ||
    !env.JWT_AUDIENCE?.trim() ||
    Buffer.byteLength(env.JWT_SECRET?.trim() || "") < 32
  )
    throw Error("Invalid isolated tenant configuration.");
  if (
    Object.entries(fields).some(([key, aliases]) =>
      [key, ...aliases].some((name) => actorFields.includes(name)),
    )
  )
    throw Error("Tenant scope cannot be mapped to an actor attribute.");
  return Object.freeze({ tenant, purpose });
}
function scopeMatches(claims, scope) {
  if (!scope) return true;
  return Object.entries(fields).every(
    ([key, aliases]) =>
      Object.hasOwn(claims, key) &&
      claims[key] === scope[key] &&
      aliases.every((alias) => !Object.hasOwn(claims, alias) || claims[alias] === scope[key]),
  );
}

module.exports = { isolatedClaims, scopeMatches };
