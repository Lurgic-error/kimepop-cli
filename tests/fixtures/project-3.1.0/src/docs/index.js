const swaggerJSDoc = require("swagger-jsdoc");
const { swaggerConfig } = require("./swagger.config");

// Eagerly load schema/response annotation files so swagger-jsdoc
// picks them up via the `apis` glob.
require("./swagger.schemas");
require("./swagger.responses");

const swaggerSpec = swaggerJSDoc(swaggerConfig);

module.exports = { swaggerSpec };
