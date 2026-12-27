// Pure validation, shared by the generated service and the console. Never
// execute a project's copy in the console or return provisioned values.
const oidcDependencies = Object.freeze({
  jose: "6.2.19",
  "openid-client": "6.8.4",
  oauth4webapi: "3.8.6",
});

const permission = /^[A-Za-z][A-Za-z0-9_-]{0,63}:[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const reserved = /^(users?|roles?|sessions?|auth|admin|console|workflow):/i;
const name = (s) => typeof s === "string" && /^[A-Za-z][A-Za-z0-9_-]{0,62}$/.test(s);
const exact = (s) => typeof s === "string" && /^[!-~]{1,256}$/.test(s) && !s.includes("*");
const operation = (s) => typeof s === "string" && permission.test(s) && !reserved.test(s);
function list(raw, validate) {
  if (typeof raw !== "string" || raw.length > 33000) return false;
  const values = raw.split(" ");
  return values.length <= 128 && values.every(validate) && new Set(values).size === values.length;
}

function trustedURL(raw, allowOrigin = false) {
  if (typeof raw !== "string" || raw.length > 2048 || !URL.canParse(raw)) return false;
  const url = new URL(raw);
  return (
    url.protocol === "https:" &&
    !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    !raw.includes("*") &&
    (url.origin + url.pathname === raw || (allowOrigin && url.origin === raw))
  );
}

function checkProfile(env, runtime = "node") {
  if (env.OIDC_DISCOVERY !== "true" || env.AUTH_MODE !== "jwt")
    throw Error("OIDC requires explicit discovery and JWT authentication.");
  if (
    [
      "JWT_SECRET",
      "JWT_SECRET_FILE",
      "JWT_PUBLIC_KEYS",
      "KIMEPOP_ACCOUNT_POLICY",
      "KIMEPOP_IAM_ORIGIN",
      "KIMEPOP_CONSOLE_IAM",
      "KIMEPOP_API_KEYS",
      "KIMEPOP_TENANT_MODE",
      "KIMEPOP_WORKLOAD_ISSUERS",
    ].some((key) => env[key] !== undefined)
  )
    throw Error("OIDC requires a dedicated consumer without another identity or tenant profile.");
  const issuer = env.JWT_ISSUER;
  if (!trustedURL(issuer, true) || issuer.endsWith("/") || issuer.includes("/.well-known/"))
    throw Error("Use an exact HTTPS OIDC issuer without a trailing slash, query or fragment.");
  if (!exact(env.JWT_AUDIENCE) || !name(env.TENANT_ID) || !name(env.SERVICE_PURPOSE))
    throw Error("Set the OIDC API audience, tenant and service purpose.");
  if (env.SERVICE_SUBJECTS && !list(env.SERVICE_SUBJECTS, exact))
    throw Error("Use up to 128 distinct OIDC service subjects separated by spaces.");
  if (env.KIMEPOP_OIDC_REQUIRE_HUMAN !== undefined && env.KIMEPOP_OIDC_REQUIRE_HUMAN !== "true")
    throw Error("Only true is accepted for the optional OIDC human sign-in requirement.");
  if (!list(env.KIMEPOP_OIDC_PERMISSIONS, operation))
    throw Error("Select 1–128 distinct OIDC business permissions without wildcards or privileged grants.");
  if (env.KIMEPOP_OIDC_ASSIGNED_MODULES !== undefined) {
    const operations = env.KIMEPOP_OIDC_PERMISSIONS.split(" ");
    const assigned = (module) => /^[A-Za-z][A-Za-z0-9_]{0,62}$/.test(module) &&
      operations.some((grant) => grant.startsWith(module + ":"));
    if (runtime !== "node" || !list(env.KIMEPOP_OIDC_ASSIGNED_MODULES, assigned))
      throw Error("Select distinct Node.js OIDC assignment modules with a matching operation for each.");
  }
  if (
    !exact(env.KIMEPOP_OIDC_CLIENT_ID) ||
    env.KIMEPOP_OIDC_CLIENT_ID === env.JWT_AUDIENCE ||
    typeof env.KIMEPOP_OIDC_CLIENT_SECRET !== "string" ||
    !/^[!-~]{32,4096}$/.test(env.KIMEPOP_OIDC_CLIENT_SECRET)
  )
    throw Error(
      "Provision a distinct OIDC client ID and a confidential client secret in the launch environment.",
    );
  if (env.KIMEPOP_OIDC_REDIRECT_URI !== undefined && !trustedURL(env.KIMEPOP_OIDC_REDIRECT_URI))
    throw Error("Use a fixed HTTPS OIDC callback URL without a query or fragment.");
  return true;
}

module.exports = { checkProfile, oidcDependencies, trustedURL, exact, operation };
