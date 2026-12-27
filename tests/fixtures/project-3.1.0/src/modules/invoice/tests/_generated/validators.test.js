/* kimepop:generated — do not edit.
   Derived from invoice.spec.js. Re-run `kimepop generate` after changing it. */

const validators = require("../../validators");

const VALID = {
  number: "Example number",
  total: 1,
  issuedOn: "2026-04-27T00:00:00.000Z",
  cancelReason: "Example cancelReason",
};

// What the validators return once coercion has run.
const COERCED = {
  number: "Example number",
  total: 1,
  issuedOn: new Date("2026-04-27T00:00:00.000Z"),
  cancelReason: "Example cancelReason",
};

describe("invoice request validators — derived from the spec", () => {
  describe("validateCreateInvoice", () => {
    it("accepts a complete payload and coerces it", () => {
      expect(validators.validateCreateInvoice({ ...VALID })).toMatchObject(COERCED);
    });

    it("drops unknown keys rather than trusting them", () => {
      const out = validators.validateCreateInvoice({ ...VALID, isArchived: true, version: 99 });
      expect(out).not.toHaveProperty("isArchived");
      expect(out).not.toHaveProperty("version");
    });

    it("rejects a payload missing number", () => {
      const { number, ...rest } = VALID;
      expect(() => validators.validateCreateInvoice(rest)).toThrow(/number/);
    });

    it("rejects a payload missing total", () => {
      const { total, ...rest } = VALID;
      expect(() => validators.validateCreateInvoice(rest)).toThrow(/total/);
    });
  });

  describe("validateListInvoices", () => {
    it("defaults page and limit", () => {
      expect(validators.validateListInvoices({})).toMatchObject({ page: 1, limit: 25 });
    });

    it("caps limit at 100 (§8.5)", () => {
      expect(validators.validateListInvoices({ limit: "5000" }).limit).toBe(100);
    });

    it("floors page at 1", () => {
      expect(validators.validateListInvoices({ page: "-3" }).page).toBe(1);
    });

    it("rejects sorting by an undeclared field", () => {
      expect(() => validators.validateListInvoices({ sort: "-__injected" })).toThrow(
        /Cannot sort by/
      );
    });

    it("rejects a status outside the declared set", () => {
      expect(() => validators.validateListInvoices({ status: "__nope__" })).toThrow(
        /status must be one of/
      );
    });
  });

  describe("validateUpdateInvoice", () => {
    it("requires an identifier", () => {
      expect(() => validators.validateUpdateInvoice({ ...VALID })).toThrow(
        /invoiceId is required/
      );
    });

    it("rejects an empty change set", () => {
      expect(() =>
        validators.validateUpdateInvoice({ invoiceId: "id-1" })
      ).toThrow(/No updatable fields/);
    });

    it("rejects status on the generic update", () => {
      expect(() => validators.validateUpdateInvoice({ invoiceId: "id-1", status: "draft" })).toThrow(/status cannot be changed here/);
    });

  });

  describe("validateChangeInvoiceStatus", () => {
    it("accepts an unmanaged status", () => {
      expect(
        validators.validateChangeInvoiceStatus({ invoiceId: "id-1", status: "draft" })
      ).toMatchObject({ invoiceId: "id-1", status: "draft" });
    });

  });

  describe("validateArchiveInvoice", () => {
    it("requires a reason (§6.5)", () => {
      expect(() =>
        validators.validateArchiveInvoice({ invoiceId: "id-1" })
      ).toThrow(/reason is required/i);
    });

    it("accepts an identifier with a reason", () => {
      expect(
        validators.validateArchiveInvoice({ invoiceId: "id-1", reason: "  superseded  " })
      ).toEqual({ invoiceId: "id-1", reason: "superseded" });
    });
  });

  describe("validateCreateInvoices", () => {
    it("rejects an empty batch", () => {
      expect(() => validators.validateCreateInvoices({ items: [] })).toThrow(
        /non-empty array/
      );
    });

    it("rejects a batch over 100 items", () => {
      const items = Array.from({ length: 101 }, () => ({ ...VALID }));
      expect(() => validators.validateCreateInvoices({ items })).toThrow(/100 items/);
    });
  });
});
