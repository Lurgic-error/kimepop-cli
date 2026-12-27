/* kimepop:generated — do not edit.
   Derived from project.spec.js. Re-run `kimepop generate` after changing it. */

const validators = require("../../validators");

const VALID = {
  name: "Example name",
  client: "665f1c2e9a4b1c0012ab34cd",
  clientName: "Example clientName",
};

// What the validators return once coercion has run.
const COERCED = {
  name: "Example name",
  client: "665f1c2e9a4b1c0012ab34cd",
  clientName: "Example clientName",
};

describe("project request validators — derived from the spec", () => {
  describe("validateCreateProject", () => {
    it("accepts a complete payload and coerces it", () => {
      expect(validators.validateCreateProject({ ...VALID })).toMatchObject(COERCED);
    });

    it("drops unknown keys rather than trusting them", () => {
      const out = validators.validateCreateProject({ ...VALID, isArchived: true, version: 99 });
      expect(out).not.toHaveProperty("isArchived");
      expect(out).not.toHaveProperty("version");
    });

    it("rejects a payload missing name", () => {
      const { name, ...rest } = VALID;
      expect(() => validators.validateCreateProject(rest)).toThrow(/name/);
    });

    it("rejects a payload missing client", () => {
      const { client, ...rest } = VALID;
      expect(() => validators.validateCreateProject(rest)).toThrow(/client/);
    });
  });

  describe("validateListProjects", () => {
    it("defaults page and limit", () => {
      expect(validators.validateListProjects({})).toMatchObject({ page: 1, limit: 25 });
    });

    it("caps limit at 100 (§8.5)", () => {
      expect(validators.validateListProjects({ limit: "5000" }).limit).toBe(100);
    });

    it("floors page at 1", () => {
      expect(validators.validateListProjects({ page: "-3" }).page).toBe(1);
    });

    it("rejects sorting by an undeclared field", () => {
      expect(() => validators.validateListProjects({ sort: "-__injected" })).toThrow(
        /Cannot sort by/
      );
    });

    it("rejects a status outside the declared set", () => {
      expect(() => validators.validateListProjects({ status: "__nope__" })).toThrow(
        /status must be one of/
      );
    });
  });

  describe("validateUpdateProject", () => {
    it("requires an identifier", () => {
      expect(() => validators.validateUpdateProject({ ...VALID })).toThrow(
        /projectId is required/
      );
    });

    it("rejects an empty change set", () => {
      expect(() =>
        validators.validateUpdateProject({ projectId: "id-1" })
      ).toThrow(/No updatable fields/);
    });

    it("rejects status on the generic update", () => {
      expect(() => validators.validateUpdateProject({ projectId: "id-1", status: "draft" })).toThrow(/status cannot be changed here/);
    });

  });

  describe("validateChangeProjectStatus", () => {
    it("accepts an unmanaged status", () => {
      expect(
        validators.validateChangeProjectStatus({ projectId: "id-1", status: "draft" })
      ).toMatchObject({ projectId: "id-1", status: "draft" });
    });

  });

  describe("validateArchiveProject", () => {
    it("requires a reason (§6.5)", () => {
      expect(() =>
        validators.validateArchiveProject({ projectId: "id-1" })
      ).toThrow(/reason is required/i);
    });

    it("accepts an identifier with a reason", () => {
      expect(
        validators.validateArchiveProject({ projectId: "id-1", reason: "  superseded  " })
      ).toEqual({ projectId: "id-1", reason: "superseded" });
    });
  });

  describe("validateCreateProjects", () => {
    it("rejects an empty batch", () => {
      expect(() => validators.validateCreateProjects({ items: [] })).toThrow(
        /non-empty array/
      );
    });

    it("rejects a batch over 100 items", () => {
      const items = Array.from({ length: 101 }, () => ({ ...VALID }));
      expect(() => validators.validateCreateProjects({ items })).toThrow(/100 items/);
    });
  });
});
