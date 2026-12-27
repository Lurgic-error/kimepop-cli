const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const crypto = require("node:crypto");
const nodeIAM = process.env.KP_TEST_NODE_ACCOUNTS === "1";
const fixture = require("./fixture-account.cjs");

test(
  "managed " + (nodeIAM ? "Node" : "Go") + " IAM uses real TOTP, recovery and session revocation endpoints",
  { timeout: 210000 },
  async (t) => {
    return fixture(
      t,
      nodeIAM,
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
        enrollment,
        errors,
      }) => {
        assert.equal(config.account?.totp, true);
        assert.equal(config.passkeyReady, false);
        assert.equal(
          (
            await post("admin", "passkey-enroll", {
              account: config.account.ref,
              password,
              consoleOrigin: "https://login.example.test",
            })
          ).error,
          422,
        );
        assert.ok(!JSON.stringify(config).includes(mfaKey));
        assert.equal((await post("admin", "totp-remove")).error, 422);
        assert.equal(
          (await post("admin", "logout-all", { account: config.account.ref, sessions: [] })).error,
          422,
        );
        assert.equal(
          (
            await post("admin", "end-session", {
              account: config.account.ref,
              sessionId: crypto.randomUUID(),
            })
          ).error,
          422,
        );
        assert.equal((await post("admin", "sessions", { account: crypto.randomUUID() })).error, 422);
        assert.equal(
          (await post("admin", "totp-start", { account: config.account.ref, password: "incorrect-password" }))
            .status,
          401,
        );
        await click("My account");
        await click("Set up authenticator");
        await fill("Current password", password);
        await click("Get setup key");
        const encoded = await page.getByLabel("Authenticator key", { exact: true }).innerText();
        assert.ok(/^[A-Z2-7]{32}$/.test(encoded));
        const code = oneTimeCode(encoded);
        await fill("Six-digit code", code);
        await click("Review enrollment");
        await click("Enable authenticator");
        const list = page.getByRole("list", { name: "Recovery codes" });
        await list.waitFor();
        const recovery = await list.locator("li").allTextContents();
        assert.equal(recovery.length, 10);
        await page.getByLabel("I saved the recovery codes").check({ force: true });
        await click("Finish");
        await page.getByRole("button", { name: "Sign in" }).waitFor();
        assert.equal((await post("admin", "describe")).authenticated, false);
        assert.equal((await post("admin", "login", { email, password })).status, 401);
        assert.equal((await post("admin", "login", { email, password, code })).status, 401);
        await login(recovery[0]);
        await click("My account");
        await click("Manage sessions");
        await page.getByRole("heading", { name: /Sign-in history/ }).waitFor();
        if (process.env.KP_EVIDENCE) {
          for (const width of [1440, 768, 320]) {
            await page.setViewportSize({ width, height: 920 });
            await page.emulateMedia({
              colorScheme: width === 768 ? "dark" : "light",
              reducedMotion: "reduce",
            });
            await page.evaluate(
              (w) => (document.documentElement.style.fontSize = w === 320 ? "200%" : ""),
              width,
            );
            const drawer = page.getByRole("dialog", { name: "Manage sessions" });
            assert.ok(await drawer.evaluate((d) => d.scrollWidth <= d.clientWidth));
            await drawer.screenshot({
              path: path.join(
                process.env.KP_EVIDENCE,
                (nodeIAM ? "node-" : "go-") + "sessions-" + width + ".png",
              ),
              mask: [drawer.locator("td code")],
              maskColor: "#788096",
            });
          }
          await page.setViewportSize({ width: 1440, height: 920 });
          await page.evaluate(() => (document.documentElement.style.fontSize = ""));
        }
        await click("End session");
        await click("End this session");
        await page.getByRole("button", { name: "Sign in" }).waitFor();
        assert.equal((await post("admin", "login", { email, password, code: recovery[0] })).status, 401);
        await login(recovery[1]);
        await click("My account");
        await click("Manage sessions");
        await click("Sign out everywhere");
        await click("End all sessions");
        await page.getByRole("button", { name: "Sign in" }).waitFor();
        await login(recovery[2]);
        await click("My account");
        let latest = [],
          secondKey = "";
        if (config.account.factorStatus) {
          await page.getByText("7 recovery codes left", { exact: true }).waitFor();
          assert.equal(await page.getByRole("button", { name: "Remove passkey" }).count(), 0);
          // A draft containing only a masked second factor must still receive
          // the same dirty-state protection as a password. Never consume a
          // real code for a cancelled change.
          await click("Change password");
          const change = page.getByRole("dialog", {name:"Change password",exact:true});
          const draft = change.getByLabel("Authenticator or recovery code", {exact:true});
          await draft.press("1");
          await page.keyboard.press("Escape");
          const discard = page.getByRole("dialog", {name:"Unsaved changes",exact:true});
          await discard.getByRole("button", {name:"Cancel",exact:true}).click();
          assert.ok(await draft.evaluate(el => el.type === "password" && el.value === "1"));
          await page.keyboard.press("Escape");
          await discard.getByRole("button", {name:"Discard changes",exact:true}).click();
          await change.waitFor({state:"hidden"});
          await click("My account");
          await page.getByText("7 recovery codes left", { exact: true }).waitFor();
          await click("Replace authenticator");
          const factor = page.getByLabel("Authenticator or recovery code", {exact:true});
          await factor.press("1");
          await factor.press("Backspace");
          assert.ok(await factor.evaluate(el => el.type === "password" && el.validity.valueMissing));
          await fill("Current password", password);
          await fill("Authenticator or recovery code", recovery[3]);
          await click("Get setup key");
          secondKey = await page.getByLabel("Authenticator key", { exact: true }).innerText();
          assert.ok(secondKey !== encoded && /^[A-Z2-7]{32}$/.test(secondKey));
          const spent = oneTimeCode(secondKey);
          await fill("Six-digit code", spent);
          await click("Review replacement");
          await click("Replace authenticator");
          await list.waitFor();
          latest = await list.locator("li").allTextContents();
          assert.equal(latest.length, 10);
          await page.getByLabel("I saved the recovery codes").check({ force: true });
          await click("Finish");
          await page.getByRole("button", { name: "Sign in" }).waitFor();
          assert.equal((await post("admin", "login", { email, password, code: recovery[4] })).status, 401);
          await login(latest[0]);
          assert.equal(enrollment.length, 5);
          if (!nodeIAM) {
            // The issuer still requires MFA and revokes active sessions when
            // clearing enrollment challenges, even without a hardware passkey.
            const account = (await post("admin", "describe")).account.ref;
            const { sessions } = (await post("admin", "sessions", { account })).body.data;
            const payload = { account, password, sessions: sessions.map((s) => s.sessionId) };
            assert.equal((await post("admin", "passkey-remove", payload)).status, 401);
            assert.equal(
              (await post("admin", "passkey-remove", { ...payload, code: latest[1] })).status,
              200,
            );
            assert.equal((await post("admin", "describe")).authenticated, false);
            await page.reload();
            while (oneTimeCode(secondKey) === spent) await page.waitForTimeout(500);
            await login(oneTimeCode(secondKey));
          }
        } else {
          await click("Remove passkey");
          await fill("Current password", password);
          await fill("Authenticator or recovery code", recovery[3]);
          await click("Review removal");
          await click("Remove passkey");
          await page.getByRole("button", { name: "Sign in" }).waitFor();
          // The fixture has no hardware passkey. The issuer still requires MFA and
          // revokes sessions when clearing pending or existing passkey state.
          assert.equal((await post("admin", "describe")).authenticated, false);
          while (oneTimeCode(encoded) === code) await page.waitForTimeout(500);
          await login(oneTimeCode(encoded));
          assert.equal(enrollment.length, 3);
        }
        for (const id of enrollment) {
          const receipt = await post("admin", "status", { id });
          assert.ok(!receipt.error && !receipt.oneTime);
        }
        const journal = await post("admin", "activity");
        const privateValues = await page.evaluate(() =>
          JSON.stringify([localStorage, sessionStorage, history.state, document.body.textContent]),
        );
        for (const value of [encoded, mfaKey, password, ...recovery, ...latest, secondKey].filter(Boolean))
          assert.ok(!privateValues.includes(value) && !JSON.stringify(journal).includes(value));
        assert.deepEqual(errors, []);
      },
    );
  },
);
