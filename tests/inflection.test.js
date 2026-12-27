const test = require("node:test");
const assert = require("node:assert/strict");

const {
  normalizeEntityName,
  pluralize,
  singularize,
} = require("../templates/core/utils/inflection");

test("regular nouns round-trip", () => {
  for (const [singular, plural] of [
    ["asset", "assets"],
    ["box", "boxes"],
    ["company", "companies"],
    ["process", "processes"],
    ["invoice", "invoices"],
  ]) {
    assert.equal(pluralize(singular), plural, `pluralize(${singular})`);
    assert.equal(singularize(plural), singular, `singularize(${plural})`);
  }
});

test("irregular enterprise nouns are not mangled", () => {
  // Every one of these produced a broken module before the dictionary existed.
  const cases = [
    ["status", "Status", "Statuses"],
    ["statuses", "Status", "Statuses"],
    ["analysis", "Analysis", "Analyses"],
    ["analyses", "Analysis", "Analyses"],
    ["criteria", "Criterion", "Criteria"],
    ["people", "Person", "People"],
    ["children", "Child", "Children"],
    ["indices", "Index", "Indices"],
  ];
  for (const [input, singular, plural] of cases) {
    const naming = normalizeEntityName(input);
    assert.equal(naming.singular, singular, `${input} -> singular`);
    assert.equal(naming.plural, plural, `${input} -> plural`);
  }
});

test("uncountable nouns stay put", () => {
  for (const word of ["news", "staff", "series", "equipment", "data"]) {
    const naming = normalizeEntityName(word);
    assert.equal(naming.singular, naming.plural, `${word} should not inflect`);
  }
});

test("multi-word names split on case, underscore and dash", () => {
  for (const input of ["paymentRequest", "payment_request", "payment-request"]) {
    const naming = normalizeEntityName(input);
    assert.equal(naming.singular, "PaymentRequest");
    assert.equal(naming.plural, "PaymentRequests");
    assert.equal(naming.camelSingular, "paymentRequest");
    assert.equal(naming.idField, "paymentRequestId");
    assert.equal(naming.eventPrefix, "PAYMENT_REQUEST");
    assert.equal(naming.kebabPlural, "payment-requests");
  }
});

test("overrides win over the derived forms", () => {
  const naming = normalizeEntityName("news", {
    singular: "newsItem",
    plural: "newsItems",
  });
  assert.equal(naming.singular, "NewsItem");
  assert.equal(naming.plural, "NewsItems");
  assert.equal(naming.idField, "newsItemId");
});

test("an empty name is rejected rather than silently accepted", () => {
  assert.throws(() => normalizeEntityName("   "), /Invalid entity name/);
});
