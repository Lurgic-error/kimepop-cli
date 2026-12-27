/* kimepop:generated — do not edit.
   Derived from project.spec.js. Re-run `kimepop generate` after changing it. */

const { makeProject } = require("../../entities");

const ACTOR = {
  userId: "u-10231",
  fullName: "Grace Mushi",
  email: "actor@example.org",
};

const VALID = {
  name: "Example name",
  client: "665f1c2e9a4b1c0012ab34cd",
  clientName: "Example clientName",
};

describe("makeProject — derived from project.spec.js", () => {
  describe("construction", () => {
    it("builds a frozen entity from valid props", () => {
      const entity = makeProject({ ...VALID, createdBy: ACTOR });
      expect(Object.isFrozen(entity)).toBe(true);
      expect(entity.projectId).toEqual(expect.any(String));
      expect(entity.version).toBe(1);
      expect(entity.isArchived).toBe(false);
    });

    it("discards persistence bookkeeping fields", () => {
      const entity = makeProject({ ...VALID, _id: "abc", __v: 7, id: "xyz" });
      expect(entity.toObject()).not.toHaveProperty("_id");
      expect(entity.toObject()).not.toHaveProperty("__v");
      expect(entity.toObject()).not.toHaveProperty("id");
    });

    it("defaults status to draft", () => {
      expect(makeProject({ ...VALID }).status).toBe("draft");
    });

    it("rejects a status outside the declared set", () => {
      expect(() => makeProject({ ...VALID, status: "__nope__" })).toThrow(
        /Invalid Project status/
      );
    });
  });

  describe("required fields", () => {
    it("rejects a missing name", () => {
      const { name, ...rest } = VALID;
      expect(() => makeProject(rest)).toThrow(/name is required/);
    });

    it("rejects a missing client", () => {
      const { client, ...rest } = VALID;
      expect(() => makeProject(rest)).toThrow(/client is required/);
    });
  });

  describe("field types", () => {
    it("rejects a client of the wrong type", () => {
      expect(() =>
        makeProject({ ...VALID, client: "nope" })
      ).toThrow();
    });
  });

  describe("update", () => {
    it("requires an actor", () => {
      const entity = makeProject({ ...VALID });
      expect(() => entity.update({}, null)).toThrow(/Actor is required/);
    });

    it("bumps version and stamps the modifier", () => {
      const entity = makeProject({ ...VALID });
      const updated = entity.update({ name: "Example name" }, ACTOR);
      expect(updated.version).toBe(entity.version + 1);
      expect(updated.lastModifiedBy).toEqual(ACTOR);
    });

    it("does not mutate the original", () => {
      const entity = makeProject({ ...VALID });
      const before = entity.toObject();
      entity.update({}, ACTOR);
      expect(entity.toObject()).toEqual(before);
    });

    it("refuses to change the identifier or creation stamps", () => {
      const entity = makeProject({ ...VALID, createdBy: ACTOR });
      const updated = entity.update(
        { projectId: "hijacked", createdBy: { userId: "attacker" } },
        ACTOR
      );
      expect(updated.projectId).toBe(entity.projectId);
      expect(updated.createdBy).toEqual(ACTOR);
    });

    it("refuses to update an archived record", () => {
      const archived = makeProject({ ...VALID }).archive(ACTOR, "no longer in use");
      expect(() => makeProject(archived.toObject()).update({}, ACTOR)).toThrow(
        /archived/
      );
    });
  });

  describe("archive and restore", () => {
    it("requires a reason to archive", () => {
      expect(() => makeProject({ ...VALID }).archive(ACTOR)).toThrow(
        /reason is required/i
      );
    });

    it("sets the archive fields", () => {
      const archived = makeProject({ ...VALID }).archive(ACTOR, "superseded");
      expect(archived.isArchived).toBe(true);
      expect(archived.archivedBy).toEqual(ACTOR);
      expect(archived.archiveReason).toBe("superseded");
      expect(archived.archivedAt).toBeInstanceOf(Date);
    });

    it("refuses to archive twice", () => {
      const archived = makeProject({ ...VALID }).archive(ACTOR, "superseded");
      expect(() =>
        makeProject(archived.toObject()).archive(ACTOR, "again")
      ).toThrow(/already archived/);
    });

    it("clears the archive fields on restore", () => {
      const archived = makeProject({ ...VALID }).archive(ACTOR, "superseded");
      const restored = makeProject(archived.toObject()).restore(ACTOR);
      expect(restored.isArchived).toBe(false);
      expect(restored.archivedAt).toBeNull();
      expect(restored.archiveReason).toBeNull();
    });

    it("refuses to restore a record that is not archived", () => {
      expect(() => makeProject({ ...VALID }).restore(ACTOR)).toThrow(
        /not archived/
      );
    });
  });

});
