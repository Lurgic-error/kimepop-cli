const assert = require("node:assert/strict");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const gui = require("../../gui/server");
const { privateHome } = require("./source-history.cjs");
module.exports = async function fixture(t, options = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kp-initialize-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  privateHome(t, base);
  const root = path.join(base, "catalogue");
  fs.mkdirSync(root, { mode: 0o700 });
  let picks = 0,
    selected = root;
  const server = await gui({
    port: 0,
    chooseFolder: async () => {
      picks++;
      return selected;
    },
    ...options,
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const origin = "http://127.0.0.1:" + server.address().port;
  const call = async (body, session = "", status = 200, route = "/go-init", from = origin) => {
    const response = await fetch(origin + route, {
      method: "POST",
      headers: {
        origin: from,
        connection: "close",
        "content-type": "application/json",
        "x-kimepop-session": session,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    assert.equal(response.status, status, route + " returned " + response.status);
    const text = await response.text();
    assert.ok(!text.includes(base), "private folder path omitted");
    return status === 200 ? JSON.parse(text) : text;
  };
  const review = { action: "preview", database: "sqlite", enterprise: false };
  return { call, base, root, origin, review, picks: () => picks, select: (value) => (selected = value) };
};
