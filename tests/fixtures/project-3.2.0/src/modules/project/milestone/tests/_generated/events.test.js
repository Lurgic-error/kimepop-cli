/* kimepop:generated — do not edit.
   Derived from milestone.spec.js. Re-run `kimepop generate` after changing it. */

const { MilestoneEvents } = require("../../events");
const { permissions } = require("../../policies");

describe("milestone events and permissions — derived from the spec", () => {
  it("names every event <DOMAIN>_<ENTITY>_<ACTION> in upper snake case (§5.4)", () => {
    for (const name of Object.values(MilestoneEvents)) {
      expect(name).toMatch(/^[A-Z][A-Z0-9_]*$/);
      expect(name).toContain("MILESTONE");
    }
  });

  it("publishes an event for every mutating action the spec declares", () => {
    const mutating = ["create","update","archive","restore","delete"];
    const suffixes = {
      create: "CREATED",
      update: "UPDATED",
      archive: "ARCHIVED",
      restore: "RESTORED",
      changeStatus: "STATUS_CHANGED",
      delete: "DELETED",
    };
    for (const action of mutating) {
      expect(MilestoneEvents).toHaveProperty(suffixes[action]);
    }
  });

  it("names permissions <entity>:<action> (§15.2)", () => {
    for (const [action, permission] of Object.entries(permissions)) {
      expect(permission).toBe(`milestone:${action}`);
    }
  });
});
