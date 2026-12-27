// node:test runs the generated service client in an isolated child. Never
// forward file names, diagnostics, raw output or assertion values to the GUI.
const path = require("node:path");
// Corresponds to TestIntegrationBindings in Go and the generated top-level
// test in templates/integrations/client.test.cjs.tmpl.
const binding = "only this service's integrations are bound and unsigned retries are refused";
module.exports = async function* report(events) {
  const counts = { passed: 0, failed: 0, skipped: 0, todo: 0 };
  const file = path.resolve("integrations", "client.test.cjs");
  let matching = 0;
  let passed = false;
  for await (const { type, data } of events) {
    if (type !== "test:pass" && type !== "test:fail") continue;
    if (data.details?.type === "suite") continue;
    // Empty files and import failures produce a synthetic file-level result.
    // Keep the process exit code for failures, but never count a file as a test.
    if (data.name === data.file || (typeof data.name === "string" && path.resolve(data.name) === file))
      continue;
    const key = data.todo ? "todo" : data.skip ? "skipped" : type === "test:pass" ? "passed" : "failed";
    counts[key]++;
    if (data.nesting === 0 && data.name === binding && data.file && path.resolve(data.file) === file) {
      matching++;
      passed = key === "passed";
    }
  }
  yield JSON.stringify({ ...counts, bindingPassed: matching === 1 && passed });
};
