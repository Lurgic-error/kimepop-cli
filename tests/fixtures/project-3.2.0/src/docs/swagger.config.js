const path = require("path");

const swaggerConfig = {
  definition: {
    openapi: "3.0.3",
    info: {
      title: "project-3.2.0 API",
      version: "0.1.0",
      description: "Auto-generated OpenAPI spec assembled from per-module @swagger annotations.",
    },
    servers: [
      { url: "http://localhost:3000", description: "Local dev" },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
      },
    },
  },
  apis: [
    path.join(__dirname, "..", "**", "*.swagger.js"),
    path.join(__dirname, "swagger.schemas.js"),
    path.join(__dirname, "swagger.responses.js"),
  ],
};

module.exports = { swaggerConfig };
