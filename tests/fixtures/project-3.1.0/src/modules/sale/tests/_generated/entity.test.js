/* kimepop:generated — do not edit.
   Derived from sale.spec.js. Re-run `kimepop generate` after changing it. */

const { makeSale } = require("../../entities");

const ACTOR = {
  userId: "u-10231",
  fullName: "Grace Mushi",
  email: "actor@example.org",
};

const VALID = {
  amount: 1,
  invoice: "Example invoice",
};

describe("makeSale — derived from sale.spec.js", () => {
  describe("construction", () => {
    it("builds a frozen entity from valid props", () => {
      const entity = makeSale({ ...VALID, createdBy: ACTOR });
      expect(Object.isFrozen(entity)).toBe(true);
      expect(entity.saleId).toEqual(expect.any(String));
      expect(entity.version).toBe(1);
      expect(entity.isArchived).toBe(false);
    });

    it("discards persistence bookkeeping fields", () => {
      const entity = makeSale({ ...VALID, _id: "abc", __v: 7, id: "xyz" });
      expect(entity.toObject()).not.toHaveProperty("_id");
      expect(entity.toObject()).not.toHaveProperty("__v");
      expect(entity.toObject()).not.toHaveProperty("id");
    });

  });

  describe("required fields", () => {
    it("rejects a missing amount", () => {
      const { amount, ...rest } = VALID;
      expect(() => makeSale(rest)).toThrow(/amount is required/);
    });
  });

  describe("field types", () => {
    it("rejects a amount of the wrong type", () => {
      expect(() =>
        makeSale({ ...VALID, amount: "not-a-number" })
      ).toThrow();
    });
  });

  describe("update", () => {
    it("requires an actor", () => {
      const entity = makeSale({ ...VALID });
      expect(() => entity.update({}, null)).toThrow(/Actor is required/);
    });

    it("bumps version and stamps the modifier", () => {
      const entity = makeSale({ ...VALID });
      const updated = entity.update({ invoice: "Example invoice" }, ACTOR);
      expect(updated.version).toBe(entity.version + 1);
      expect(updated.lastModifiedBy).toEqual(ACTOR);
    });

    it("does not mutate the original", () => {
      const entity = makeSale({ ...VALID });
      const before = entity.toObject();
      entity.update({}, ACTOR);
      expect(entity.toObject()).toEqual(before);
    });

    it("refuses to change the identifier or creation stamps", () => {
      const entity = makeSale({ ...VALID, createdBy: ACTOR });
      const updated = entity.update(
        { saleId: "hijacked", createdBy: { userId: "attacker" } },
        ACTOR
      );
      expect(updated.saleId).toBe(entity.saleId);
      expect(updated.createdBy).toEqual(ACTOR);
    });

    it("refuses to update an archived record", () => {
      const archived = makeSale({ ...VALID }).archive(ACTOR, "no longer in use");
      expect(() => makeSale(archived.toObject()).update({}, ACTOR)).toThrow(
        /archived/
      );
    });
  });

  describe("archive and restore", () => {
    it("requires a reason to archive", () => {
      expect(() => makeSale({ ...VALID }).archive(ACTOR)).toThrow(
        /reason is required/i
      );
    });

    it("sets the archive fields", () => {
      const archived = makeSale({ ...VALID }).archive(ACTOR, "superseded");
      expect(archived.isArchived).toBe(true);
      expect(archived.archivedBy).toEqual(ACTOR);
      expect(archived.archiveReason).toBe("superseded");
      expect(archived.archivedAt).toBeInstanceOf(Date);
    });

    it("refuses to archive twice", () => {
      const archived = makeSale({ ...VALID }).archive(ACTOR, "superseded");
      expect(() =>
        makeSale(archived.toObject()).archive(ACTOR, "again")
      ).toThrow(/already archived/);
    });

    it("clears the archive fields on restore", () => {
      const archived = makeSale({ ...VALID }).archive(ACTOR, "superseded");
      const restored = makeSale(archived.toObject()).restore(ACTOR);
      expect(restored.isArchived).toBe(false);
      expect(restored.archivedAt).toBeNull();
      expect(restored.archiveReason).toBeNull();
    });

    it("refuses to restore a record that is not archived", () => {
      expect(() => makeSale({ ...VALID }).restore(ACTOR)).toThrow(
        /not archived/
      );
    });
  });

});
