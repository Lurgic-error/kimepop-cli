const assert = require("node:assert/strict");

function observedCalls(results) {
  const rows = results.map(({name, calls}) => [name, calls || {}]);
  assert.equal(new Set(rows.map(([name])=>name)).size, rows.length, "ambiguous replay case");
  return Object.fromEntries(rows);
}

function checkCalls(expected, results) {
  const observed = observedCalls(results);
  assert.deepEqual(observed, expected, "review changed Go method invocations");
  return Object.values(observed).filter(methods=>Object.keys(methods).length).length;
}
module.exports = {checkCalls, observedCalls};
