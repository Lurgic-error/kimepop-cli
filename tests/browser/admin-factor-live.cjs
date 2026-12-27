const test = require("node:test");
const assert = require("node:assert/strict");
const fixture = require("./fixture-account.cjs");
const path = require("node:path");

function gate() {
  let resolve;
  const promise = new Promise((resume) => {
    resolve = resume;
  });
  return { promise, resolve };
}

// Every response comes from a real generated service. Hold a rejected setup
// reply in transit so reloading exercises the console's real pending receipt.
async function interruptedSetup(page, host, click, fill, post) {
  const http = require("node:http");
  const send = http.request;
  const release = gate();
  const received = gate();
  const timeout = (p) => {
    let timer;
    return Promise.race([
      p,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("Missing account response")), 15000);
      }),
    ]).finally(() => clearTimeout(timer));
  };
  let id;
  try {
    http.request = function (url, options, callback) {
      if (url?.origin !== host || options.path !== "/api/v1/auth/totp-start")
        return send.apply(this, arguments);
      id = options.headers["x-correlation-id"];
      return send.call(this, url, options, (response) => {
        received.resolve(response.statusCode);
        release.promise.then(() => callback(response));
      });
    };
    await click("My account");
    await click("Set up authenticator");
    await fill("Current password", "intentionally incorrect fixture password");
    await click("Get setup key");
    assert.equal(await timeout(received.promise), 401);
    page.once("dialog", (dialog) => dialog.accept());
    await page.reload();
    const button = page.getByRole("button", { name: "Check status", exact: true });
    await button.press("Enter");
    await page.getByText("Operation still running.", { exact: true }).waitFor();
    assert.ok(await button.evaluate((el) => document.activeElement === el));
    assert.equal((await post("admin", "status", { id })).state, "pending");
    assert.equal((await post("admin", "totp-start")).error, 409);
  } finally {
    http.request = send;
    release.resolve();
  }
  const button = page.getByRole("button", { name: "Check status", exact: true });
  const checking = gate();
  const resume = gate();
  const delayLookup = async (route) => {
    const data = route.request().postDataJSON();
    if (data.action !== "status" || data.id !== id) return route.continue();
    const result = await route.fetch();
    checking.resolve((await result.json()).state);
    await resume.promise;
    // A reload can cancel the intercepted browser request itself.
    await route.abort("failed").catch((e) => {
      if (!/Route is already handled/.test(e.message)) throw e;
    });
  };
  await page.route("**/admin", delayLookup);
  try {
    await button.press("Enter");
    assert.equal(await timeout(checking.promise), "rejected");
    await page.reload();
  } finally {
    resume.resolve();
    await page.unroute("**/admin", delayLookup);
  }
  await button.press("Enter");
  await button.waitFor({ state: "detached" });
  const alert = page.locator(".adm-notice [role=alert]");
  await alert.waitFor();
  assert.match(await alert.innerText(), /Setup rejected. Check your current password/);
  assert.ok(await alert.evaluate((el) => document.activeElement === el));
  await page.reload();
  assert.equal(await button.count(), 0);
  const events = (await post("admin", "activity")).events.filter((event) => event.id === id);
  assert.deepEqual(events.map((e) => e.state).sort(), ["pending", "rejected"]);
}

test(
  "live Go and Node factor contracts and lost credential response recovery",
  { timeout: 440000 },
  async (t) => {
    process.env.KP_ACCOUNT_SQL = "sqlite";
    let reference;
    const profiles = ["node", "go", ...(process.env.KP_GO_BEFORE_FACTOR ? ["upgrade"] : [])];
    for (const profile of profiles)
      await t.test(profile, async (ctx) => {
        const results = await fixture(
          ctx,
          profile === "node",
          async ({
            config,
            password,
            mfaKey,
            email,
            page,
            post,
            login,
            oneTimeCode,
            fill,
            click,
            errors,
          }) => {
            const transcript = [];
            const endpoint = async (action, body, token) => {
              const response = await fetch(config.host + "/api/v1/auth/" + action, {
                method: body ? "POST" : "GET",
                headers: {
                  "content-type": "application/json",
                  ...(token ? { authorization: "Bearer " + token } : {}),
                },
                body: body ? JSON.stringify(body) : undefined,
              });
              transcript.push([action, response.status]);
              return { status: response.status, body: await response.json().catch(() => ({})) };
            };
            assert.equal((await endpoint("security")).status, 401);
            const other = (await endpoint("login", { email, password })).body.data.accessToken;
            const flags = (await endpoint("security", null, other)).body.data;
            assert.deepEqual(Object.keys(flags).sort(), [
              "authenticatorEnabled",
              "codesRemaining",
              "minLength",
              "registeredKey",
            ]);
            assert.equal(flags.authenticatorEnabled, false);
            assert.equal((await endpoint("totp-replace", { password, code: "invalid" }, other)).status, 403);
            await interruptedSetup(page, config.host, click, fill, post);
            let lost;
            const ids = [],
              writes = [];
            let failLookup = true;
            await page.route("**/admin", async (route) => {
              const { action, id } = route.request().postDataJSON();
              if (["totp-start", "totp-replace", "totp-confirm", "logout-all"].includes(action))
                writes.push(action);
              if (action === "status" && failLookup) {
                failLookup = false;
                return route.abort("failed");
              }
              if (lost && action === lost) {
                lost = null;
                ids.push(id);
                const result = await route.fetch();
                assert.equal(result.status(), 200);
                return route.abort("failed");
              }
              await route.continue();
            });
            const btn = (name) => page.getByRole("button", { name, exact: true }).last();
            const recover = async (message) => {
              await btn("Check status").waitFor();
              await page.reload();
              const button = btn("Check status");
              await button.focus();
              await page.keyboard.press("Enter");
              if (ids.length === 1) {
                await page.getByText("Status unavailable. Check the service.", { exact: true }).waitFor();
                await page.reload();
                await button.focus();
                await page.keyboard.press("Enter");
              }
              await page.getByText(message).first().waitFor();
              assert.equal(
                await btn("Refresh results").evaluate((node) => node === document.activeElement),
                true,
              );
              assert.equal(await page.locator(".adm-notice section header h2").count(), 1);
              if (ids.length === 3 && process.env.KP_EVIDENCE) {
                const notice = page.locator(".adm-notice").first();
                for (const width of [1440, 768, 320]) {
                  await page.setViewportSize({ width, height: 920 });
                  await page.emulateMedia({
                    colorScheme: width === 1440 ? "light" : "dark",
                    reducedMotion: "reduce",
                  });
                  await page.evaluate(
                    (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""),
                    width,
                  );
                  assert.ok(await notice.evaluate((n) => n.scrollWidth <= n.clientWidth));
                  await notice.screenshot({
                    path: path.join(process.env.KP_EVIDENCE, profile + "-recovery-" + width + ".png"),
                  });
                }
                await page.setViewportSize({ width: 1440, height: 920 });
                await page.evaluate(() => (document.documentElement.style.fontSize = ""));
              }
              const receipt = await post("admin", "status", { id: ids.at(-1) });
              assert.equal(receipt.state, "complete");
              assert.ok(!receipt.oneTime);
              assert.equal(
                (await post("admin", "activity")).events.filter(
                  (e) => e.id === ids.at(-1) && e.state === "complete",
                ).length,
                1,
              );
              await click("Refresh results");
            };
            const start = async (factor) => {
              await click("My account");
              await click(factor ? "Replace authenticator" : "Set up authenticator");
              await fill("Current password", password);
              if (factor) await fill("Authenticator or recovery code", factor);
              await click("Get setup key");
            };
            const setupKey = async () => {
              const value = await page.getByLabel("Authenticator key", { exact: true }).innerText();
              assert.ok(/^[A-Z2-7]{32}$/.test(value));
              return value;
            };
            const confirm = async (key, replacing = false) => {
              const code = oneTimeCode(key);
              await fill("Six-digit code", code);
              await click(replacing ? "Review replacement" : "Review enrollment");
              await click(replacing ? "Replace authenticator" : "Enable authenticator");
              return code;
            };
            lost = "totp-start";
            await start();
            await recover(/setup key cannot be retrieved/i);
            await start();
            const original = await setupKey();
            assert.equal(
              (await endpoint("totp-confirm", { code: oneTimeCode(original) }, other)).status,
              401,
            );
            const first = await confirm(original);
            const codes = page.getByRole("list", { name: "Recovery codes" });
            await codes.waitFor();
            const values = await codes.locator("li").allTextContents();
            assert.equal(values.length, 10);
            await page.getByLabel("I saved the recovery codes").check({ force: true });
            await click("Finish");
            assert.equal((await endpoint("security", null, other)).status, 401);
            await login(values[0]);
            lost = "totp-replace";
            await start(values[1]);
            await recover(/previous authenticator remains active/i);
            await start(values[2]);
            const replacement = await setupKey();
            assert.ok(replacement !== original);
            lost = "totp-confirm";
            const spent = await confirm(replacement, true);
            await recover(/recovery codes cannot be retrieved/i);
            assert.equal((await endpoint("login", { email, password, code: values[3] })).status, 401);
            assert.equal((await endpoint("login", { email, password, code: spent })).status, 401);
            while (oneTimeCode(replacement) === spent) await page.waitForTimeout(500);
            const renewed = oneTimeCode(replacement);
            await login(renewed);
            await click("My account");
            await page.getByText("10 recovery codes left", { exact: true }).waitFor();
            await click("Done");
            // A user whose recovery sheet was lost can prove possession of the
            // new authenticator and replace it. No route recovers old codes.
            while (oneTimeCode(replacement) === renewed) await page.waitForTimeout(500);
            await start(oneTimeCode(replacement));
            const finalKey = await setupKey();
            await confirm(finalKey, true);
            await codes.waitFor();
            const reissued = await codes.locator("li").allTextContents();
            assert.equal(reissued.length, 10);
            await page.getByLabel("I saved the recovery codes").check({ force: true });
            await click("Finish");
            await login(reissued[0]);
            await click("My account");
            await page.getByText("9 recovery codes left", { exact: true }).waitFor();
            await click("Manage sessions");
            await click("Sign out everywhere");
            lost = "logout-all";
            await click("End all sessions");
            await recover(/all reviewed sessions ended/i);
            await btn("Sign in").waitFor();
            assert.equal((await post("admin", "describe")).authenticated, false);
            assert.equal(ids.length, 4);
            assert.deepEqual(writes, [
              "totp-start",
              "totp-start",
              "totp-confirm",
              "totp-replace",
              "totp-replace",
              "totp-confirm",
              "totp-replace",
              "totp-confirm",
              "logout-all",
            ]);
            const journal = JSON.stringify(await post("admin", "activity"));
            const browser = await page.evaluate(() =>
              JSON.stringify([localStorage, sessionStorage, history.state, document.body.textContent]),
            );
            for (const secret of [
              password,
              mfaKey,
              original,
              replacement,
              finalKey,
              other,
              ...values,
              ...reissued,
            ])
              assert.ok(!journal.includes(secret) && !browser.includes(secret));
            assert.equal(first.length, 6);
            assert.deepEqual(errors, []);
            return transcript;
          },
          profile === "upgrade" ? process.env.KP_GO_BEFORE_FACTOR : undefined,
        );
        if (reference) assert.deepEqual(results, reference);
        else reference = results;
      });
  },
);
