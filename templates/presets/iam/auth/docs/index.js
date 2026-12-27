/**
 * §22.1's recommended authored Swagger folder shape is `docs/<entity>.swagger.js`
 * plus `docs/index.js`. This file exists only to complete that shape.
 *
 * Nothing requires it at runtime: `swagger.config.js`'s `apis` glob
 * (`**\/*.swagger.js`) reads `./auth.swagger.js`'s `@swagger` comments
 * directly from its source, the same way it reads every generated module's
 * `_generated/<entity>.swagger.js` — neither is ever `require()`d for its
 * exports. This re-export exists purely so `require("./docs")` from
 * anywhere that wants "the auth module's Swagger annotations file" resolves
 * to something, not because anything in this codebase currently does that.
 */
module.exports = require("./auth.swagger");
