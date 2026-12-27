/* kimepop:generated — do not edit.
   Derived from invoice.spec.js. Re-run `kimepop generate` after changing it. */

const { makeInvoice } = require("../../entities");

const ACTOR = {
  userId: "u-10231",
  fullName: "Grace Mushi",
  email: "actor@example.org",
};

const VALID = {
  number: "Example number",
  total: 1,
  issuedOn: "2026-04-27T00:00:00.000Z",
  cancelReason: "Example cancelReason",
};

describe("makeInvoice — derived from invoice.spec.js", () => {
  describe("construction", () => {
    it("builds a frozen entity from valid props", () => {
      const entity = makeInvoice({ ...VALID, createdBy: ACTOR });
      expect(Object.isFrozen(entity)).toBe(true);
      expect(entity.invoiceId).toEqual(expect.any(String));
      expect(entity.version).toBe(1);
      expect(entity.isArchived).toBe(false);
    });

    it("discards persistence bookkeeping fields", () => {
      const entity = makeInvoice({ ...VALID, _id: "abc", __v: 7, id: "xyz" });
      expect(entity.toObject()).not.toHaveProperty("_id");
      expect(entity.toObject()).not.toHaveProperty("__v");
      expect(entity.toObject()).not.toHaveProperty("id");
    });

    it("defaults status to draft", () => {
      expect(makeInvoice({ ...VALID }).status).toBe("draft");
    });

    it("rejects a status outside the declared set", () => {
      expect(() => makeInvoice({ ...VALID, status: "__nope__" })).toThrow(
        /Invalid Invoice status/
      );
    });
  });

  describe("required fields", () => {
    it("rejects a missing number", () => {
      const { number, ...rest } = VALID;
      expect(() => makeInvoice(rest)).toThrow(/number is required/);
    });

    it("rejects a missing total", () => {
      const { total, ...rest } = VALID;
      expect(() => makeInvoice(rest)).toThrow(/total is required/);
    });
  });

  describe("field types", () => {
    it("rejects a total of the wrong type", () => {
      expect(() =>
        makeInvoice({ ...VALID, total: "not-a-number" })
      ).toThrow();
    });

    it("rejects a issuedOn of the wrong type", () => {
      expect(() =>
        makeInvoice({ ...VALID, issuedOn: "not-a-date" })
      ).toThrow();
    });
  });

  describe("update", () => {
    it("requires an actor", () => {
      const entity = makeInvoice({ ...VALID });
      expect(() => entity.update({}, null)).toThrow(/Actor is required/);
    });

    it("bumps version and stamps the modifier", () => {
      const entity = makeInvoice({ ...VALID });
      const updated = entity.update({ number: "Example number" }, ACTOR);
      expect(updated.version).toBe(entity.version + 1);
      expect(updated.lastModifiedBy).toEqual(ACTOR);
    });

    it("does not mutate the original", () => {
      const entity = makeInvoice({ ...VALID });
      const before = entity.toObject();
      entity.update({}, ACTOR);
      expect(entity.toObject()).toEqual(before);
    });

    it("refuses to change the identifier or creation stamps", () => {
      const entity = makeInvoice({ ...VALID, createdBy: ACTOR });
      const updated = entity.update(
        { invoiceId: "hijacked", createdBy: { userId: "attacker" } },
        ACTOR
      );
      expect(updated.invoiceId).toBe(entity.invoiceId);
      expect(updated.createdBy).toEqual(ACTOR);
    });

    it("refuses to update an archived record", () => {
      const archived = makeInvoice({ ...VALID }).archive(ACTOR, "no longer in use");
      expect(() => makeInvoice(archived.toObject()).update({}, ACTOR)).toThrow(
        /archived/
      );
    });
  });

  describe("archive and restore", () => {
    it("requires a reason to archive", () => {
      expect(() => makeInvoice({ ...VALID }).archive(ACTOR)).toThrow(
        /reason is required/i
      );
    });

    it("sets the archive fields", () => {
      const archived = makeInvoice({ ...VALID }).archive(ACTOR, "superseded");
      expect(archived.isArchived).toBe(true);
      expect(archived.archivedBy).toEqual(ACTOR);
      expect(archived.archiveReason).toBe("superseded");
      expect(archived.archivedAt).toBeInstanceOf(Date);
    });

    it("refuses to archive twice", () => {
      const archived = makeInvoice({ ...VALID }).archive(ACTOR, "superseded");
      expect(() =>
        makeInvoice(archived.toObject()).archive(ACTOR, "again")
      ).toThrow(/already archived/);
    });

    it("clears the archive fields on restore", () => {
      const archived = makeInvoice({ ...VALID }).archive(ACTOR, "superseded");
      const restored = makeInvoice(archived.toObject()).restore(ACTOR);
      expect(restored.isArchived).toBe(false);
      expect(restored.archivedAt).toBeNull();
      expect(restored.archiveReason).toBeNull();
    });

    it("refuses to restore a record that is not archived", () => {
      expect(() => makeInvoice({ ...VALID }).restore(ACTOR)).toThrow(
        /not archived/
      );
    });
  });

});
