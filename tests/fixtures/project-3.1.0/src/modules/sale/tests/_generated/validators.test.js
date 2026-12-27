/* kimepop:generated — do not edit.
   Derived from sale.spec.js. Re-run `kimepop generate` after changing it. */

const validators = require("../../validators");

const VALID = {
  amount: 1,
  invoice: "Example invoice",
};

// What the validators return once coercion has run.
const COERCED = {
  amount: 1,
  invoice: "Example invoice",
};

describe("sale request validators — derived from the spec", () => {
  describe("validateCreateSale", () => {
    it("accepts a complete payload and coerces it", () => {
      expect(validators.validateCreateSale({ ...VALID })).toMatchObject(COERCED);
    });

    it("drops unknown keys rather than trusting them", () => {
      const out = validators.validateCreateSale({ ...VALID, isArchived: true, version: 99 });
      expect(out).not.toHaveProperty("isArchived");
      expect(out).not.toHaveProperty("version");
    });

    it("rejects a payload missing amount", () => {
      const { amount, ...rest } = VALID;
      expect(() => validators.validateCreateSale(rest)).toThrow(/amount/);
    });
  });

  describe("validateListSales", () => {
    it("defaults page and limit", () => {
      expect(validators.validateListSales({})).toMatchObject({ page: 1, limit: 25 });
    });

    it("caps limit at 100 (§8.5)", () => {
      expect(validators.validateListSales({ limit: "5000" }).limit).toBe(100);
    });

    it("floors page at 1", () => {
      expect(validators.validateListSales({ page: "-3" }).page).toBe(1);
    });

    it("rejects sorting by an undeclared field", () => {
      expect(() => validators.validateListSales({ sort: "-__injected" })).toThrow(
        /Cannot sort by/
      );
    });

  });

  describe("validateUpdateSale", () => {
    it("requires an identifier", () => {
      expect(() => validators.validateUpdateSale({ ...VALID })).toThrow(
        /saleId is required/
      );
    });

    it("rejects an empty change set", () => {
      expect(() =>
        validators.validateUpdateSale({ saleId: "id-1" })
      ).toThrow(/No updatable fields/);
    });


  });

  describe("validateArchiveSale", () => {
    it("requires a reason (§6.5)", () => {
      expect(() =>
        validators.validateArchiveSale({ saleId: "id-1" })
      ).toThrow(/reason is required/i);
    });

    it("accepts an identifier with a reason", () => {
      expect(
        validators.validateArchiveSale({ saleId: "id-1", reason: "  superseded  " })
      ).toEqual({ saleId: "id-1", reason: "superseded" });
    });
  });

  describe("validateCreateSales", () => {
    it("rejects an empty batch", () => {
      expect(() => validators.validateCreateSales({ items: [] })).toThrow(
        /non-empty array/
      );
    });

    it("rejects a batch over 100 items", () => {
      const items = Array.from({ length: 101 }, () => ({ ...VALID }));
      expect(() => validators.validateCreateSales({ items })).toThrow(/100 items/);
    });
  });
});
