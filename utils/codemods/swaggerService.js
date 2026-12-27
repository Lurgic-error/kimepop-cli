const fs = require("node:fs");
const path = require("node:path");

const previousServer = '{ url: "http://localhost:3000", description: "Local dev" }';
const currentServer = '{ url: "/", description: "Current service" }';
const previousLoader = "const swaggerSpec = swaggerJSDoc(swaggerConfig);";
const currentLoader = 'const { configureOpenAPI } = require("../core/utils/openapi");\n' +
  "const swaggerSpec = configureOpenAPI(swaggerJSDoc(swaggerConfig));";

// Both files are authored after creation. Only migrate the exact original
// pair, including the generated title. A customized pair needs human review.
module.exports = {
  id: "swagger-current-service",
  description: "Run Swagger requests on this service and its active API prefix",
  phase: "code",
  targets({ project }) {
    return [
      ["swagger.config.js", previousServer, currentServer],
      ["index.js", previousLoader, currentLoader],
    ].map(([name, before, after]) => ({
      group: "swagger",
      anchor: true,
      file: path.join(project.srcDir, "docs", name),
      template: fs.readFileSync(path.join(__dirname, "../../templates/project/src/docs", name + ".ejs"), "utf8"),
      before,
      after,
    }));
  },
  isApplied(source, { after }) {
    return source.replaceAll("\r\n", "\n").includes(after);
  },
  apply(source, { template, before, after }) {
    const title = source.match(/title: "([a-zA-Z0-9_.-]+) API"/)?.[1] || "";
    const original = template.replace("<%= projectName %>", title).replace(after, before);
    if (source.replaceAll("\r\n", "\n").trim() !== original.trim()) return null;
    return source.replace(before, source.includes("\r\n") ? after.replaceAll("\n", "\r\n") : after);
  },
  manual() {
    return 'Check src/docs/swagger.config.js and src/docs/index.js. Use server URL "/" to stay on this service and wrap swaggerJSDoc(swaggerConfig) with configureOpenAPI from ../core/utils/openapi to honor API_PREFIX.';
  },
};
