const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { generateKeyPairSync, sign } = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { lab, go } = require("./release-lab.cjs");

async function catalogue(t, { multiple = false } = {}) {
  const ctx = await lab(t);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const trusted = JSON.stringify({
    publisher: publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64"),
  });
  const run = (...args) => execFileSync(go, args, { cwd: ctx.root, stdio: "pipe", timeout: 30000 });
  process.env.KIMEPOP_EXTENSION_KEYS = trusted;
  if (multiple) run("m", "warehouse", "-f", "name:string!");
  const install = (name) => {
    const manifest = Buffer.from(
      JSON.stringify({
        name,
        version: "v1.0.0",
        description: "Paths for " + name + " <img> Ω",
        minimum: "v0.4.0",
        maximum: "v1.0.0",
        ...(multiple && name === "places" && { fragment: { fields: { region: "string" } } }),
        commands: { summary: "{{.Project}}" },
        tests: [{ command: "summary", project: "desk", modules: ["item"], expected: "desk" }],
      }),
    );
    const packet = {
      key: "publisher",
      manifest: manifest.toString("base64"),
      signature: sign(
        null,
        Buffer.concat([Buffer.from("kimepop-extension-v1\0"), manifest]),
        privateKey,
      ).toString("base64"),
    };
    const file = path.join(ctx.dir, name + ".json");
    fs.writeFileSync(file, JSON.stringify(packet));
    run("add", file);
  };
  await ctx.call("extensionDocs", {}, 422);
  install("zones");
  install("places");
  const file = path.join(ctx.root, ".kimepop/extensions.lock.json");
  const lock = fs.readFileSync(file);
  const { revision } = await ctx.project();
  const expected = run("extension", "docs");
  assert.ok(
    expected.indexOf("## places ") >= 0 && expected.indexOf("## places ") < expected.indexOf("## zones "),
  );
  assert.ok(expected.includes("kimepop-go extension run places summary"));
  assert.ok(expected.includes("<img> Ω"));
  return { ctx, expected, file, lock, revision, trusted };
}
module.exports = { catalogue };
