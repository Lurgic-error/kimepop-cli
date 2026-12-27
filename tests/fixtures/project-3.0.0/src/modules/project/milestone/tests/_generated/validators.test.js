/* kimepop:generated — do not edit.
   Derived from milestone.spec.js. Re-run `kimepop generate` after changing it. */

const validators = require("../../validators");

const VALID = {
  title: "Example title",
  amount: 1,
};

// What the validators return once coercion has run.
const COERCED = {
  title: "Example title",
  amount: 1,
};

describe("milestone request validators — derived from the spec", () => {
  describe("validateCreateMilestone", () => {
    it("accepts a complete payload and coerces it", () => {
      expect(validators.validateCreateMilestone({ ...VALID })).toMatchObject(COERCED);
    });

    it("drops unknown keys rather than trusting them", () => {
      const out = validators.validateCreateMilestone({ ...VALID, isArchived: true, version: 99 });
      expect(out).not.toHaveProperty("isArchived");
      expect(out).not.toHaveProperty("version");
    });

    it("rejects a payload missing title", () => {
      const { title, ...rest } = VALID;
      expect(() => validators.validateCreateMilestone(rest)).toThrow(/title/);
    });
  });

  describe("validateListMilestones", () => {
    it("defaults page and limit", () => {
      expect(validators.validateListMilestones({})).toMatchObject({ page: 1, limit: 25 });
    });

    it("caps limit at 100 (§8.5)", () => {
      expect(validators.validateListMilestones({ limit: "5000" }).limit).toBe(100);
    });

    it("floors page at 1", () => {
      expect(validators.validateListMilestones({ page: "-3" }).page).toBe(1);
    });

    it("rejects sorting by an undeclared field", () => {
      expect(() => validators.validateListMilestones({ sort: "-__injected" })).toThrow(
        /Cannot sort by/
      );
    });

    it("rejects a status outside the declared set", () => {
      expect(() => validators.validateListMilestones({ status: "__nope__" })).toThrow(
        /status must be one of/
      );
    });
  });

  describe("validateUpdateMilestone", () => {
    it("requires an identifier", () => {
      expect(() => validators.validateUpdateMilestone({ ...VALID })).toThrow(
        /milestoneId is required/
      );
    });

    it("rejects an empty change set", () => {
      expect(() =>
        validators.validateUpdateMilestone({ milestoneId: "id-1" })
      ).toThrow(/No updatable fields/);
    });
  });

  describe("validateArchiveMilestone", () => {
    it("requires a reason (§6.5)", () => {
      expect(() =>
        validators.validateArchiveMilestone({ milestoneId: "id-1" })
      ).toThrow(/reason is required/i);
    });

    it("accepts an identifier with a reason", () => {
      expect(
        validators.validateArchiveMilestone({ milestoneId: "id-1", reason: "  superseded  " })
      ).toEqual({ milestoneId: "id-1", reason: "superseded" });
    });
  });

  describe("validateCreateMilestones", () => {
    it("rejects an empty batch", () => {
      expect(() => validators.validateCreateMilestones({ items: [] })).toThrow(
        /non-empty array/
      );
    });

    it("rejects a batch over 100 items", () => {
      const items = Array.from({ length: 101 }, () => ({ ...VALID }));
      expect(() => validators.validateCreateMilestones({ items })).toThrow(/100 items/);
    });
  });
});
