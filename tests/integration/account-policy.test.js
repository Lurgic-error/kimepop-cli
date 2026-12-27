const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fixture = require("./account-fixture.cjs");
const request = require("supertest");

const ready = ["helmet", "swagger-jsdoc", "@simplewebauthn/server", "otpauth"].every((name) => {
  try {
    require.resolve(name);
    return true;
  } catch {
    return false;
  }
});
test(
  "generated Node IAM binds access, MFA, rotation and session ownership to live " +
    (process.env.KP_ACCOUNT_SQL || "MongoDB") +
    " state",
  {
    timeout: 180000,
    skip: !ready && "Set NODE_PATH to a generated Node IAM installation's node_modules",
  },
  async (t) => {
    let storage;
    t.after(() => storage?.disconnectDatabase());
    const { root, local, db, seed, email, password, mfaKey } = await fixture(t);
    await seed();
    if (!db) await assert.rejects(seed());
    storage = local("./src/db");
    await storage.connectDatabase();
    const server = request(local("./src/app").createApp());
    const send = (method, route, auth, body) => {
      const req = server[method]("/api/v1/" + route);
      if (auth) req.set("Authorization", "Bearer " + auth.accessToken);
      return body ? req.send(body) : req;
    };
    const post = (route, auth, body) => send("post", "auth/" + route, auth, body);
    const get = (route, auth) => send("get", "auth/" + route, auth);
    const data = async (req, status = 200) => {
      const result = await req;
      assert.equal(result.status, status, req.url.split("/").pop() + " status " + result.status);
      return result.body.data;
    };
    const login = (code, pass = password) => post("login", null, { email, password: pass, code });
    const initial = await data(login());
    const rows = async (auth) => (await data(get("sessions", auth))).sessions;
    const [first] = await rows(initial);
    assert.ok(first.sessionId && first.lastActiveAt && first.expiresAt);
    assert.ok(!JSON.stringify(first).includes("refreshToken"));
    assert.equal((await send("get", "tickets", initial)).status, 200);
    const legacy = local("./src/core/iam").signAccessToken(
      { userId: initial.user.userId, permissions: ["*"] },
      {
        secret: process.env.JWT_SECRET,
        issuer: process.env.JWT_ISSUER,
        audience: process.env.JWT_AUDIENCE,
      },
    );
    assert.equal((await send("get", "tickets", { accessToken: legacy })).status, 401);
    for (const scope of [{ kpTenant: "foreign" }, { kpPurpose: "unrelated" }]) {
      const wrong = local("./src/core/iam").signAccessToken(
        {
          userId: initial.user.userId,
          sid: first.sessionId,
          kpSession: true,
          kpTenant: process.env.TENANT_ID || "",
          kpPurpose: process.env.SERVICE_PURPOSE || "",
          permissions: ["*"],
          ...scope,
        },
        {
          secret: process.env.JWT_SECRET,
          issuer: process.env.JWT_ISSUER,
          audience: process.env.JWT_AUDIENCE,
        },
      );
      assert.equal((await send("get", "tickets", { accessToken: wrong })).status, 401);
    }
    const status = await data(get("security", initial));
    assert.equal(status.minLength, 18);
    assert.equal(status.authenticatorEnabled, false);
    assert.equal(status.registeredKey, false);
    await data(post("totp-replace", initial, { password }), 403);
    const second = await data(login());
    await data(post("logout-all", initial, { expectedSessions: [first.sessionId] }), 409);
    assert.equal((await rows(second)).length, 2);
    const third = await data(login());
    assert.equal((await rows(third)).length, 2);
    await data(get("me", initial), 401);
    await data(post("refresh", null, { refreshToken: initial.refreshToken }), 401);
    await data(post("end-session", third, { sessionId: crypto.randomUUID() }), 403);
    const next = await data(post("refresh", null, { refreshToken: second.refreshToken }));
    await data(get("me", second), 401);
    await data(get("me", next));
    await data(post("refresh", null, { refreshToken: second.refreshToken }), 401);
    await data(get("me", next), 401);
    await data(
      post("change-password", third, { currentPassword: password, newPassword: "too-short-123" }),
      400,
    );
    const changed = crypto.randomBytes(24).toString("hex");
    await data(post("change-password", third, { currentPassword: password, newPassword: changed }));
    await data(get("me", third), 401);
    const actor = await data(login(null, changed));
    await data(post("change-password", actor, { currentPassword: changed, newPassword: password }), 400);
    await data(post("totp-start", actor, { password }), 401);
    const { secret } = await data(post("totp-start", actor, { password: changed }));
    const code = new (local("otpauth").TOTP)({ secret }).generate();
    const { recoveryCodes } = await data(post("totp-confirm", actor, { code }));
    assert.equal(new Set(recoveryCodes).size, 10);
    await data(get("me", actor), 401);
    await data(login(code, changed), 401);
    await data(login(null, changed), 401);
    const attempts = await Promise.all([login(recoveryCodes[0], changed), login(recoveryCodes[0], changed)]);
    assert.deepEqual(attempts.map((r) => r.status).sort(), [200, 401]);
    const signed = attempts.find((r) => r.status === 200).body.data;
    await data(post("totp-start", signed, { password: changed }), 403);
    const events = (await data(get("login-history", signed))).history;
    assert.ok(events.some((row) => row.event.endsWith("LOGIN_SUCCEEDED")));
    const id = (await rows(signed))[0].sessionId;
    await data(post("end-session", signed, { sessionId: id }));
    await data(get("me", signed), 401);
    const another = await data(login(recoveryCodes[1], changed));
    await data(post("logout-all", another, {}));
    await data(get("me", another), 401);
    const replacement = await data(login(recoveryCodes[2], changed));
    assert.equal((await data(get("security", replacement))).codesRemaining, 7);
    await data(
      post("change-password", replacement, {
        currentPassword: changed,
        newPassword: crypto.randomBytes(24).toString("hex"),
      }),
      401,
    );
    await data(post("totp-replace", replacement, { password: changed, code: recoveryCodes[2] }), 401);
    const fresh = await data(
      post("totp-replace", replacement, { password: changed, code: recoveryCodes[3] }),
    );
    assert.ok(fresh.secret && fresh.secret !== secret);
    const nextCode = new (local("otpauth").TOTP)({ secret: fresh.secret }).generate();
    await data(post("totp-confirm", replacement, { code: nextCode, expectedCodes: 7 }), 409);
    const switched = await data(post("totp-confirm", replacement, { code: nextCode, expectedCodes: 6 }));
    assert.equal(switched.recoveryCodes.length, 10);
    await data(get("me", replacement), 401);
    await data(login(recoveryCodes[4], changed), 401);
    const back = await data(login(switched.recoveryCodes[0], changed));
    assert.equal((await data(get("security", back))).codesRemaining, 9);
    await data(post("logout", back, { refreshToken: signed.refreshToken }), 401);
    await data(post("logout", back, { refreshToken: back.refreshToken }));
    await data(get("me", back), 401);
    let dump;
    if (db) {
      const principals = await db.db.collection("users").find({}).toArray();
      assert.equal(principals.length, 1);
      dump = JSON.stringify(
        await Promise.all(
          (await db.db.listCollections().toArray()).map((c) => db.db.collection(c.name).find({}).toArray()),
        ),
      );
    } else {
      const sql = local("./src/core/db/sql");
      const list = async () =>
        sql.transaction((tx) => tx("kp_documents").select("*").orderBy(["collection", "record"]));
      const before = await list();
      assert.equal(before.filter((r) => r.collection === "user").length, 1);
      await assert.rejects(
        sql.transaction(async (tx) => {
          await local("./src/modules/auth/account-policy/store").audit(tx, initial.user.userId, "ROLLBACK");
          await tx("kp_documents").where("collection", "user").del();
          throw Error("induced rollback");
        }),
        /induced rollback/,
      );
      assert.ok(
        JSON.stringify(before) === JSON.stringify(await list()),
        "identity or audit escaped rollback",
      );
      dump = JSON.stringify(before);
      // Exercise real startup. A missing policy, removed authenticator support,
      // or a different encryption key must not turn a verified account into
      // a password-only account after a restart.
      const policy = JSON.parse(process.env.KIMEPOP_ACCOUNT_POLICY);
      for (const next of [
        null,
        {},
        { ...policy, mfaKey: crypto.randomBytes(32).toString("base64") },
        { ...policy, passkeyOrigin: undefined },
      ]) {
        const env = { ...process.env };
        if (next) env.KIMEPOP_ACCOUNT_POLICY = JSON.stringify(next);
        else delete env.KIMEPOP_ACCOUNT_POLICY;
        const result = require("node:child_process").spawnSync(
          process.execPath,
          [
            "-e",
            'const db=require("./src/db");db.connectDatabase().then(()=>db.disconnectDatabase(),e=>{process.exitCode=/SQL IAM requires|Restore the original account policy/.test(e.message)?42:1;});',
          ],
          { cwd: root, env, stdio: "ignore", timeout: 15000 },
        );
        assert.equal(result.status, 42, "Service should refuse an account-policy downgrade.");
      }
    }
    for (const sensitive of [
      password,
      changed,
      mfaKey,
      secret,
      ...recoveryCodes,
      ...switched.recoveryCodes,
      fresh.secret,
      signed.refreshToken,
      signed.accessToken,
    ]) {
      assert.ok(!dump.includes(sensitive), "plaintext credential storage");
    }
  },
);
