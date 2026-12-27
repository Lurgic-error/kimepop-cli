// Optional local interoperability check. The exact image must already be
// installed. Never connect to an existing realm or read caller credentials.
const { randomBytes, randomUUID } = require("node:crypto");
const { setTimeout: pause } = require("node:timers/promises");
const fs = require("node:fs");
const https = require("node:https");
const path = require("node:path");
const assert = require("node:assert/strict");

const { image, localDocker } = require("../../integrations/keycloak/build.cjs");
const fresh = () => randomBytes(32).toString("base64url");
const audience = "review-api";
const claim = (name, value) => ({
  name,
  protocol: "openid-connect",
  protocolMapper: "oidc-hardcoded-claim-mapper",
  config: { "access.token.claim": "true", "introspection.token.claim": "true",
    "claim.name": name, "claim.value": value, "jsonType.label": "String" },
});
function createRealm(clients, browser, verifiers) {
  return {
    realm: "local",
    enabled: true,
    sslRequired: "all",
    accessTokenLifespan: 300,
    browserFlow: "mandatory-otp",
    authenticatorConfig: [
      { alias: "password-proof", config: { "default.reference.value": "pwd", "default.reference.maxAge": "300" } },
      { alias: "otp-proof", config: { "default.reference.value": "mfa", "default.reference.maxAge": "45" } },
    ],
    authenticationFlows: [{
      alias: "mandatory-otp", providerId: "basic-flow", topLevel: true, builtIn: false,
      authenticationExecutions: [
        { authenticator: "auth-username-password-form", authenticatorConfig: "password-proof",
          authenticatorFlow: false, requirement: "REQUIRED", priority: 10 },
        { authenticator: "auth-otp-form", authenticatorConfig: "otp-proof",
          authenticatorFlow: false, requirement: "REQUIRED", priority: 20 },
      ],
    }],
    clientScopes: [{
      name: "claim:read",
      protocol: "openid-connect",
      attributes: { "include.in.token.scope": "true" },
      protocolMappers: [
        claim("tenantId", "east"), claim("purpose", "claims"),
        { name: "audience", protocol: "openid-connect", protocolMapper: "oidc-audience-mapper",
          config: { "included.custom.audience": audience, "access.token.claim": "true",
            "introspection.token.claim": "true" } },
        { name: "subject", protocol: "openid-connect", protocolMapper: "oidc-sub-mapper",
          config: { "access.token.claim": "true", "introspection.token.claim": "true" } },
      ],
    }],
    clients: [...verifiers.map(verifier => ({
      ...verifier, enabled: true, publicClient: false, clientAuthenticatorType: "client-secret",
      standardFlowEnabled: false, directAccessGrantsEnabled: false, serviceAccountsEnabled: false,
      protocol: "openid-connect", fullScopeAllowed: false, defaultClientScopes: [], optionalClientScopes: [],
    })), ...clients.map(({ clientId, secret }) => ({
      clientId, secret, enabled: true, publicClient: false, clientAuthenticatorType: "client-secret",
      standardFlowEnabled: false, directAccessGrantsEnabled: false, serviceAccountsEnabled: true,
      protocol: "openid-connect", fullScopeAllowed: false, defaultClientScopes: ["claim:read"],
      optionalClientScopes: [],
      protocolMappers: [claim("principalType", "service")],
      attributes: { "client_credentials.use_refresh_token": "true", "access.token.header.type.rfc9068": "true" },
    })), ...Object.entries(browser.clients).map(([name, client]) => ({
      ...client, enabled: true, publicClient: false, clientAuthenticatorType: "client-secret",
      standardFlowEnabled: true, directAccessGrantsEnabled: false, serviceAccountsEnabled: false,
      protocol: "openid-connect", fullScopeAllowed: false, defaultClientScopes: ["claim:read"],
      optionalClientScopes: [], redirectUris: [browser.callback],
      attributes: { "pkce.code.challenge.method": "S256", "access.token.header.type.rfc9068": "true" },
      protocolMappers: [
        claim("principalType", "human"),
        // The authentication method comes from the OTP execution. There
        // is deliberately no hardcoded MFA assertion on any client.
        { name: "factors", protocol: "openid-connect", protocolMapper: "oidc-amr-mapper",
          config: { "access.token.claim": "true", "id.token.claim": "true" } },
        ...(name === "stock" ? [] : [
          { name: "current methods", protocol: "openid-connect", protocolMapper: "kimepop-live-amr",
            config: { "introspection.token.claim": "true" } },
        ]),
      ],
    }))],
    users: [...clients.map(({ clientId, id }) => ({
      id, enabled: true, username: "service-account-" + clientId, serviceAccountClientId: clientId,
    })), {
      username: browser.user.username, enabled: true, firstName: "Synthetic", lastName: "Reviewer",
      email: "fixture@invalid.example", emailVerified: true, requiredActions: ["CONFIGURE_TOTP"],
      credentials: [{ type: "password", temporary: false, value: browser.user.password }],
    }],
  };
}

function exchange(url, ca, client, form) {
  return new Promise((resolve, reject) => {
    const body = form && new URLSearchParams(form).toString();
    const fail = () => reject(Error("The private provider exchange failed."));
    const request = https.request(url, {
      method: body ? "POST" : "GET",
      rejectUnauthorized: true, ca, timeout: 4500,
      ...(client && { auth: client.clientId + ":" + client.secret }),
      headers: { accept: "application/json", ...(body && { "content-type": "application/x-www-form-urlencoded" }) },
    }, response => {
      let raw = "";
      response.setEncoding("utf8").on("error", fail).on("data", chunk => {
        raw += chunk;
        if (raw.length > 256 * 1024) response.destroy();
      }).on("end", () => {
        if (response.statusCode !== 200) return reject(Error("The private provider returned HTTP " + response.statusCode));
        try { resolve(raw ? JSON.parse(raw) : {}); } catch { fail(); }
      });
    });
    request.on("timeout", () => request.destroy()).on("error", fail).end(body);
  });
}

module.exports = async (t, home, material, authorityFile, provider) => {
  const ca = fs.readFileSync(authorityFile);
  const name = "kp-keycloak-" + randomBytes(12).toString("hex");
  const docker = localDocker();
  const run = (...args) => {
    try {
      return docker(args, { stdio: "pipe", encoding: "utf8", timeout: 40000 }).trim();
    } catch {
      throw Error("The private Keycloak Docker " + args[0] + " step failed.");
    }
  };
  const version = run("image", "inspect", "--format", '{{index .Config.Labels "version"}}', image);
  assert.equal(version, "26.4.7");
  const clients = ["reader", "unassigned"].map(clientId => ({ clientId, id: randomUUID(), secret: fresh() }));
  const [client] = clients;
  // Verifiers can introspect the test realm but have no operation scopes,
  // service account, direct password grant or interactive login of their own.
  const verifiers = ["go-verifier", "node-verifier"].map(clientId => ({ clientId, secret: fresh() }));
  const browser = await require("./keycloak-browser.cjs")(t, material);
  browser.user = { username: "temporary-reviewer", password: fresh() };
  browser.clients = Object.fromEntries(["stock", "node", "go"].map(name =>
    [name, { clientId: name + "-console", secret: fresh() }]));
  // No host directory is mounted. The enterprise client certificate and
  // private CA keys stay local.
  const stage = fs.mkdtempSync(path.join(home, "provision-"));
  for (const folder of ["tls", "import"]) {
    fs.mkdirSync(path.join(stage, folder));
    fs.chmodSync(path.join(stage, folder), 0o755);
  }
  function stageFile(file, contents) {
    const target = path.join(stage, file);
    fs.writeFileSync(target, contents);
    fs.chmodSync(target, 0o444);
  }
  stageFile("tls/server.pem", material.cert);
  stageFile("tls/server.key", material.key);
  stageFile("kimepop-live-amr.jar", provider);
  stageFile("import/local-realm.json", JSON.stringify(createRealm(clients, browser, verifiers)));
  // Docker Desktop does not publish even loopback ports on an internal
  // network. Keep this bridge private with no outbound NAT or DNS server.
  run("network", "create", "--opt", "com.docker.network.bridge.enable_ip_masquerade=false", name);
  let created = false;
  t.after(() => {
    try {
      if (created) run("rm", "-f", name);
    } finally {
      run("network", "rm", name);
    }
  });
  run("create", "--pull=never", "--network", name, "--dns", "127.0.0.1", "--publish", "127.0.0.1::8443",
    "--name", name, "--memory", "960m", "--cpus", "1.5", "--pids-limit", "256",
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--env", "JAVA_OPTS_KC_HEAP=-Xms64m -Xmx448m", image,
    "start-dev", "--import-realm", "--http-enabled=false", "--https-port=8443",
    "--https-certificate-file=/tmp/kptest/server.pem", "--https-certificate-key-file=/tmp/kptest/server.key");
  created = true;
  run("cp", path.join(stage, "tls"), name + ":/tmp/kptest");
  run("cp", path.join(stage, "import"), name + ":/opt/keycloak/data/import");
  run("cp", path.join(stage, "kimepop-live-amr.jar"), name + ":/opt/keycloak/providers/kimepop-live-amr.jar");
  fs.rmSync(stage, { recursive: true, force: true });
  run("start", name);
  const binding = run("port", name, "8443");
  if (!/^127\.0\.0\.1:\d+$/.test(binding)) throw Error("Expected private loopback HTTPS.");
  const issuer = "https://" + binding + "/realms/local";
  const oidc = issuer + "/protocol/openid-connect/";
  let ready;
  const limit = Date.now() + 115000;
  do {
    try { ready = await exchange(issuer + "/.well-known/openid-configuration", ca); }
    catch {
      if (run("inspect", "--format", "{{.State.Status}}", name) !== "running") {
        const text = run("logs", name);
        const phase = /import.*fail/i.test(text) ? "import" : /permission denied/i.test(text) ? "file permissions" : "startup";
        throw Error("The private realm stopped during " + phase + ".");
      }
      await pause(850);
    }
  } while (!ready && Date.now() < limit);
  assert.ok(ready && ready.issuer === issuer, "The local discovery document must identify this realm.");
  t.diagnostic("Private Keycloak " + version + " realm over HTTPS, ephemeral loopback port.");
  const env = verifier => ({
      AUTH_MODE: "jwt", OIDC_DISCOVERY: "true", JWT_ISSUER: issuer, JWT_AUDIENCE: audience,
      TENANT_ID: "east", SERVICE_PURPOSE: "claims", SERVICE_SUBJECTS: client.id,
      KIMEPOP_OIDC_CLIENT_ID: verifier.clientId, KIMEPOP_OIDC_CLIENT_SECRET: verifier.secret,
      KIMEPOP_OIDC_PERMISSIONS: "claim:read",
  });
  return {
    family: "keycloak", env: env(verifiers[0]), nodeEnv: env(verifiers[1]),
    signIn: (root, name) => browser.signIn(root, authorityFile, {
      ...env(browser.clients[name]), KIMEPOP_OIDC_REDIRECT_URI: browser.callback,
    }, browser.user, name),
    signOut: (token, name) => exchange(oidc + "revoke", ca, browser.clients[name],
      { token, token_type_hint: "access_token" }),
    issue: (peer = false) => exchange(oidc + "token", ca, clients[peer ? 1 : 0],
      { grant_type: "client_credentials", scope: "claim:read" }),
    status: token => exchange(oidc + "token/introspect", ca, verifiers[0],
      { token, token_type_hint: "access_token" }),
    revoke: token => exchange(oidc + "revoke", ca, client,
      { token, token_type_hint: "access_token" }),
  };
};
