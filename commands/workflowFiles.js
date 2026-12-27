const fs = require("node:fs");
const { UserError } = require("../utils/project");
const { workspaceSummary } = require("../gui/project");
const workflowFiles = require("../gui/workflow-files");
const { inputs, publish } = require("./compilerFiles");

module.exports = async function run(kind, args) {
  const root = fs.realpathSync(process.cwd());
  const { revision } = workspaceSummary(root);
  const editor = kind === "editor";
  if (editor && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,122}\.html$/i.test(args[0]))
    throw new UserError("Choose a new .html filename in the service root.");
  const documents = editor ? [] : inputs(root, args);
  const result = await workflowFiles(
    { root, signal: new AbortController().signal },
    { kind, documents, revision },
  );
  if (kind === "validate") return console.log("valid workflow", result.name, result.version);
  const data = Buffer.from(result.bundle, "base64");
  if (!editor) {
    process.stdout.write(data);
    return;
  }
  publish(root, args[0], data);
};
