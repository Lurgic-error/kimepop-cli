const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os"),
  crypto = require("node:crypto");
const { execFile } = require("node:child_process");
const exec = require("node:util").promisify(execFile);
const http = require("node:http");
for (const runtime of ["go", "node"])
  test(
    runtime +
      " marketplace publishes signed versions, validates hosted results and downloads the reviewed bytes",
    { skip: runtime === "go" && !process.env.KIMEPOP_GO },
    async (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kp-store-"));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
      const key = publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("base64");
      const env = { ...process.env, KIMEPOP_EXTENSION_KEYS: JSON.stringify({ lab: key, other: key }) };
      const cli = async (...args) =>
        JSON.parse(
          (
            await exec(process.execPath, [require.resolve("../bin/cli"), "marketplace", ...args], {
              env,
              cwd: dir,
            })
          ).stdout,
        );
      const packet = (version, publisher = "lab") => {
        const manifest = Buffer.from(
          JSON.stringify({
            name: "regional",
            version,
            minimum: runtime === "go" ? "v0.4.0" : "v3.0.0",
            maximum: runtime === "go" ? "v1.0.0" : "v4.0.0",
            description: "Regional codes",
            fragment: { fields: { code: "string" } },
          }),
        );
        return JSON.stringify({
          key: publisher,
          manifest: manifest.toString("base64"),
          signature: crypto
            .sign(null, Buffer.concat([Buffer.from("kimepop-extension-v1\0"), manifest]), privateKey)
            .toString("base64"),
        });
      };
      const first = packet("v1.0.0");
      async function publish(data) {
        fs.writeFileSync(path.join(dir, "bundle.json"), data);
        return cli("publish", runtime, "bundle.json", "market");
      }
      await publish(first);
      await publish(packet("v1.2.0"));
      await assert.rejects(publish(first));
      await assert.rejects(publish(packet("v1.3.0", "other")));
      await assert.rejects(publish('{"manifest":"bad"}'));
      const file = path.join(dir, "market", runtime + ".json");
      let source = fs.readFileSync(file);
      const server = http.createServer((req, res) => {
        if (req.url === "/" + runtime + ".json") res.end(source);
        else {
          res.writeHead(302, { location: "/" + runtime + ".json" });
          res.end();
        }
      });
      await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
      t.after(() => server.close());
      const url = "http://127.0.0.1:" + server.address().port + "/" + runtime + ".json";
      const list = await cli("search", runtime, url, "codes");
      assert.deepEqual(
        list.map((r) => r.version),
        ["v1.2.0", "v1.0.0"],
      );
      assert.deepEqual(await cli("search", runtime, url, "absent"), []);
      await assert.rejects(cli("search", runtime, url + "/redirect"));
      await assert.rejects(cli("fetch", runtime, url, "regional@v1.0.0", list[0].sha256, "out.json"));
      const args = ["fetch", runtime, url, "regional@v1.0.0", list[1].sha256, "out.json"];
      await cli(...args);
      assert.equal(fs.readFileSync(path.join(dir, "out.json"), "utf8"), first);
      await assert.rejects(cli(...args));
      const fake = JSON.parse(source);
      source = JSON.stringify({ ...fake, unexpected: "do not publish" });
      await assert.rejects(cli("search", runtime, url, "codes"));
      fake.bundles[1] = Buffer.from("{}").toString("base64");
      source = JSON.stringify(fake);
      await assert.rejects(cli("search", runtime, url, "absent"));
      await assert.rejects(cli(...args.slice(0, -1), "blocked.json"));
      assert.ok(!fs.existsSync(path.join(dir, "blocked.json")));
    },
  );
