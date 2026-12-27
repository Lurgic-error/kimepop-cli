/**
 * The runtime framework emitted into every generated project at src/core.
 *
 * Modules import from here rather than reaching into subfolders, so the
 * surface stays reviewable and the dependency direction in §3.3 holds.
 */
module.exports = {
  ...require("./builders"),
  ...require("./builders/errors"),
  ...require("./events"),
  ...require("./schemas"),
  ...require("./db"),
  configureFileResolver: require("./db/fieldPersistence").configureFileResolver,
  ...require("./logging"),
  ...require("./audit"),
  ...require("./utils/inflection"),
  ...require("./utils/actorSnapshot"),
  ...require("./utils/authorize"),
  ...require("./utils/policy"),
  ...require("./utils/controllerCallback"),
  ...require("./utils/actionSet"),
  ID: require("./utils/ID").ID,
  clock: require("./utils/clock"),
  cache: require("./utils/cache"),
  joinRelated: require("./db/relational").joinRelated,
  jobs: require("./jobs/workers"),
  locale: require("./utils/locale").locale,
};
