const assert = require("node:assert/strict");
const test = require("node:test");
const fixture = require("./fixture-account.cjs");

// Exercise the generated client API only against the managed fixture. The
// console can list or retire registered devices, but cannot see their tokens.
async function registerTwo({ host }, email, password) {
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+$/.test(host), "local fixture required");
  const submit = async (action, body, auth) => {
    const r = await fetch(host + "/api/v1/auth/" + action, {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/json", ...(auth && { authorization: "Bearer " + auth }) },
      body: JSON.stringify(body),
    });
    assert.ok(r.ok, action + " returned " + r.status);
    return (await r.json()).data;
  };
  const { accessToken } = await submit("login", { email, password });
  assert.ok(accessToken);
  const ids = new Set();
  for (let n = 0; n < 2; n++) {
    const { deviceId, deviceToken } = await submit(
      "register-device",
      { currentPassword: password },
      accessToken,
    );
    assert.ok(deviceId && deviceToken);
    ids.add(deviceId);
  }
  assert.equal(ids.size, 2);
  return [...ids];
}

for (const runtime of ["go", "node"]) {
  test(
    runtime + " forgets one selected device without ending a live account session",
    { timeout: 120000 },
    async (t) => {
      if (process.env.KP_TEST_GO_MFA_DRIVER) throw Error("Use only isolated SQLite fixtures.");
      const original = process.env.KP_ACCOUNT_SQL;
      process.env.KP_ACCOUNT_SQL = "sqlite";
      t.after(() => {
        if (original === undefined) delete process.env.KP_ACCOUNT_SQL;
        else process.env.KP_ACCOUNT_SQL = original;
      });
      await fixture(t, runtime === "node", async ({ config, page, email, password, post, errors, click }) => {
        const [keep, remove] = await registerTwo(config, email, password);
        const account = async () => {
          await click("My account");
          await click("Manage sessions");
        };
        const drawer = page.getByRole("dialog", { name: "Manage sessions", exact: true });
        const preview = page.getByRole("dialog", { name: "Forget one device", exact: true });
        const row = (id) => drawer.getByRole("row").filter({ has: page.getByText(id, { exact: true }) });
        const forget = row(remove).getByRole("button", { name: "Forget device" });
        const writes = [];
        page.on("request", (request) => {
          if (!request.url().endsWith("/admin")) return;
          const d = request.postDataJSON();
          if (d?.action === "forget-device") writes.push(d.deviceId === remove);
        });
        await account();
        await row(keep).waitFor();
        await forget.press("Enter");
        await preview.getByText(remove, { exact: true }).waitFor();
        assert.equal(await preview.getByText(keep, { exact: true }).count(), 0);
        await page.keyboard.press("Escape");
        await preview.waitFor({ state: "hidden" });
        assert.ok(
          await forget.evaluate((el) => document.activeElement === el),
          "Cancel returns to the selected device",
        );
        assert.equal(writes.length, 0);
        const read = async (action) => {
          const response = await post("admin", action, { account: config.account.ref });
          assert.equal(response.status, 200);
          return response.body.data;
        };
        const sessions = async () => (await read("sessions")).sessions.length;
        const before = await sessions();
        assert.ok(before >= 2);
        await forget.click();
        await preview.getByRole("button", { name: "Forget this device" }).click();
        await drawer.waitFor({ state: "hidden" });
        assert.deepEqual(writes, [true]);
        // Wait for the post-write directory refresh. The host deliberately
        // refuses overlapping requests from a competing project consumer.
        await page.locator(".adm-main table").filter({ hasText: email }).waitFor();
        await page.reload();
        await account();
        await row(keep).waitFor();
        assert.equal(await row(remove).count(), 0);
        assert.equal(await sessions(), before);
        const result = await read("devices");
        assert.ok(result.devices?.length === 1 && result.devices[0].deviceId === keep);
        assert.doesNotMatch(JSON.stringify(result), /deviceToken|digest|accessToken|refreshToken/i);
        assert.equal((await post("admin", "describe")).authenticated, true);
        assert.deepEqual(errors, []);
      });
    },
  );
}
