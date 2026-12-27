const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const fixture = require("./fixtures/enterprise-oidc.cjs");

for (const driver of ["sqlite", "postgres"]) {
  test(
    "Go enterprise " +
      driver +
      " binds reviewed permissions to the managed verifier, service and provider CA",
    { skip: !process.env.KIMEPOP_GUI_TEST_GO, timeout: 90000 },
    async (t) => {
      const { home, root, design, config, env, profileEnv } = await fixture(t, driver);
      const stateDir = path.join(home, "profile-state");
      fs.mkdirSync(stateDir, { mode: 0o700 });
      const open = (source = design) =>
        require("../gui/settings")({ root, stateDir, read: () => ({ design: source }), busy: () => false });
      const page = () => open().snapshot();
      const before = page();
      assert.deepEqual(before.oidcAccess, {
        source: "available",
        permissions: ["claim:read", "claim:create", "@human-only"],
        selected: [],
        machines: 1,
      });
      assert.ok(!JSON.stringify(before).includes(profileEnv.SERVICE_SUBJECTS));
      assert.throws(() => open().serverEnvironment(), /review/i);
      const update = (revision = page().revision) =>
        open().handle({
          action: "update",
          revision,
          values: {},
          confirmed: true,
          oidcPermissions: ["claim:read"],
        });
      update();
      const confirmed = page();
      assert.equal(confirmed.oidcAccess.source, "local");
      assert.equal(open().serverEnvironment().KIMEPOP_OIDC_PERMISSIONS, "claim:read");
      assert.equal(open().serverEnvironment().KIMEPOP_OIDC_CA_FILE, profileEnv.KIMEPOP_OIDC_CA_FILE);
      assert.equal(open().serverEnvironment().TLS_CA_FILE, env.TLS_CA_FILE);
      for (const k of Object.keys(profileEnv)) {
        if (k !== "AUTH_MODE") assert.equal(open().env()[k], undefined, k);
      }
      const scoped = open().migrationEnvironment();
      assert.equal(scoped.TENANT_ID, profileEnv.TENANT_ID);
      assert.equal(scoped.JWT_AUDIENCE, profileEnv.JWT_AUDIENCE);
      for (const k of [
        "KIMEPOP_OIDC_CLIENT_SECRET",
        "KIMEPOP_OIDC_CLIENT_ID",
        "JWT_ISSUER",
        "KIMEPOP_OIDC_CA_FILE",
      ])
        assert.equal(scoped[k], undefined);
      const visible = JSON.stringify([before, confirmed, open().config()]);
      for (const key of [
        "KIMEPOP_OIDC_CLIENT_ID",
        "KIMEPOP_OIDC_CLIENT_SECRET",
        "KIMEPOP_OIDC_CA_FILE",
        "JWT_ISSUER",
      ])
        assert.ok(!visible.includes(profileEnv[key]), key + " must remain private");
      assert.throws(() => open({ ...design, enterprise: false }).serverEnvironment(), /review/i);
      assert.throws(
        () => open({ ...design, runtime: "node", nodeDatabase: driver }).serverEnvironment(),
        /review/i,
      );
      assert.throws(
        () => open({ ...design, database: driver === "sqlite" ? "postgres" : "sqlite" }).serverEnvironment(),
        /review/i,
      );
      const ca = profileEnv.KIMEPOP_OIDC_CA_FILE;
      const saved = fs.readFileSync(ca);
      fs.copyFileSync(env.TLS_CERT_FILE, ca);
      assert.equal(page().oidcAccess.source, "invalid");
      assert.throws(() => open().serverEnvironment(), /review/i);
      fs.copyFileSync(env.TLS_CA_FILE, ca);
      assert.equal(page().oidcAccess.source, "changed");
      assert.throws(() => open().migrationEnvironment(), /review/i);
      assert.throws(() => update(confirmed.revision), /changed|reload|review/i);
      assert.throws(() => open().serverEnvironment(), /review/i);
      fs.writeFileSync(ca, saved);
      fs.chmodSync(ca, 0o600);
      assert.equal(page().oidcAccess.source, "local");
      // Recreate the two reviewed launchers from before ordered link shutdown.
      // Neither a partial upgrade nor a local edit is a stock launcher.
      const entry = path.join(root, "main.go");
      const current = fs.readFileSync(entry, "utf8");
      const partial = current.replace(
        '\t\tif err := stopLinks(timeout); err != nil {\n\t\t\tslog.Error("Integration shutdown", "error", err)\n\t\t\tos.Exit(1)\n\t\t}\n',
        "",
      );
      const previous = partial.replace("\tstopLinks := core.LinkShutdown(handler)\n", "");
      const beforeExit = previous.replace(/(slog\.Error\("Shutdown", "error", err\))\n\t+os\.Exit\(1\)/, "$1");
      assert.notEqual(partial, current);
      assert.notEqual(previous, partial);
      assert.notEqual(beforeExit, previous);
      for (const launcher of [previous, beforeExit]) {
        fs.writeFileSync(entry, launcher);
        assert.equal(page().oidcAccess.source, "local");
      }
      for (const launcher of [partial, current + "// locally changed startup\n"]) {
        fs.writeFileSync(entry, launcher);
        assert.equal(page().oidcAccess.source, "upgrade");
        assert.throws(() => open().serverEnvironment(), /review/i);
      }
      fs.writeFileSync(entry, current);
      assert.equal(page().oidcAccess.source, "local");
      const verifier = path.join(root, "internal/core/provider_live.go");
      const exact = fs.readFileSync(verifier, "utf8");
      const earlier = exact.replace(/\n\trequireHuman\s+bool/, "").replace(', "KIMEPOP_OIDC_REQUIRE_HUMAN"', "")
        .replace(/\tif value, present := os.LookupEnv\("KIMEPOP_OIDC_REQUIRE_HUMAN"\); present \{[^]*?\n\t\}\n/, "")
        .replace(/\t\t\/\/ Keep the reserved IDs.*\n\t\t\/\/ provider.*\n\t\treturn !p.requireHuman && p.services\[sub\]/, "\t\treturn p.services[sub]");
      fs.writeFileSync(verifier, earlier);
      assert.equal(page().oidcAccess.source, "upgrade");
      assert.throws(() => open().serverEnvironment(), /review/i);
      fs.writeFileSync(entry, previous);
      assert.equal(page().oidcAccess.source, "local");
      assert.ok(!page().oidcAccess.permissions.includes("@human-only"));
      fs.writeFileSync(entry, current);
      fs.writeFileSync(verifier, exact);
      open().handle({
        action:"update", revision:page().revision, confirmed:true, values:{}, oidcPermissions:["claim:read","@human-only"],
      });
      assert.equal(open().serverEnvironment().KIMEPOP_OIDC_REQUIRE_HUMAN,"true");
      assert.equal(open().serverEnvironment().SERVICE_SUBJECTS,profileEnv.SERVICE_SUBJECTS);
      assert.equal(open().serverEnvironment().KIMEPOP_OIDC_PERMISSIONS,"claim:read");
      assert.equal(open().env().KIMEPOP_OIDC_REQUIRE_HUMAN,undefined);
      assert.ok(!JSON.stringify(page()).includes(profileEnv.SERVICE_SUBJECTS));
      fs.writeFileSync(entry, previous);
      fs.writeFileSync(verifier, earlier);
      assert.equal(page().oidcAccess.source,"upgrade");
      assert.throws(() => open().serverEnvironment(), /review/i);
      fs.writeFileSync(entry, current);
      fs.writeFileSync(verifier, exact);
      const files = [
        "main.go",
        "internal/core/auth_http.go",
        "internal/core/provider.go",
        "internal/core/provider_live.go",
        "internal/core/provider_transport.go",
        "internal/core/signin.go",
        "internal/identity/authority.go",
        "internal/identity/token.go",
      ];
      for (const file of files) {
        const src = path.join(root, file);
        const data = fs.readFileSync(src);
        fs.writeFileSync(src, "// earlier generated version\n");
        assert.equal(page().oidcAccess.source, "upgrade", file);
        assert.throws(() => open().serverEnvironment(), /review/i);
        fs.writeFileSync(src, data);
      }
      config.save({
        ...config.profile,
        environment: { ...profileEnv, KIMEPOP_OIDC_CA_FILE: "relative.crt" },
      });
      assert.equal(page().oidcAccess.source, "invalid");
      config.save();
      assert.equal(page().oidcAccess.source, "local");
      fs.unlinkSync(config.file);
      assert.equal(page().oidcAccess.source, "missing");
      assert.throws(() => open().serverEnvironment(), /review/i);
    },
  );
}

test(
  "a Go enterprise build never launches with permissions changed since it started",
  { skip: !process.env.KIMEPOP_GUI_TEST_GO, timeout: 100000 },
  async (t) => {
    const { home, root, design, config, idp, profileEnv } = await fixture(t);
    const stateDir = path.join(home, "launch");
    fs.mkdirSync(stateDir, { mode: 0o700 });
    const settings = require("../gui/settings")({
      root,
      stateDir,
      read: () => ({ design }),
      busy: () => false,
    });
    settings.handle({
      action: "update",
      revision: settings.snapshot().revision,
      values: {},
      confirmed: true,
      oidcPermissions: ["claim:read"],
    });
    const server = require("../gui/operation-runtime").runtime(
      { root, stateDir, env: settings.env, settings },
      () => {},
      () => {},
    );
    try {
      const starting = server.start(design, "initial", new AbortController().signal, []);
      config.save({
        ...config.profile,
        environment: { ...profileEnv, KIMEPOP_OIDC_PERMISSIONS: "claim:create" },
      });
      await assert.rejects(starting, /review/i);
      assert.equal(server.origin(), null);
      assert.equal(idp.state.discoveries, 0);
    } finally {
      await server.stop();
    }
  },
);
