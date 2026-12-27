/* kimepop:generated — do not edit.
   Derived from task.spec.js. Re-run `kimepop generate` after changing it. */

const { makeTask } = require("../../entities");

const ACTOR = {
  userId: "u-10231",
  fullName: "Grace Mushi",
  email: "actor@example.org",
};

const VALID = {
  title: "Example title",
  project: "Example project",
  milestone: "Example milestone",
};

describe("makeTask — derived from task.spec.js", () => {
  describe("construction", () => {
    it("builds a frozen entity from valid props", () => {
      const entity = makeTask({ ...VALID, createdBy: ACTOR });
      expect(Object.isFrozen(entity)).toBe(true);
      expect(entity.taskId).toEqual(expect.any(String));
      expect(entity.version).toBe(1);
      expect(entity.isArchived).toBe(false);
    });

    it("discards persistence bookkeeping fields", () => {
      const entity = makeTask({ ...VALID, _id: "abc", __v: 7, id: "xyz" });
      expect(entity.toObject()).not.toHaveProperty("_id");
      expect(entity.toObject()).not.toHaveProperty("__v");
      expect(entity.toObject()).not.toHaveProperty("id");
    });

  });

  describe("required fields", () => {
    it("rejects a missing title", () => {
      const { title, ...rest } = VALID;
      expect(() => makeTask(rest)).toThrow(/title is required/);
    });

    it("rejects a missing project", () => {
      const { project, ...rest } = VALID;
      expect(() => makeTask(rest)).toThrow(/project is required/);
    });
  });


  describe("update", () => {
    it("requires an actor", () => {
      const entity = makeTask({ ...VALID });
      expect(() => entity.update({}, null)).toThrow(/Actor is required/);
    });

    it("bumps version and stamps the modifier", () => {
      const entity = makeTask({ ...VALID });
      const updated = entity.update({ title: "Example title" }, ACTOR);
      expect(updated.version).toBe(entity.version + 1);
      expect(updated.lastModifiedBy).toEqual(ACTOR);
    });

    it("does not mutate the original", () => {
      const entity = makeTask({ ...VALID });
      const before = entity.toObject();
      entity.update({}, ACTOR);
      expect(entity.toObject()).toEqual(before);
    });

    it("refuses to change the identifier or creation stamps", () => {
      const entity = makeTask({ ...VALID, createdBy: ACTOR });
      const updated = entity.update(
        { taskId: "hijacked", createdBy: { userId: "attacker" } },
        ACTOR
      );
      expect(updated.taskId).toBe(entity.taskId);
      expect(updated.createdBy).toEqual(ACTOR);
    });

    it("refuses to update an archived record", () => {
      const archived = makeTask({ ...VALID }).archive(ACTOR, "no longer in use");
      expect(() => makeTask(archived.toObject()).update({}, ACTOR)).toThrow(
        /archived/
      );
    });
  });

  describe("archive and restore", () => {
    it("requires a reason to archive", () => {
      expect(() => makeTask({ ...VALID }).archive(ACTOR)).toThrow(
        /reason is required/i
      );
    });

    it("sets the archive fields", () => {
      const archived = makeTask({ ...VALID }).archive(ACTOR, "superseded");
      expect(archived.isArchived).toBe(true);
      expect(archived.archivedBy).toEqual(ACTOR);
      expect(archived.archiveReason).toBe("superseded");
      expect(archived.archivedAt).toBeInstanceOf(Date);
    });

    it("refuses to archive twice", () => {
      const archived = makeTask({ ...VALID }).archive(ACTOR, "superseded");
      expect(() =>
        makeTask(archived.toObject()).archive(ACTOR, "again")
      ).toThrow(/already archived/);
    });

    it("clears the archive fields on restore", () => {
      const archived = makeTask({ ...VALID }).archive(ACTOR, "superseded");
      const restored = makeTask(archived.toObject()).restore(ACTOR);
      expect(restored.isArchived).toBe(false);
      expect(restored.archivedAt).toBeNull();
      expect(restored.archiveReason).toBeNull();
    });

    it("refuses to restore a record that is not archived", () => {
      expect(() => makeTask({ ...VALID }).restore(ACTOR)).toThrow(
        /not archived/
      );
    });
  });

});
