// The developer's terminal should never copy a profile value into an error.
// All invocations here use inert sentinels and temporary service directories.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const binary = process.env.KIMEPOP_GUI_TEST_GO;
const cli = require.resolve("../bin/cli");

function folder(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-profile-command-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function invoke(root, useGo, args, success, env = {}) {
  const result = spawnSync(useGo ? binary : process.execPath, [
    ...(useGo ? [] : [cli]), "oidc-profile", ...args,
  ], {
    cwd: root,
    env: { ...process.env, KIMEPOP_NODE_CLI: cli, ...env },
    encoding: "utf8", timeout: 18000, input: "private-test-input",
  });
  const output = result.stderr + result.stdout;
  assert.ok(!output.includes(root) && !output.includes("private-test-input"), "Only a safe diagnostic may be printed.");
  assert.equal(result.status, success ? 0 : 1, "Unexpected profile command result");
  if (!success) assert.equal(result.stdout, "");
  return output;
}

for (const go of [false,true]) test(
  (go ? "Go" : "Node.js") + " OIDC command rejects repeated, conflicting and extra flags without printing inputs",
  { skip: go && !binary },
  t => {
    const dir = folder(t);
    for (const argv of [
      ["--template", "--template"], ["--template", "--check"], ["--install", "private-test-input"],
      ["--install=private-test-input"], ["--private-test-input"], ["--check", "--", "private-test-input"],
    ]) assert.match(invoke(dir,go,argv,false), /--template.*--install.*--check/);
    for (const flag of ["--help", "-h"]) assert.match(invoke(dir,go,[flag],true), /--template/);
    const sample = JSON.parse(invoke(dir,go,["--template"],true));
    assert.equal(sample.KIMEPOP_OIDC_CLIENT_SECRET, "");
    assert.equal(sample.AUTH_MODE, "jwt");
    assert.deepEqual(fs.readdirSync(dir), []);
  });

test("Go OIDC profile requires a matching companion and never selects a local shim or stale fallback",
  { skip: !binary || process.platform === "win32" },
  t => {
    const dir = folder(t);
    const root = path.join(dir,"service"), bin = path.join(dir,"trusted");
    fs.mkdirSync(root);
    fs.mkdirSync(bin);
    fs.symlinkSync(process.execPath, path.join(bin,"node"));
    fs.symlinkSync(cli, path.join(bin,"kimepop"));
    const env = { PATH: bin, KIMEPOP_NODE_CLI: "" };
    const template = invoke(root,true,["--template"],true,env);
    assert.deepEqual(JSON.parse(template),JSON.parse(invoke(root,false,["--template"],true)));
    const refuse = extra => assert.match(invoke(root,true,["--install"],false,{...env,...extra}), /matching.*Node\.js/i);
    refuse({ KIMEPOP_NODE_CLI: "bin/cli.js" });
    const stale = path.join(dir,"earlier");
    const script = path.join(stale,"bin","cli.js");
    fs.mkdirSync(path.dirname(script), {recursive:true});
    fs.mkdirSync(path.join(stale,"gui","web"), {recursive:true});
    fs.writeFileSync(path.join(stale,"package.json"),JSON.stringify({name:"kimepop",bin:{kimepop:"bin/cli.js"}}));
    fs.writeFileSync(path.join(stale,"gui","server.js"),"");
    fs.copyFileSync(path.join(__dirname,"../gui/web/design.mjs"),path.join(stale,"gui/web/design.mjs"));
    fs.writeFileSync(path.join(stale,"gui/web/oidc-access.js"),"// earlier guide");
    fs.writeFileSync(script,"// empty fixture");
    refuse({ KIMEPOP_NODE_CLI: script });
    fs.mkdirSync(path.join(stale,"commands"));
    fs.writeFileSync(path.join(stale,"commands","oidcProfile.js"),"// empty fixture");
    refuse({ KIMEPOP_NODE_CLI: script });
    fs.copyFileSync(path.join(__dirname,"../gui/web/oidc-access.js"),path.join(stale,"gui/web/oidc-access.js"));
    const nested = path.join(root,"project-companion");
    fs.renameSync(stale,nested);
    refuse({ KIMEPOP_NODE_CLI: path.join(nested,"bin","cli.js") });
    const local = path.join(root,"bin");
    fs.mkdirSync(local);
    fs.writeFileSync(path.join(local,"kimepop"),"#!/bin/sh\nexit 9\n",{mode:0o700});
    refuse({ PATH: local + path.delimiter + bin });
    assert.deepEqual(fs.readdirSync(root).sort(), ["bin","project-companion"]);
  });
