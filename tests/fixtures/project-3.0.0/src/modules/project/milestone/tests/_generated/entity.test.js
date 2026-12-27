/* kimepop:generated — do not edit.
   Derived from milestone.spec.js. Re-run `kimepop generate` after changing it. */

const { makeMilestone } = require("../../entities");

const ACTOR = {
  userId: "u-10231",
  fullName: "Grace Mushi",
  email: "actor@example.org",
};

const VALID = {
  title: "Example title",
  amount: 1,
};

describe("makeMilestone — derived from milestone.spec.js", () => {
  describe("construction", () => {
    it("builds a frozen entity from valid props", () => {
      const entity = makeMilestone({ ...VALID, createdBy: ACTOR });
      expect(Object.isFrozen(entity)).toBe(true);
      expect(entity.milestoneId).toEqual(expect.any(String));
      expect(entity.version).toBe(1);
      expect(entity.isArchived).toBe(false);
    });

    it("discards persistence bookkeeping fields", () => {
      const entity = makeMilestone({ ...VALID, _id: "abc", __v: 7, id: "xyz" });
      expect(entity.toObject()).not.toHaveProperty("_id");
      expect(entity.toObject()).not.toHaveProperty("__v");
      expect(entity.toObject()).not.toHaveProperty("id");
    });

    it("defaults status to planned", () => {
      expect(makeMilestone({ ...VALID }).status).toBe("planned");
    });

    it("rejects a status outside the declared set", () => {
      expect(() => makeMilestone({ ...VALID, status: "__nope__" })).toThrow(
        /Invalid Milestone status/
      );
    });
  });

  describe("required fields", () => {
    it("rejects a missing title", () => {
      const { title, ...rest } = VALID;
      expect(() => makeMilestone(rest)).toThrow(/title is required/);
    });
  });

  describe("field types", () => {
    it("rejects a amount of the wrong type", () => {
      expect(() =>
        makeMilestone({ ...VALID, amount: "not-a-number" })
      ).toThrow();
    });
  });

  describe("update", () => {
    it("requires an actor", () => {
      const entity = makeMilestone({ ...VALID });
      expect(() => entity.update({}, null)).toThrow(/Actor is required/);
    });

    it("bumps version and stamps the modifier", () => {
      const entity = makeMilestone({ ...VALID });
      const updated = entity.update({ title: "Example title" }, ACTOR);
      expect(updated.version).toBe(entity.version + 1);
      expect(updated.lastModifiedBy).toEqual(ACTOR);
    });

    it("does not mutate the original", () => {
      const entity = makeMilestone({ ...VALID });
      const before = entity.toObject();
      entity.update({}, ACTOR);
      expect(entity.toObject()).toEqual(before);
    });

    it("refuses to change the identifier or creation stamps", () => {
      const entity = makeMilestone({ ...VALID, createdBy: ACTOR });
      const updated = entity.update(
        { milestoneId: "hijacked", createdBy: { userId: "attacker" } },
        ACTOR
      );
      expect(updated.milestoneId).toBe(entity.milestoneId);
      expect(updated.createdBy).toEqual(ACTOR);
    });

    it("refuses to update an archived record", () => {
      const archived = makeMilestone({ ...VALID }).archive(ACTOR, "no longer in use");
      expect(() => makeMilestone(archived.toObject()).update({}, ACTOR)).toThrow(
        /archived/
      );
    });
  });

  describe("archive and restore", () => {
    it("requires a reason to archive", () => {
      expect(() => makeMilestone({ ...VALID }).archive(ACTOR)).toThrow(
        /reason is required/i
      );
    });

    it("sets the archive fields", () => {
      const archived = makeMilestone({ ...VALID }).archive(ACTOR, "superseded");
      expect(archived.isArchived).toBe(true);
      expect(archived.archivedBy).toEqual(ACTOR);
      expect(archived.archiveReason).toBe("superseded");
      expect(archived.archivedAt).toBeInstanceOf(Date);
    });

    it("refuses to archive twice", () => {
      const archived = makeMilestone({ ...VALID }).archive(ACTOR, "superseded");
      expect(() =>
        makeMilestone(archived.toObject()).archive(ACTOR, "again")
      ).toThrow(/already archived/);
    });

    it("clears the archive fields on restore", () => {
      const archived = makeMilestone({ ...VALID }).archive(ACTOR, "superseded");
      const restored = makeMilestone(archived.toObject()).restore(ACTOR);
      expect(restored.isArchived).toBe(false);
      expect(restored.archivedAt).toBeNull();
      expect(restored.archiveReason).toBeNull();
    });

    it("refuses to restore a record that is not archived", () => {
      expect(() => makeMilestone({ ...VALID }).restore(ACTOR)).toThrow(
        /not archived/
      );
    });
  });

});
