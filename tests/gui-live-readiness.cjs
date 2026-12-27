// Synthetic process and loopback servers. No generated credentials or ambient database.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const http = require("node:http");
const { once } = require("node:events");
const ready = require("../scripts/gui-live/ready.cjs");

function service(t, program) {
  const child = spawn(process.execPath, ["-e", program], { stdio: ["ignore", "ignore", "ignore", "ipc"] });
  const close = once(child, "close");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await close;
  });
  return child;
}

test("the live runner waits for the generated listener and a healthy response", async (t) => {
  const child = service(
    t,
    [
      "const http=require('node:http');let checks=0;",
      "const api=http.createServer((req,res)=>{",
      "if(req.url==='/health')res.writeHead(++checks===1 ? 503 : 200).end();",
      "else res.end(String(checks)); });",
      "setTimeout(()=>api.listen(0,'127.0.0.1',()=>process.send({port:api.address().port})),120);",
    ].join(""),
  );
  const origin = await ready(child);
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(await (await fetch(origin + "/probes")).text(), "2");
});

test("a redirected or unresponsive health check cannot confirm readiness", async (t) => {
  let followed = false;
  const server = http.createServer((req, res) => {
    if (req.url === "/health") return res.writeHead(302, { Location: "/other" }).end();
    followed = true;
    res.end("not the intended service");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const port = server.address().port;
  const child = service(t, "setInterval(()=>{},1000)");
  await assert.rejects(ready(child, port, 500), /health/);
  assert.equal(followed, false);
  server.removeAllListeners("request");
  server.on("request", () => {});
  await assert.rejects(ready(child, port, 450), /health/);
});

test("early exit and missing listener are different failures", async (t) => {
  await assert.rejects(ready(service(t, "process.exit(3)")), /exited.*3/);
  await assert.rejects(ready(service(t, "setInterval(()=>{},1000)"), undefined, 400), /listener/);
});
