/* kimepop:generated — do not edit.
   Derived from task.spec.js. Re-run `kimepop generate` after changing it. */

const { actionRoutes } = require("../../_generated/actions");

describe("task custom actions — derived from the spec", () => {
  it("declares no record actions", () => {
    expect(actionRoutes.filter((route) => route.target === "record")).toEqual([]);
  });
});
