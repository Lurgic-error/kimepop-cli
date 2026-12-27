// A one-use callback host for an isolated synthetic user's real authorization
// code flow. Only a short-lived subprocess needs the realm's private test CA.
const { createHash, randomBytes, X509Certificate } = require("node:crypto");
const { execFileSync, fork, spawn } = require("node:child_process");
const { once } = require("node:events");
const { setTimeout: delay } = require("node:timers/promises");
const { createServer } = require("node:https");
const { createInterface } = require("node:readline");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

// Independent control for stock Keycloak. Verify that the signed token
// genuinely attests to both methods before testing missing live evidence.
async function stockLogin(env) {
  const client = require("openid-client"), jose = require("jose");
  const issuer = new URL(env.JWT_ISSUER);
  const config = await client.discovery(
    issuer, env.KIMEPOP_OIDC_CLIENT_ID,
    { id_token_signed_response_alg: "RS256", [client.clockTolerance]: 0 },
    client.ClientSecretBasic(env.KIMEPOP_OIDC_CLIENT_SECRET),
    { timeout: 5, execute: [client.enableNonRepudiationChecks] },
  );
  const meta = config.serverMetadata();
  assert.equal(meta.issuer, env.JWT_ISSUER);
  for (const key of ["authorization_endpoint", "token_endpoint", "jwks_uri"]) {
    assert.equal(new URL(meta[key]).origin, issuer.origin);
  }
  const expectedState = client.randomState(), expectedNonce = client.randomNonce();
  const pkceCodeVerifier = client.randomPKCECodeVerifier();
  const url = client.buildAuthorizationUrl(config, {
    response_type: "code", redirect_uri: env.KIMEPOP_OIDC_REDIRECT_URI,
    scope: "openid claim:read", state: expectedState, nonce: expectedNonce,
    code_challenge_method: "S256", code_challenge: await client.calculatePKCECodeChallenge(pkceCodeVerifier),
  });
  return { url: url.href, async complete(callback) {
    const result = await client.authorizationCodeGrant(config, new URL(callback), {
      pkceCodeVerifier, expectedState, expectedNonce, idTokenExpected: true,
    });
    const keys = jose.createRemoteJWKSet(new URL(meta.jwks_uri));
    const { payload } = await jose.jwtVerify(result.access_token, keys, {
      algorithms: ["RS256"], typ: "at+jwt", issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE,
      requiredClaims: ["exp", "iat", "sub", "sid", "jti"],
    });
    assert.ok(Array.isArray(payload.amr) && payload.amr.includes("mfa") && payload.amr.includes("pwd"));
    assert.ok(payload.principalType === "human" && payload.sub === result.claims().sub &&
      payload.sid === result.claims().sid && payload.azp === env.KIMEPOP_OIDC_CLIENT_ID);
    return result.access_token;
  }};
}

if (require.main === module && process.send) {
  let complete;
  // Use the adapter in the generated project. Keep callbacks, tokens and
  // credentials on local IPC, never in a command argument or a log.
  process.on("message", async ({ env, callback, stock }) => {
    try {
      if (env && stock) {
        const login = await stockLogin(env);
        complete = login.complete;
        process.send({ url: login.url });
      } else if (env) {
        const binding = randomBytes(32).toString("hex");
        const guard = require(path.resolve("src/core/iam/oidc.js")).createProvider(env);
        const login = await guard.beginSignIn(binding);
        complete = async uri => {
          const session = await login.complete(binding, uri);
          await assert.rejects(login.complete(binding, uri));
          return session.authorization().slice(7);
        };
        process.send({ url: login.url });
      } else {
        process.send({ access: await complete(callback) });
      }
    } catch {
      process.send({ failed: true });
    }
  });
}

function nodeHost(root, trust, stock) {
  const host = fork(__filename, [], { cwd: root, execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: { PATH: process.env.PATH, NODE_PATH: process.env.NODE_PATH, NODE_EXTRA_CA_CERTS: trust } });
  return { host, async send(payload) {
    const reply = once(host, "message", { signal: AbortSignal.timeout(15000) });
    host.send({ ...payload, stock });
    const [message] = await reply;
    if (message.failed) throw Error("The sign-in adapter rejected this response.");
    return message;
  }};
}

function goHost(root, trust, env) {
  const module = fs.readFileSync(path.join(root, "go.mod"), "utf8").match(/^module\s+([-a-zA-Z0-9_./]+)\s*$/m);
  assert.ok(module);
  const dir = path.join(root, "cmd", "kp-login-check"), binary = path.join(path.dirname(root), "sign-in");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const source = fs.readFileSync(path.join(__dirname, "keycloak-signin.go.tmpl"), "utf8");
  fs.writeFileSync(path.join(dir, "main.go"), source.replace("PROJECT_MODULE", module[1]));
  execFileSync("go", ["build", "-p=1", "-ldflags=-s -w", "-o", binary, "./cmd/kp-login-check"], {
    cwd: root, env: { ...process.env, GOWORK: "off", GOPROXY: "off", GOMAXPROCS: "2" },
    timeout: 90000, stdio: "pipe",
  });
  const host = spawn(binary, [], { cwd: root, env: { ...env, KIMEPOP_OIDC_CA_FILE: trust },
    stdio: ["ignore", "ignore", "ignore", "pipe"] });
  const control = host.stdio[3];
  const replies = createInterface({ input: control })[Symbol.asyncIterator]();
  return { host, async send({ callback }) {
    if (callback) control.write(JSON.stringify({ callback }) + "\n");
    const line = await Promise.race([replies.next(), delay(15000, null, { ref: false })]);
    if (!line || line.done) throw Error("Missing sign-in result.");
    return JSON.parse(line.value);
  }};
}

module.exports = async function browserLogin(t, material) {
  const cert = new X509Certificate(material.cert);
  const spki = createHash("sha256").update(cert.publicKey.export({ type: "spki", format: "der" })).digest("base64");
  let received;
  const server = createServer({ key: material.key, cert: material.cert }, (req, res) => {
    const url = new URL(req.url, callback);
    if (req.method !== "GET" || url.origin + url.pathname !== callback || received) {
      res.writeHead(404).end();
      return;
    }
    received = url.href;
    res.writeHead(200, { "cache-control": "no-store", "referrer-policy": "no-referrer", "content-type": "text/plain" })
      .end("Local callback received.");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const callback = "https://127.0.0.1:" + server.address().port + "/finish";

  let totp, lastUse;
  return { callback, async signIn(root, trust, env, user, name) {
    const { host, send } = name === "go" ? goHost(root, trust, env) : nodeHost(root, trust, name === "stock");
    let browser, active, stage = "browser launch";
    try {
      const { TOTP } = require("otpauth");
      // Trust only the disposable fixture leaf in this isolated browser.
      browser = await require("playwright").chromium.launch({
        args: ["--ignore-certificate-errors-spki-list=" + spki],
      });
      for (const first of totp ? [false] : [true, false]) {
        received = undefined;
        stage = "authorization request";
        const { url } = await send({ env });
        assert.ok(url.startsWith(env.JWT_ISSUER + "/"));
        const context = await browser.newContext({ serviceWorkers: "block" });
        const allowed = [new URL(env.JWT_ISSUER).origin, new URL(callback).origin];
        await context.route("**/*", route => allowed.includes(new URL(route.request().url()).origin)
          ? route.continue() : route.abort());
        const page = active = await context.newPage();
        page.setDefaultTimeout(16000);
        stage = "realm login";
        await page.goto(url);
        await page.locator("#username").fill(user.username);
        await page.locator("#password").fill(user.password);
        await page.locator("#kc-login").click();
        if (first) {
          stage = "first-time OTP enrollment";
          await page.locator("#mode-manual").click();
          const seed = (await page.locator("#kc-totp-secret-key").textContent()).replace(/\s/g, "");
          totp = new TOTP({ secret: seed });
          await page.locator("#userLabel").fill("Disposable test authenticator");
          if (totp.remaining() < 3000) await delay(totp.remaining() + 100);
          lastUse = totp.counter();
          await page.locator("#totp").fill(totp.generate());
          await page.locator("#saveTOTPBtn").click();
        } else {
          stage = "independent OTP challenge";
          await page.locator("#otp").waitFor();
          assert.ok(!received);
          if (lastUse === totp.counter() || totp.remaining() < 3000) await delay(totp.remaining() + 100);
          lastUse = totp.counter();
          await page.locator("#otp").fill(totp.generate());
          await page.locator("#kc-login").click();
        }
        stage = first ? "enrollment confirmation" : "code callback";
        await page.waitForURL(uri => uri.origin + uri.pathname === callback);
        await context.close();
        assert.ok(received);
        // Enrollment is never evidence of a completed sign-in. Only the
        // second browser session, after its real challenge, is exchanged.
        if (!first) {
          stage = "single-use code exchange and verification";
          const { access } = await send({ callback: received });
          assert.ok(access);
          return access;
        }
      }
    } catch {
      const screen = active && !active.isClosed() && await active.evaluate(() => {
        if (document.querySelector("#totp")) return "enrollment";
        if (document.querySelector("#otp")) return "second factor";
        if (document.querySelector("#username")) return "username";
        if (document.querySelector("#kc-error-message")) return "provider error";
        return "unknown";
      }).catch(() => null);
      throw Error("Private " + name + " client did not complete " + stage + (screen ? " on " + screen : "") + ".");
    } finally {
      received = undefined;
      host.kill();
      await browser?.close();
    }
  }};
};
