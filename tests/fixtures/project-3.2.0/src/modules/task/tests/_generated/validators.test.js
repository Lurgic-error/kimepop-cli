/* kimepop:generated — do not edit.
   Derived from task.spec.js. Re-run `kimepop generate` after changing it. */

const validators = require("../../validators");

const VALID = {
  title: "Example title",
  project: "Example project",
  milestone: "Example milestone",
};

// What the validators return once coercion has run.
const COERCED = {
  title: "Example title",
  project: "Example project",
  milestone: "Example milestone",
};

describe("task request validators — derived from the spec", () => {
  describe("validateCreateTask", () => {
    it("accepts a complete payload and coerces it", () => {
      expect(validators.validateCreateTask({ ...VALID })).toMatchObject(COERCED);
    });

    it("drops unknown keys rather than trusting them", () => {
      const out = validators.validateCreateTask({ ...VALID, isArchived: true, version: 99 });
      expect(out).not.toHaveProperty("isArchived");
      expect(out).not.toHaveProperty("version");
    });

    it("rejects a payload missing title", () => {
      const { title, ...rest } = VALID;
      expect(() => validators.validateCreateTask(rest)).toThrow(/title/);
    });

    it("rejects a payload missing project", () => {
      const { project, ...rest } = VALID;
      expect(() => validators.validateCreateTask(rest)).toThrow(/project/);
    });
  });

  describe("validateListTasks", () => {
    it("defaults page and limit", () => {
      expect(validators.validateListTasks({})).toMatchObject({ page: 1, limit: 25 });
    });

    it("caps limit at 100 (§8.5)", () => {
      expect(validators.validateListTasks({ limit: "5000" }).limit).toBe(100);
    });

    it("floors page at 1", () => {
      expect(validators.validateListTasks({ page: "-3" }).page).toBe(1);
    });

    it("rejects sorting by an undeclared field", () => {
      expect(() => validators.validateListTasks({ sort: "-__injected" })).toThrow(
        /Cannot sort by/
      );
    });

  });

  describe("validateUpdateTask", () => {
    it("requires an identifier", () => {
      expect(() => validators.validateUpdateTask({ ...VALID })).toThrow(
        /taskId is required/
      );
    });

    it("rejects an empty change set", () => {
      expect(() =>
        validators.validateUpdateTask({ taskId: "id-1" })
      ).toThrow(/No updatable fields/);
    });


  });

  describe("validateArchiveTask", () => {
    it("requires a reason (§6.5)", () => {
      expect(() =>
        validators.validateArchiveTask({ taskId: "id-1" })
      ).toThrow(/reason is required/i);
    });

    it("accepts an identifier with a reason", () => {
      expect(
        validators.validateArchiveTask({ taskId: "id-1", reason: "  superseded  " })
      ).toEqual({ taskId: "id-1", reason: "superseded" });
    });
  });

  describe("validateCreateTasks", () => {
    it("rejects an empty batch", () => {
      expect(() => validators.validateCreateTasks({ items: [] })).toThrow(
        /non-empty array/
      );
    });

    it("rejects a batch over 100 items", () => {
      const items = Array.from({ length: 101 }, () => ({ ...VALID }));
      expect(() => validators.validateCreateTasks({ items })).toThrow(/100 items/);
    });
  });
});
