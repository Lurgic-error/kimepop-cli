/**
 * Naming/inflection contract for the whole framework.
 *
 * Every generated file name, id field, event name and route path is derived
 * from one input string by `normalizeEntityName`. Because the result is
 * load-bearing, irregular and uncountable nouns are handled explicitly
 * rather than left to the regular -s/-es/-ies rules, and callers can
 * override the derived forms outright via `overrides`.
 */

/* ---------- irregular + uncountable dictionaries ---------- */

// singular -> plural. Applied on the final word only, case-insensitively.
const IRREGULAR_PLURALS = Object.freeze({
  person: "people",
  man: "men",
  woman: "women",
  child: "children",
  tooth: "teeth",
  foot: "feet",
  goose: "geese",
  mouse: "mice",
  louse: "lice",
  ox: "oxen",
  criterion: "criteria",
  phenomenon: "phenomena",
  datum: "data",
  medium: "media",
  memorandum: "memoranda",
  addendum: "addenda",
  curriculum: "curricula",
  index: "indices",
  appendix: "appendices",
  matrix: "matrices",
  vertex: "vertices",
  axis: "axes",
  analysis: "analyses",
  basis: "bases",
  crisis: "crises",
  diagnosis: "diagnoses",
  hypothesis: "hypotheses",
  parenthesis: "parentheses",
  synopsis: "synopses",
  thesis: "theses",
  status: "statuses",
  bonus: "bonuses",
  campus: "campuses",
  census: "censuses",
  focus: "foci",
  radius: "radii",
  alumnus: "alumni",
  syllabus: "syllabi",
  quiz: "quizzes",
  leaf: "leaves",
  life: "lives",
  knife: "knives",
  wife: "wives",
  shelf: "shelves",
  half: "halves",
  self: "selves",
  thief: "thieves",
  wolf: "wolves",
});

const IRREGULAR_SINGULARS = Object.freeze(
  Object.fromEntries(
    Object.entries(IRREGULAR_PLURALS).map(([s, p]) => [p, s])
  )
);

// Words that are identical in singular and plural, or that have no
// meaningful plural. Naive -s stripping mangles all of these.
const UNCOUNTABLE = new Set([
  "news",
  "series",
  "species",
  "staff",
  "equipment",
  "information",
  "evidence",
  "advice",
  "furniture",
  "luggage",
  "software",
  "hardware",
  "revenue",
  "cash",
  "feedback",
  "training",
  "research",
  "correspondence",
  "personnel",
  "aircraft",
  "fish",
  "sheep",
  "deer",
  "means",
  "metadata",
  "data",
  "media",
]);

/* ---------- word mechanics ---------- */

function splitWords(input = "") {
  return String(input)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2") // camelCase -> camel Case
    .replace(/[_\-\s]+/g, " ") // snake/kebab/space -> words
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

function capitalize(word = "") {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function pluralize(word = "") {
  const lower = String(word).toLowerCase();

  if (UNCOUNTABLE.has(lower)) return word;
  if (Object.hasOwn(IRREGULAR_PLURALS, lower)) return IRREGULAR_PLURALS[lower];
  // already an irregular plural — leave it alone
  if (Object.hasOwn(IRREGULAR_SINGULARS, lower)) return word;

  if (/[bcdfghjklmnpqrstvwxyz]y$/.test(lower)) {
    return word.slice(0, -1) + "ies";
  }
  if (/(s|x|z|ch|sh)$/.test(lower)) {
    return word + "es";
  }
  return word + "s";
}

function singularize(word = "") {
  const lower = String(word).toLowerCase();

  if (UNCOUNTABLE.has(lower)) return word;
  if (Object.hasOwn(IRREGULAR_SINGULARS, lower)) return IRREGULAR_SINGULARS[lower];
  // already an irregular singular — leave it alone
  if (Object.hasOwn(IRREGULAR_PLURALS, lower)) return word;

  if (/[^aeiou]ies$/.test(lower)) {
    return word.slice(0, -3) + "y";
  }
  if (/(sses|shes|ches|xes|zes)$/.test(lower)) {
    return word.slice(0, -2);
  }
  if (/[^s]ses$/.test(lower)) {
    // "statuses" is caught by the irregular table; this covers "houses"
    return word.slice(0, -1);
  }
  if (/ss$/.test(lower)) return word;
  if (/s$/.test(lower)) return word.slice(0, -1);

  return word;
}

/* ---------- the contract ---------- */

/**
 * @param {string} raw            entity name in any casing/plurality
 * @param {object} [overrides]    { singular, plural } in any casing — used
 *                                verbatim when the derived forms are wrong.
 *                                Exposed on the CLI as --singular/--plural.
 */
function normalizeEntityName(raw, overrides = {}) {
  const words = splitWords(raw);
  if (words.length === 0) {
    throw new Error(`Invalid entity name: "${raw}" is empty after splitting`);
  }

  let singularWords;

  if (overrides.singular) {
    singularWords = splitWords(overrides.singular);
  } else {
    const lastWord = words[words.length - 1];
    const candidateSingular = singularize(lastWord);
    const rebuiltPlural = pluralize(candidateSingular);

    // Input was plural if singularising then re-pluralising round-trips
    // back to what we were given.
    const wasPlural =
      rebuiltPlural.toLowerCase() === lastWord.toLowerCase() &&
      candidateSingular.toLowerCase() !== lastWord.toLowerCase();

    singularWords = wasPlural
      ? [...words.slice(0, -1), candidateSingular]
      : words;
  }

  const pluralWords = overrides.plural
    ? splitWords(overrides.plural)
    : [
        ...singularWords.slice(0, -1),
        pluralize(singularWords[singularWords.length - 1]),
      ];

  const singular = singularWords.map(capitalize).join("");
  const plural = pluralWords.map(capitalize).join("");

  const camelSingular =
    singularWords[0].toLowerCase() +
    singularWords.slice(1).map(capitalize).join("");
  const camelPlural =
    pluralWords[0].toLowerCase() + pluralWords.slice(1).map(capitalize).join("");

  const idField = `${camelSingular}Id`;
  const entityPrefix = singularWords.join("_").toUpperCase();

  return {
    raw,
    singular, // Asset
    plural, // Assets
    camelSingular, // asset
    camelPlural, // assets
    camel: camelSingular, // legacy alias
    kebabPlural: pluralWords.join("-"), // assets / payment-requests
    idField, // assetId
    eventPrefix: entityPrefix, // ASSET  (domain is prepended by makeEventName)
    entityName: camelSingular,
    modelName: `${camelSingular}Model`,
    serviceName: `${camelSingular}Services`,
    controllerName: `${camelSingular}Controllers`,
    routeName: `${camelSingular}Routes`,
    handlerName: `${camelSingular}Handlers`,
  };
}

module.exports = {
  normalizeEntityName,
  capitalize,
  pluralize,
  singularize,
  IRREGULAR_PLURALS,
  UNCOUNTABLE,
};
