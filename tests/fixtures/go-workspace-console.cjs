const assert = require("node:assert/strict");
const { setTimeout: wait } = require("node:timers/promises");
const host = require("../../gui/server");

module.exports = async function open(t, fixture, selection = fixture.source, picker = false) {
  const print = console.log;
  let token = "",
    server;
  try {
    console.log = (line) => {
      const id = String(line).match(/#project=([0-9a-f-]{36})/);
      if (id) token = id[1];
    };
    server = await host({
      port: 0,
      ...(picker ? { chooseFolder: async () => selection } : { project: selection }),
    });
  } finally {
    console.log = print;
  }
  const close = () =>
    !server.listening ? Promise.resolve() : new Promise((resolve) => server.close(resolve));
  t.after(close);
  const origin = "http://127.0.0.1:" + server.address().port;
  const send = async (path, body, expected = 200, key = token, source = origin) => {
    const response = await fetch(origin + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: source,
        connection: "close",
        "x-kimepop-session": key,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const result = await response.text();
    fixture.publicOnly(result);
    assert.equal(
      response.status,
      expected,
      "Unexpected " + path + " response for " + (body.action || "read"),
    );
    return response.ok ? JSON.parse(result) : result;
  };
  if (picker) token = (await send("/choose", {})).session;
  assert.ok(token);
  const project = () => send("/project", {});
  const call = (body, code) => send("/go-workspace", body, code);
  const status = (id, code) => call({ action: "status", id }, code);
  const review = async (task, extra = {}, code) =>
    call({ action: "review", task, revision: (await project()).revision, ...extra }, code);
  const apply = (id, code) => call({ action: "apply", id, confirmed: true }, code);
  const until = async (id, state, budgetMs = 165000) => {
    const limit = Date.now() + budgetMs;
    while (Date.now() < limit) {
      const item = await status(id);
      if (item.state === state) return item;
      assert.ok(
        ["running", "stopping"].includes(item.state),
        "Unexpected " + item.task + " state " + item.state,
      );
      await wait(250);
    }
    throw Error("Expected workspace outcome did not arrive");
  };
  return {
    url: origin + "/#project=" + token,
    origin,
    send,
    project,
    call,
    status,
    review,
    apply,
    until,
    close,
  };
};
