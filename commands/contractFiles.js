const fs = require("node:fs");
const path = require("node:path");
const { UserError } = require("../utils/project");
const { workspaceSummary, checkedSnapshot } = require("../gui/project");
const { prepare } = require("../gui/contract-tools");
const { inputs, publish } = require("./compilerFiles");

module.exports = async function compile(kind, args) {
  const root = fs.realpathSync(process.cwd());
  const { revision, design } = workspaceSummary(root);
  const standalone = () =>
    !fs.existsSync(path.join(root, "service.json")) &&
    !require("../gui/service-workspace").membership(root, design);
  if (!design.modules.length || !standalone())
    throw new UserError("Open a standalone service with saved modules.");
  const zip = kind === "generate";
  if (zip && !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,122}\.zip$/i.test(args[1]))
    throw new UserError("Choose a new .zip filename in the service root.");
  const documents = inputs(root, zip ? args.slice(0, 1) : args);
  const cli = [process.env.KIMEPOP_GO || "kimepop-go"];
  const result = await prepare({ root, cli, revision }, { kind, documents });
  checkedSnapshot(root, revision);
  if (!standalone()) throw new UserError("The workspace changed. Reopen the service.");
  if (kind === "diff") {
    if (!result.compatible) throw new UserError("Incompatible " + result.unit + ".");
    return console.log("compatible", result.unit);
  }
  const data = Buffer.from(result.bundle, "base64");
  if (zip) publish(root, args[1], data);
  else process.stdout.write(data);
};
