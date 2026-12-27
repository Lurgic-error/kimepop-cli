const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { groups, testEnvironment } = require("./verify-gui.cjs");

test("the GUI gate finds every independent host and browser suite, never fixture modules", () => {
  const { host, browser, examples, accessibility } = groups();
  for (const [dir, selected] of [
    ["tests", host],
    ["tests/browser", browser],
  ]) {
    const expected = fs
      .readdirSync(path.join(__dirname, "..", dir))
      .filter((file) => file.endsWith(".cjs") && !file.includes("fixture"))
      .map((file) => dir + "/" + file)
      .sort();
    assert.deepEqual(selected, expected);
    assert.ok(selected.length);
  }
  assert.ok(examples.includes("scripts/gui-live/iam-designs.cjs"));
  assert.ok(examples.includes("scripts/gui-live/existing-workspace.cjs"));
  assert.deepEqual(accessibility, ["scripts/gui-live/accessibility.cjs"]);
});

test("local GUI checks use private fixture state and do not inherit application settings", () => {
  const root = path.resolve(__dirname, "..");
  const state = path.join(root, "temporary");
  const env = testEnvironment(
    {
      PATH: "bin",
      NODE_PATH: "deps",
      KP_LIVE_FIXTURE: "1",
      KIMEPOP_TEST_MONGO_URI: "other",
      KIMEPOP_RELEASE_RUNNER: "other",
      JWT_SECRET: "other",
      MONGO_URI: "other",
      DATABASE_URL: "other",
      AWS_PROFILE: "other",
      KIMEPOP_GUI_HOME: "other",
      KIMEPOP_GO: "other",
      KP_TEST_GO_DOCUMENT: "other",
    },
    state,
  );
  for (const name of [
    "KP_LIVE_FIXTURE",
    "KIMEPOP_TEST_MONGO_URI",
    "KIMEPOP_RELEASE_RUNNER",
    "JWT_SECRET",
    "MONGO_URI",
    "DATABASE_URL",
    "AWS_PROFILE",
    "KP_TEST_GO_DOCUMENT",
  ])
    assert.equal(env[name], undefined, name);
  assert.equal(env.PATH, "bin");
  assert.ok(env.NODE_PATH.split(path.delimiter).includes("deps"));
  assert.equal(env.KIMEPOP_GUI_HOME, path.join(state, "state"));
  assert.equal(env.KIMEPOP_GO, env.KIMEPOP_GUI_TEST_GO);
  assert.equal(path.dirname(env.KIMEPOP_GO), state);
  assert.equal(env.KP_OPERATIONS_LIVE, "1");
  assert.equal(env.KP_COMPARE_CLI, "1");
});
