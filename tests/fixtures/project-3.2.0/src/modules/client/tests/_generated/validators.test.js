/* kimepop:generated — do not edit.
   Derived from client.spec.js. Re-run `kimepop generate` after changing it. */

const validators = require("../../validators");

const VALID = {
  name: "Example name",
  status2: "Example status2",
};

// What the validators return once coercion has run.
const COERCED = {
  name: "Example name",
  status2: "Example status2",
};

describe("client request validators — derived from the spec", () => {
  describe("validateCreateClient", () => {
    it("accepts a complete payload and coerces it", () => {
      expect(validators.validateCreateClient({ ...VALID })).toMatchObject(COERCED);
    });

    it("drops unknown keys rather than trusting them", () => {
      const out = validators.validateCreateClient({ ...VALID, isArchived: true, version: 99 });
      expect(out).not.toHaveProperty("isArchived");
      expect(out).not.toHaveProperty("version");
    });

    it("rejects a payload missing name", () => {
      const { name, ...rest } = VALID;
      expect(() => validators.validateCreateClient(rest)).toThrow(/name/);
    });
  });

  describe("validateListClients", () => {
    it("defaults page and limit", () => {
      expect(validators.validateListClients({})).toMatchObject({ page: 1, limit: 25 });
    });

    it("caps limit at 100 (§8.5)", () => {
      expect(validators.validateListClients({ limit: "5000" }).limit).toBe(100);
    });

    it("floors page at 1", () => {
      expect(validators.validateListClients({ page: "-3" }).page).toBe(1);
    });

    it("rejects sorting by an undeclared field", () => {
      expect(() => validators.validateListClients({ sort: "-__injected" })).toThrow(
        /Cannot sort by/
      );
    });

    it("rejects a status outside the declared set", () => {
      expect(() => validators.validateListClients({ status: "__nope__" })).toThrow(
        /status must be one of/
      );
    });
  });

  describe("validateUpdateClient", () => {
    it("requires an identifier", () => {
      expect(() => validators.validateUpdateClient({ ...VALID })).toThrow(
        /clientId is required/
      );
    });

    it("rejects an empty change set", () => {
      expect(() =>
        validators.validateUpdateClient({ clientId: "id-1" })
      ).toThrow(/No updatable fields/);
    });

    it("rejects status on the generic update", () => {
      expect(() => validators.validateUpdateClient({ clientId: "id-1", status: "active" })).toThrow(/status cannot be changed here/);
    });

  });

  describe("validateChangeClientStatus", () => {
    it("accepts an unmanaged status", () => {
      expect(
        validators.validateChangeClientStatus({ clientId: "id-1", status: "active" })
      ).toMatchObject({ clientId: "id-1", status: "active" });
    });

  });

  describe("validateArchiveClient", () => {
    it("requires a reason (§6.5)", () => {
      expect(() =>
        validators.validateArchiveClient({ clientId: "id-1" })
      ).toThrow(/reason is required/i);
    });

    it("accepts an identifier with a reason", () => {
      expect(
        validators.validateArchiveClient({ clientId: "id-1", reason: "  superseded  " })
      ).toEqual({ clientId: "id-1", reason: "superseded" });
    });
  });

  describe("validateCreateClients", () => {
    it("rejects an empty batch", () => {
      expect(() => validators.validateCreateClients({ items: [] })).toThrow(
        /non-empty array/
      );
    });

    it("rejects a batch over 100 items", () => {
      const items = Array.from({ length: 101 }, () => ({ ...VALID }));
      expect(() => validators.validateCreateClients({ items })).toThrow(/100 items/);
    });
  });
});
