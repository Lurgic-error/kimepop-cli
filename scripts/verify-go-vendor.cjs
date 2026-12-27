#!/usr/bin/env node
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { GateFailure, check, childEnvironment, sqlServerFixture, withOracle } = require("./vendor-live/fixture.cjs");

async function main(args) {
  const [engine, descriptor] = args;
  const tmpfs = engine === "oracle" && args.length === 2 && descriptor === "--tmpfs";
  check(tmpfs || (engine === "oracle" && args.length === 1) || (engine === "sqlserver" && args.length === 2),
    "Expected oracle or sqlserver with a private fixture file");
  const env = childEnvironment(process.env);
  process.umask(0o077);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-vendor-"));
  try {
    const verify = require("./vendor-live/service.cjs");
    const test = (setup) => verify(engine, setup, dir, env);
    if (engine === "oracle") await withOracle(env, dir, test, tmpfs);
    else {
      const fixture = sqlServerFixture(descriptor);
      await test(async () => fixture);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main(process.argv.slice(2)).catch((err) => {
  console.error(err instanceof GateFailure ? err.message : "Unexpected error in vendor verification");
  process.exitCode = 1;
});
