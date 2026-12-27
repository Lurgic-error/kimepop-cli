/* kimepop:generated — do not edit.
   Derived from project.spec.js. Re-run `kimepop generate` after changing it. */

const { ProjectEvents } = require("../../events");
const { permissions } = require("../../policies");

describe("project events and permissions — derived from the spec", () => {
  it("names every event <DOMAIN>_<ENTITY>_<ACTION> in upper snake case (§5.4)", () => {
    for (const name of Object.values(ProjectEvents)) {
      expect(name).toMatch(/^[A-Z][A-Z0-9_]*$/);
      expect(name).toContain("PROJECT");
    }
  });

  it("publishes an event for every mutating action the spec declares", () => {
    const mutating = ["create","update","archive","restore","delete","changeStatus"];
    const suffixes = {
      create: "CREATED",
      update: "UPDATED",
      archive: "ARCHIVED",
      restore: "RESTORED",
      changeStatus: "STATUS_CHANGED",
      delete: "DELETED",
    };
    for (const action of mutating) {
      expect(ProjectEvents).toHaveProperty(suffixes[action]);
    }
  });

  it("names permissions <entity>:<action> (§15.2)", () => {
    for (const [action, permission] of Object.entries(permissions)) {
      expect(permission).toBe(`project:${action}`);
    }
  });
});
