/* kimepop:generated — do not edit.
   Derived from client.spec.js. Re-run `kimepop generate` after changing it. */

const { actionRoutes } = require("../../_generated/actions");

describe("client custom actions — derived from the spec", () => {
  it("declares no record actions", () => {
    expect(actionRoutes.filter((route) => route.target === "record")).toEqual([]);
  });
});
