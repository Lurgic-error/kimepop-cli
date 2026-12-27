// A private local builder. Only a test child may stop between source writes.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const assert = require("node:assert/strict");
const gui = require("../../gui/server");

function privateHome(t, stage) {
  const previous = process.env.KIMEPOP_GUI_HOME;
  process.env.KIMEPOP_GUI_HOME = path.join(stage, "operator");
  t.after(() => {
    if (previous === undefined) delete process.env.KIMEPOP_GUI_HOME;
    else process.env.KIMEPOP_GUI_HOME = previous;
  });
}

async function host(root, chooseCopyParent = null) {
  const server = await gui({ port: 0, chooseFolder: async () => root, chooseCopyParent });
  const origin = "http://127.0.0.1:" + server.address().port;
  let session;
  const request = async (route, data = {}, expected = 200, token = session) => {
    const response = await fetch(origin + route, {
      method: "POST",
      body: JSON.stringify(data),
      headers: {
        origin,
        connection: "close",
        "content-type": "application/json",
        "x-kimepop-session": token || "",
      },
    });
    assert.equal(response.status, expected, route + " returned " + response.status);
    return expected === 200 ? response.json() : null;
  };
  const open = async () => (session = (await request("/choose", {}, 200, "")).session);
  await open();
  const plan = async () => {
    const { design, revision } = await request("/project");
    const survey = design.modules.find((m) => m.name === "crmSurvey");
    const rating = survey.fields.find((f) => f.name === "rating");
    if (rating.options?.index) {
      delete rating.options.index;
      if (!Object.keys(rating.options).length) delete rating.options;
    } else rating.options = { ...rating.options, index: true };
    const plan = await request("/review", { task: "generate", revision, design });
    assert.ok(plan.files.length > 1);
    return plan;
  };
  return {
    request,
    plan,
    open,
    origin,
    session,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function interrupt(root) {
  const child = spawnSync(process.execPath, [__filename, root], {
    timeout: 90000,
    stdio: ["ignore", "ignore", "ignore", "pipe"],
  });
  assert.equal(child.status, 37, "child stopped immediately after the first reviewed publication");
  return JSON.parse(child.output[3]);
}

if (require.main === module) {
  (async () => {
    const root = fs.realpathSync(process.argv[2]);
    assert.ok(path.basename(path.dirname(root)).startsWith("kp-plan-"));
    const { request, plan } = await host(root);
    const { id, files } = await plan();
    const publish = fs.linkSync;
    fs.linkSync = function (from, to) {
      const result = publish(from, to);
      if (to.startsWith(root + path.sep) && !to.includes(".gui-backups")) {
        fs.writeSync(3, JSON.stringify({ id, total: files.length }));
        process.exit(37);
      }
      return result;
    };
    await request("/apply", { id });
    process.exit(36);
  })().catch(() => process.exit(35));
}
module.exports = { host, privateHome, interrupt };
