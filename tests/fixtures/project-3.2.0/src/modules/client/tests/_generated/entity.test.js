/* kimepop:generated — do not edit.
   Derived from client.spec.js. Re-run `kimepop generate` after changing it. */

const { makeClient } = require("../../entities");

const ACTOR = {
  userId: "u-10231",
  fullName: "Grace Mushi",
  email: "actor@example.org",
};

const VALID = {
  name: "Example name",
  status2: "Example status2",
};

describe("makeClient — derived from client.spec.js", () => {
  describe("construction", () => {
    it("builds a frozen entity from valid props", () => {
      const entity = makeClient({ ...VALID, createdBy: ACTOR });
      expect(Object.isFrozen(entity)).toBe(true);
      expect(entity.clientId).toEqual(expect.any(String));
      expect(entity.version).toBe(1);
      expect(entity.isArchived).toBe(false);
    });

    it("discards persistence bookkeeping fields", () => {
      const entity = makeClient({ ...VALID, _id: "abc", __v: 7, id: "xyz" });
      expect(entity.toObject()).not.toHaveProperty("_id");
      expect(entity.toObject()).not.toHaveProperty("__v");
      expect(entity.toObject()).not.toHaveProperty("id");
    });

    it("defaults status to active", () => {
      expect(makeClient({ ...VALID }).status).toBe("active");
    });

    it("rejects a status outside the declared set", () => {
      expect(() => makeClient({ ...VALID, status: "__nope__" })).toThrow(
        /Invalid Client status/
      );
    });
  });

  describe("required fields", () => {
    it("rejects a missing name", () => {
      const { name, ...rest } = VALID;
      expect(() => makeClient(rest)).toThrow(/name is required/);
    });
  });


  describe("update", () => {
    it("requires an actor", () => {
      const entity = makeClient({ ...VALID });
      expect(() => entity.update({}, null)).toThrow(/Actor is required/);
    });

    it("bumps version and stamps the modifier", () => {
      const entity = makeClient({ ...VALID });
      const updated = entity.update({ name: "Example name" }, ACTOR);
      expect(updated.version).toBe(entity.version + 1);
      expect(updated.lastModifiedBy).toEqual(ACTOR);
    });

    it("does not mutate the original", () => {
      const entity = makeClient({ ...VALID });
      const before = entity.toObject();
      entity.update({}, ACTOR);
      expect(entity.toObject()).toEqual(before);
    });

    it("refuses to change the identifier or creation stamps", () => {
      const entity = makeClient({ ...VALID, createdBy: ACTOR });
      const updated = entity.update(
        { clientId: "hijacked", createdBy: { userId: "attacker" } },
        ACTOR
      );
      expect(updated.clientId).toBe(entity.clientId);
      expect(updated.createdBy).toEqual(ACTOR);
    });

    it("refuses to update an archived record", () => {
      const archived = makeClient({ ...VALID }).archive(ACTOR, "no longer in use");
      expect(() => makeClient(archived.toObject()).update({}, ACTOR)).toThrow(
        /archived/
      );
    });
  });

  describe("archive and restore", () => {
    it("requires a reason to archive", () => {
      expect(() => makeClient({ ...VALID }).archive(ACTOR)).toThrow(
        /reason is required/i
      );
    });

    it("sets the archive fields", () => {
      const archived = makeClient({ ...VALID }).archive(ACTOR, "superseded");
      expect(archived.isArchived).toBe(true);
      expect(archived.archivedBy).toEqual(ACTOR);
      expect(archived.archiveReason).toBe("superseded");
      expect(archived.archivedAt).toBeInstanceOf(Date);
    });

    it("refuses to archive twice", () => {
      const archived = makeClient({ ...VALID }).archive(ACTOR, "superseded");
      expect(() =>
        makeClient(archived.toObject()).archive(ACTOR, "again")
      ).toThrow(/already archived/);
    });

    it("clears the archive fields on restore", () => {
      const archived = makeClient({ ...VALID }).archive(ACTOR, "superseded");
      const restored = makeClient(archived.toObject()).restore(ACTOR);
      expect(restored.isArchived).toBe(false);
      expect(restored.archivedAt).toBeNull();
      expect(restored.archiveReason).toBeNull();
    });

    it("refuses to restore a record that is not archived", () => {
      expect(() => makeClient({ ...VALID }).restore(ACTOR)).toThrow(
        /not archived/
      );
    });
  });

});
