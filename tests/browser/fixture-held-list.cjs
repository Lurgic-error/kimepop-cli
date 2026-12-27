const assert = require("node:assert/strict");
const http = require("node:http");

// Delay only delivery of the real directory response. The application's
// authorization and the console's concurrent-operation guard stay in place.
module.exports = async function holdDirectory(page, host, work, start = () => page.reload()) {
  const send = http.request;
  let caught, release, timer;
  const waiting = new Promise((resolve, reject) => {
    caught = resolve;
    timer = setTimeout(() => reject(Error("Missing directory response")), 15000);
  });
  const released = new Promise((resolve) => (release = resolve));
  try {
    http.request = function (url, options, callback) {
      if (url?.origin !== host || options.method !== "GET" || !/[?&]limit=50\b/.test(options.path))
        return send.apply(this, arguments);
      return send.call(this, url, options, (response) => {
        caught(response.statusCode);
        released.then(() => callback(response));
      });
    };
    await start();
    assert.equal(await waiting, 200);
    await work(release);
  } finally {
    http.request = send;
    clearTimeout(timer);
    release();
  }
};
