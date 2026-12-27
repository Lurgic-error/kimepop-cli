/**
 * routes-entity-name (code phase)
 *
 * kimepop 3.0.0's routes file passed no entityName to buildMakeRoutes, which
 * then guessed the entity's names from the controller keys. 3.1.0 routes by
 * exact controller name, so the names matter; the module template now passes
 * `entityName: "<Singular>"` and `entityPlural: "<Plural>"` — the plural
 * explicitly, because inflection cannot recover a plural the spec overrode
 * and a hand-written list key must never be mistaken for it. This inserts
 * both where 3.0.0 wrote the idField, exactly as the template does, or adds
 * entityPlural beside an entityName that is already there.
 */

const { replaceSnippet } = require("./engine");
const { namesOf, fileTarget, existing } = require("./shared");

function lines(module) {
  const { S, P } = namesOf(module);
  return { idLine: `idField: "${module.naming.idField}",`, name: `entityName: "${S}",`, plural: `entityPlural: "${P}",` };
}

module.exports = {
  id: "routes-entity-name",
  description: "Pass entityName and entityPlural to buildMakeRoutes in each module's routes file",
  phase: "code",

  targets(ctx) {
    return existing(ctx.modules.map((m) => fileTarget(m, "routes", `${m.naming.camelSingular}Routes.js`)));
  },

  isApplied(source) {
    return /\bentityName\s*:/.test(source) && /\bentityPlural\s*:/.test(source);
  },

  apply(source, { module }) {
    const { idLine, name, plural } = lines(module);
    if (/\bentityName\s*:/.test(source)) {
      return replaceSnippet(source, name, `${name}\n    ${plural}`);
    }
    return replaceSnippet(
      source,
      `${idLine}
    policies: { permissions },`,
      `${idLine}
    ${name}
    ${plural}
    policies: { permissions },`
    );
  },

  manual({ module }) {
    const { name, plural } = lines(module);
    return (
      `In src/modules/${module.name}/routes/${module.naming.camelSingular}Routes.js, pass the entity's names ` +
      `to buildMakeRoutes, next to idField:\n    ${name}\n    ${plural}\n` +
      `buildMakeRoutes routes controllers by exact name (find${namesOf(module).S}, list${namesOf(module).P}, ...), ` +
      `and these are how it knows the singular and the plural.`
    );
  },
};
