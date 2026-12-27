// Disposable local HTTPS issuer. Pass a private temporary directory owned by the test.
const { execFileSync } = require("node:child_process");
const { generateKeyPairSync, randomBytes, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const https = require("node:https");
const path = require("node:path");
const jwt = require("jsonwebtoken");
const nonce = () => randomBytes(32).toString("base64url");
const seconds = () => Math.floor(Date.now() / 1000);

function localCertificate(folder, cert) {
  const key = path.join(folder, "issuer.key");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-nodes",
      "-newkey",
      "rsa:2048",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-days",
      "1",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "pipe" },
  );
  try {
    return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  } finally {
    fs.unlinkSync(key);
  }
}

async function issuer(t, folder, material) {
  const cert = path.join(folder, "issuer.pem");
  const credentials = material ? { key: material.key, cert: material.cert } : localCertificate(folder, cert);
  const client = "private-reader";
  const secret = nonce();
  const audience = "review-api";
  const state = { active: true, introspections: 0, discoveries: 0, redirects: 0 };
  const session = new Map();
  const logins = new Map();
  const keys = new Map();
  let privateKey;
  function rotate(kid) {
    const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
    keys.set(kid, { kid, use: "sig", alg: "RS256", ...pair.publicKey.export({ format: "jwk" }) });
    state.kid = kid;
    privateKey = pair.privateKey;
  }
  rotate("initial");
  let url;
  function issue(claims = {}, header = {}) {
    const payload = {
      iss: url,
      aud: audience,
      sub: "operator",
      iat: seconds(),
      exp: seconds() + 240,
      jti: randomUUID(),
      sid: randomUUID(),
      tenantId: "east",
      purpose: "claims",
      principalType: "human",
      amr: ["mfa"],
      permissions: ["claim:read"],
      organizationId: "team",
      ...claims,
    };
    const token = jwt.sign(payload, privateKey, {
      algorithm: "RS256",
      header: { typ: "at+jwt", kid: state.kid, ...header },
    });
    session.set(token, payload);
    return token;
  }
  const server = https.createServer(
    credentials,
    async (req, res) => {
      const endpoint = new URL(req.url, url);
      const respond = (data, status = 200) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(data));
      };
      if (endpoint.pathname === "/realms/local/.well-known/openid-configuration") {
        state.discoveries++;
        if (state.redirect) {
          res.writeHead(302, { location: url + "/redirect" });
          return res.end();
        }
        if (state.oversize) return respond({ description: ".".repeat(262145) });
        return respond({
          issuer: url,
          authorization_endpoint: url + "/login",
          jwks_uri: url + "/jwks",
          token_endpoint: url + "/token",
          introspection_endpoint: url + "/status",
          authorization_response_iss_parameter_supported: true,
          code_challenge_methods_supported: ["S256"],
          id_token_signing_alg_values_supported: ["RS256"],
          ...state.metadata,
        });
      }
      if (endpoint.pathname.endsWith("/redirect")) state.redirects++;
      if (endpoint.pathname.endsWith("/jwks")) return respond({ keys: [...keys.values()] });
      if (endpoint.pathname.endsWith("/login")) {
        const q = endpoint.searchParams;
        if (
          q.get("client_id") !== client ||
          q.get("code_challenge_method") !== "S256" ||
          !q.get("nonce") ||
          !q.get("state") ||
          q.get("response_type") !== "code"
        )
          return respond({}, 400);
        const code = nonce();
        logins.set(code, q);
        const callback = new URL(q.get("redirect_uri"));
        callback.search = new URLSearchParams({ iss: url, code, state: q.get("state") });
        res.writeHead(302, { location: callback.href });
        return res.end();
      }
      const basic = req.headers.authorization || "";
      if (
        !basic.startsWith("Basic ") ||
        decodeURIComponent(Buffer.from(basic.slice(6), "base64").toString()) !== client + ":" + secret
      )
        return respond({}, 401);
      let body = "";
      for await (const part of req) body += part;
      const form = new URLSearchParams(body);
      if (endpoint.pathname.endsWith("/status")) {
        state.introspections++;
        if (state.down) return respond({ error: "temporarily_unavailable" }, 503);
        const payload = session.get(form.get("token"));
        return respond(payload ? { ...payload, active: state.active, ...state.status } : { active: false });
      }
      if (endpoint.pathname.endsWith("/token")) {
        const q = logins.get(form.get("code"));
        logins.delete(form.get("code"));
        if (
          !q ||
          form.get("grant_type") !== "authorization_code" ||
          q.get("redirect_uri") !== form.get("redirect_uri") ||
          (await require("openid-client").calculatePKCECodeChallenge(form.get("code_verifier"))) !==
            q.get("code_challenge")
        )
          return respond({}, 400);
        const access = issue();
        const payload = session.get(access);
        const id = jwt.sign(
          {
            iss: url,
            sub: payload.sub,
            aud: client,
            sid: payload.sid,
            exp: payload.exp,
            nonce: q.get("nonce"),
            ...state.idOverrides,
          },
          privateKey,
          { algorithm: "RS256", header: { kid: state.kid } },
        );
        return respond({ token_type: "Bearer", expires_in: 240, id_token: id, access_token: access });
      }
      return respond({}, 404);
    },
  );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  url = "https://127.0.0.1:" + server.address().port + "/realms/local";
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  return {
    issue,
    state,
    rotate,
    env: {
      ...(!material && { NODE_EXTRA_CA_CERTS: cert }),
      OIDC_DISCOVERY: "true",
      AUTH_MODE: "jwt",
      JWT_ISSUER: url,
      JWT_AUDIENCE: audience,
      TENANT_ID: "east",
      SERVICE_PURPOSE: "claims",
      SERVICE_SUBJECTS: "reader-service",
      KIMEPOP_OIDC_CLIENT_ID: client,
      KIMEPOP_OIDC_CLIENT_SECRET: secret,
      KIMEPOP_OIDC_PERMISSIONS: "claim:read claim:create",
    },
  };
}

module.exports = { issuer };
