// External resource servers only. Discovery and key locations come from the
// operator's issuer, never a token, a request header or a browser callback.
const { timingSafeEqual, createPublicKey } = require("node:crypto");
const { checkProfile, oidcDependencies, trustedURL, exact, operation } = require("./oidcProfile");
const { scopeMatches } = require("./tenantScope");
const verified = new WeakMap();
const records = new WeakMap();
const denied = () => Error("OIDC access denied.");
const signInFailed = () => Error("OIDC sign-in failed.");
const now = () => Math.floor(Date.now() / 1000);
const algorithms = ["RS256", "EdDSA"];
const maxBytes = 256 * 1024;

function checkKeys(body) {
  const { keys } = JSON.parse(body);
  if (!Array.isArray(keys) || !keys.length || keys.length > 64) throw denied();
  const seen = new Set();
  for (const key of keys) {
    if (key.use && key.use !== "sig") continue;
    if (!exact(key.kid) || seen.has(key.kid) || key.d || key.k) throw denied();
    seen.add(key.kid);
    const pub = createPublicKey({ key, format: "jwk" });
    if (pub.asymmetricKeyType === "rsa") {
      const { modulusLength, publicExponent } = pub.asymmetricKeyDetails;
      if (
        modulusLength < 2048 ||
        modulusLength > 8192 ||
        publicExponent !== 65537n ||
        (key.alg && key.alg !== "RS256")
      )
        throw denied();
    } else if (pub.asymmetricKeyType !== "ed25519" || (key.alg && key.alg !== "EdDSA")) throw denied();
  }
  if (!seen.size) throw denied();
}

async function discover(profile, client, jose) {
  const origin = new URL(profile.issuer).origin;
  const valid = (url) => trustedURL(url) && new URL(url).origin === origin;
  let jwks;
  async function request(endpoint, options) {
    const url = String(endpoint);
    if (!valid(url)) throw denied();
    const response = await fetch(url, { ...options, redirect: "error", credentials: "omit" });
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (
      response.status !== 200 ||
      !["application/json", "application/jwk-set+json"].includes(type) ||
      Number(response.headers.get("content-length")) > maxBytes
    ) {
      await response.body?.cancel();
      throw denied();
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      if ((size += chunk.length) > maxBytes) throw denied();
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks);
    if (url === jwks) checkKeys(body);
    return new Response(body, { headers: { "content-type": type } });
  }
  const config = await client.discovery(
    new URL(profile.issuer),
    profile.clientId,
    { id_token_signed_response_alg: "RS256", [client.clockTolerance]: 0 },
    client.ClientSecretBasic(profile.secret),
    { timeout: 4, [client.customFetch]: request, execute: [client.enableNonRepudiationChecks] },
  );
  const meta = config.serverMetadata();
  jwks = meta.jwks_uri;
  if (meta.issuer !== profile.issuer || !valid(jwks) || !valid(meta.introspection_endpoint)) throw denied();
  for (const key of ["authorization_endpoint", "token_endpoint", "end_session_endpoint"])
    if (meta[key] !== undefined && !valid(meta[key])) throw denied();
  if (
    profile.callback &&
    (!meta.authorization_endpoint ||
      !meta.token_endpoint ||
      !meta.code_challenge_methods_supported?.includes("S256"))
  )
    throw denied();
  const keys = jose.createRemoteJWKSet(new URL(jwks), {
    [jose.customFetch]: request,
    timeoutDuration: 4000,
    cooldownDuration: 30000,
    cacheMaxAge: 300000,
  });
  return { config, keys };
}

function grants(claims) {
  if (Object.hasOwn(claims, "permissions")) {
    if (
      !Array.isArray(claims.permissions) ||
      claims.permissions.length > 256 ||
      !claims.permissions.every((grant) => typeof grant === "string")
    )
      throw denied();
    return claims.permissions;
  }
  if (typeof claims.scope !== "string") return [];
  return claims.scope.split(" ").filter((value) => value.includes(":"));
}

function organization(claims) {
  const values = ["organizationId", "organization", "orgId", "organization_id", "org_id"]
    .filter((key) => Object.hasOwn(claims, key))
    .map((key) => claims[key]);
  if (values.some((value) => !exact(value) || value !== values[0])) throw denied();
  return values[0];
}

function checkActor(claims, profile) {
  const kind = claims.principalType;
  if (
    !exact(claims.sub) ||
    !exact(claims.jti) ||
    claims.iss !== profile.issuer ||
    !(
      claims.aud === profile.audience ||
      (Array.isArray(claims.aud) && claims.aud.length === 1 && claims.aud[0] === profile.audience)
    ) ||
    (Object.hasOwn(claims, "userId") && claims.userId !== claims.sub) ||
    claims.tenantId !== profile.tenant ||
    !scopeMatches({ tenant: profile.tenant, ...claims }, profile) ||
    !Number.isSafeInteger(claims.exp) ||
    claims.exp <= now() ||
    claims.enabled === false ||
    claims.disabled === true ||
    claims.retired === true ||
    claims.revoked === true ||
    claims.active === false ||
    claims.kpSession !== undefined
  )
    throw denied();
  if (kind === "human") {
    if (
      profile.services.has(claims.sub) ||
      claims.sub.startsWith("service:") ||
      !Array.isArray(claims.amr) ||
      !claims.amr.includes("mfa")
    )
      throw denied();
  } else if (kind !== "service" || profile.requireHuman || !profile.services.has(claims.sub)) throw denied();
}

function createProvider(env = process.env, fields = []) {
  checkProfile(env);
  const load = process.getBuiltinModule("module").createRequire(__filename);
  for (const [pkg, version] of Object.entries(oidcDependencies)) {
    if (load(pkg + "/package.json").version !== version) throw Error("Install the reviewed OIDC dependencies.");
  }
  const client = load("openid-client"),
    jose = load("jose");
  const profile = {
    issuer: env.JWT_ISSUER,
    audience: env.JWT_AUDIENCE,
    tenant: env.TENANT_ID,
    purpose: env.SERVICE_PURPOSE,
    services: new Set((env.SERVICE_SUBJECTS || "").split(" ")),
    // Keep machine names reserved even when only people may sign in.
    requireHuman: env.KIMEPOP_OIDC_REQUIRE_HUMAN === "true",
    allowed: new Set(env.KIMEPOP_OIDC_PERMISSIONS.split(" ")),
    assignments: env.KIMEPOP_OIDC_ASSIGNED_MODULES?.split(" ") || [],
    clientId: env.KIMEPOP_OIDC_CLIENT_ID,
    secret: env.KIMEPOP_OIDC_CLIENT_SECRET,
    callback: env.KIMEPOP_OIDC_REDIRECT_URI,
  };
  let discovery,
    retry = 0;
  function provider() {
    if (retry > Date.now()) throw denied();
    discovery ??= discover(profile, client, jose).catch(() => {
      discovery = undefined;
      retry = Date.now() + 30000;
      throw denied();
    });
    return discovery;
  }
  async function verify(token, req) {
    try {
      if (typeof token !== "string" || token.length > 8192) throw denied();
      const head = jose.decodeProtectedHeader(token);
      if (!exact(head.kid) || !algorithms.includes(head.alg) || head.jwk || head.jku || head.x5u)
        throw denied();
      const { config, keys } = await provider();
      const { payload } = await jose.jwtVerify(token, keys, {
        algorithms,
        typ: "at+jwt",
        issuer: profile.issuer,
        audience: profile.audience,
        requiredClaims: ["iat", "exp", "sub", "jti"],
        maxTokenAge: 900,
      });
      if (!Number.isSafeInteger(payload.iat) || payload.exp <= payload.iat || payload.exp - payload.iat > 900)
        throw denied();
      checkActor(payload, profile);
      const signed = grants(payload);
      const org = organization(payload);
      // Confirm active authority on every request. The provider may narrow
      // grants immediately. Introspection may never add a new signed right.
      const active = await client.tokenIntrospection(config, token, { token_type_hint: "access_token" });
      if (active.active !== true) throw denied();
      checkActor(active, profile);
      if (
        ["sub", "jti", "principalType", "sid", "exp"].some((key) => payload[key] !== active[key]) ||
        organization(active) !== org
      )
        throw denied();
      const current = new Set(grants(active));
      const permitted = (grant) => operation(grant) && profile.allowed.has(grant) && current.has(grant);
      if (payload.principalType === "service" && signed.some((grant) => !permitted(grant))) throw denied();
      const actor = {
        userId: payload.sub,
        sub: payload.sub,
        principalType: payload.principalType,
        tenantId: profile.tenant,
        purpose: profile.purpose,
        exp: payload.exp,
        permissions: Object.freeze([...new Set(signed.filter(permitted))]),
        ...(org && { organizationId: org }),
        ...(exact(payload.sid) && { sid: payload.sid }),
      };
      // Project-specific assignment attributes must still agree with the
      // live issuer. Provider groups and application roles are never grants.
      for (const key of fields) {
        if (key in actor || ["roles", "role", "groups", "realm_access", "resource_access"].includes(key))
          continue;
        if (!Object.hasOwn(payload, key) && !Object.hasOwn(active, key)) continue;
        if (payload[key] !== active[key] || !["string", "boolean", "number"].includes(typeof payload[key]))
          throw denied();
        actor[key] = payload[key];
      }
      // Keep assignment evidence out of the actor and ordinary operation
      // grants. A live human attestation applies only to approved modules.
      if (req && profile.assignments.length && actor.principalType === "human" &&
          signed.includes("workflow:human") && current.has("workflow:human")) {
        const approved = new Map();
        for (const name of profile.assignments) {
          if (!actor.permissions.some((grant) => grant.startsWith(name + ":"))) continue;
          const prefix = name + ":assigned:";
          const matching = signed.filter((grant) => grant.startsWith(prefix) && current.has(grant) &&
            /^[A-Za-z0-9_-]{1,128}$/.test(grant.slice(prefix.length)));
          approved.set(name, Object.freeze(matching));
        }
        records.set(req, (name, id) =>
          actor.userId === id && now() < actor.exp ? approved.get(name) : undefined);
      }
      return Object.freeze(actor);
    } catch {
      throw denied();
    }
  }
  async function authenticate(req, token) {
    verified.delete(req);
    records.delete(req);
    const actor = await verify(token, req);
    verified.set(req, actor);
    return actor;
  }
  async function beginSignIn(binding) {
    try {
      if (!profile.callback || typeof binding !== "string" || !/^[a-zA-Z0-9_-]{32,256}$/.test(binding))
        throw signInFailed();
      const { config } = await provider();
      const pkceCodeVerifier = client.randomPKCECodeVerifier();
      const expectedState = client.randomState(),
        expectedNonce = client.randomNonce();
      const url = client.buildAuthorizationUrl(config, {
        response_type: "code",
        redirect_uri: profile.callback,
        scope: ["openid", ...profile.allowed].join(" "),
        state: expectedState,
        nonce: expectedNonce,
        code_challenge_method: "S256",
        code_challenge: await client.calculatePKCECodeChallenge(pkceCodeVerifier),
      });
      const start = now();
      let used = false;
      // The host must retain this closure server-side, keyed by a private
      // browser session. Consume it before parsing the first callback.
      async function complete(currentBinding, callback) {
        if (used) throw signInFailed();
        used = true;
        try {
          if (
            typeof currentBinding !== "string" ||
            currentBinding.length !== binding.length ||
            !timingSafeEqual(Buffer.from(currentBinding), Buffer.from(binding)) ||
            now() >= start + 300
          )
            throw signInFailed();
          const reply = new URL(callback);
          const params = reply.searchParams;
          if (
            reply.origin + reply.pathname !== profile.callback ||
            reply.username ||
            reply.password ||
            reply.hash ||
            params.has("error") ||
            params.get("iss") !== profile.issuer ||
            ["state", "code", "iss"].some((key) => params.getAll(key).length !== 1) ||
            !params.get("code") ||
            params.get("code").length > 4096
          )
            throw signInFailed();
          const result = await client.authorizationCodeGrant(config, reply, {
            pkceCodeVerifier,
            expectedState,
            expectedNonce,
            idTokenExpected: true,
          });
          const id = result.claims(),
            actor = await verify(result.access_token);
          if (
            result.token_type.toLowerCase() !== "bearer" ||
            actor.principalType !== "human" ||
            !exact(id.sid) ||
            id.sid !== actor.sid ||
            id.sub !== actor.userId ||
            id.aud !== profile.clientId ||
            (id.azp !== undefined && id.azp !== profile.clientId) ||
            !Number.isSafeInteger(id.iat) ||
            id.iat < start - 60 ||
            id.iat > now()
          )
            throw signInFailed();
          const access = result.access_token;
          return Object.freeze({
            userId: actor.userId,
            expiresAt: actor.exp,
            authorization() {
              if (now() >= actor.exp) throw denied();
              return "Bearer " + access;
            },
          });
        } catch {
          throw signInFailed();
        }
      }
      return Object.freeze({ url: url.href, complete });
    } catch {
      throw signInFailed();
    }
  }
  return Object.freeze({ authenticate, beginSignIn });
}

function verifiedPrincipal(req) {
  const actor = verified.get(req);
  if (!actor) throw denied();
  return actor;
}
function recordAuthority(req) {
  const authority = records.get(req);
  records.delete(req);
  return authority || null;
}
module.exports = { createProvider, verifiedPrincipal, recordAuthority };
