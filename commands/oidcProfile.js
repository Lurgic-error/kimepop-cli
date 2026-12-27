// Local operators run this from the generated service directory. Never
// accept credentials in arguments, write the project tree, or launch a service.
const fs = require("node:fs");
const path = require("node:path");
const { UserError } = require("../utils/project");
const operator = require("../gui/oidc-access");

const template = {
  AUTH_MODE: "jwt",
  OIDC_DISCOVERY: "true",
  JWT_ISSUER: "",
  JWT_AUDIENCE: "",
  TENANT_ID: "",
  SERVICE_PURPOSE: "",
  KIMEPOP_OIDC_CLIENT_ID: "",
  KIMEPOP_OIDC_CLIENT_SECRET: "",
  KIMEPOP_OIDC_PERMISSIONS: "",
};

async function input() {
  if (process.stdin.isTTY)
    throw new UserError("Pipe the private JSON from a trusted source on standard input.");
  try {
    const chunks = [];
    let length = 0;
    for await (const chunk of process.stdin) {
      length += chunk.length;
      if (length > 65536) throw Error();
      chunks.push(chunk);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    // JSON parser diagnostics can contain parts of the input.
    throw new UserError("Supply one valid UTF-8 JSON object of at most 64 KiB on standard input.");
  }
}

function writeNew(file, data) {
  const bytes = Buffer.from(JSON.stringify(data) + "\n");
  if (bytes.length > 65536) throw new UserError("The profile including the service identity exceeds 64 KiB.");
  let privateDir;
  try {
    privateDir = fs.mkdtempSync(path.join(path.dirname(file), ".provision-"));
    const pending = path.join(privateDir, "profile");
    fs.writeFileSync(pending, bytes, { flag: "wx", mode: 0o600, flush: true });
    // A complete or competing file must never be overwritten, including
    // when two operators provision the same canonical path concurrently.
    fs.linkSync(pending, file);
  } catch (error) {
    if (error.code === "EEXIST")
      throw new UserError("A profile already exists for this service. Check it before rotating it.");
    throw new UserError(
      "Could not install the profile. Check the operator directory and filesystem support for hard links.",
    );
  } finally {
    if (privateDir) fs.rmSync(privateDir, { recursive: true, force: true });
  }
}

module.exports = async function oidcProfile(options) {
  if ([options.template, options.install, options.check].filter(Boolean).length !== 1)
    throw new UserError("Choose one of --template, --install or --check.");
  if (options.template) return console.log(JSON.stringify(template, null, 2));
  const root = fs.realpathSync(process.cwd());
  const directory = process.env.KIMEPOP_GUI_OIDC_DIR;
  let design, file;
  try {
    ({ design } = require("../gui/project").describeSource(root));
  } catch {
    throw new UserError("Run this command from the root of a generated service.");
  }
  const status = operator.supported(root, design);
  if (status === "conflict")
    throw new UserError("Use a dedicated Node.js or Go enterprise consumer without local IAM.");
  if (status !== "supported")
    throw new UserError("Review the managed verifier and upgrade this service before provisioning OIDC.");
  const checkAssignments = (environment) => {
    if (environment.KIMEPOP_OIDC_ASSIGNED_MODULES && operator.supported(root, design, true) !== "supported")
      throw new UserError("Review the generated record checks. Upgrade the runtime and regenerate before enabling assignments.");
  };
  try {
    file = operator.operatorFile(root, directory);
  } catch {
    throw new UserError("Set KIMEPOP_GUI_OIDC_DIR to an absolute, owner-only directory outside the service.");
  }
  if (options.check) {
    let profile;
    try {
      profile = operator.readProfile(root, design, directory);
    } catch {
      throw new UserError(
        "The private profile is invalid. Check its identity, permissions and provider settings.",
      );
    }
    if (!profile) throw new UserError("No OIDC profile is installed for this service.");
    checkAssignments(profile.data.environment);
    console.log(
      "The local profile is valid. Check permission review in Environment. The provider has not been contacted.",
    );
    return;
  }
  const environment = await input();
  const data = {
    root,
    name: design.name,
    runtime: design.runtime,
    database: design.runtime === "go" ? design.database : design.nodeDatabase,
    environment,
  };
  try {
    operator.validate(data, root, design);
  } catch {
    throw new UserError("Check the provider settings, certificate and permission list against --template.");
  }
  checkAssignments(environment);
  writeNew(file, data);
  console.log("Profile installed. Open Environment and review permissions before starting this service.");
};

// Operator-only primitives shared with the trusted project host. The
// console never accepts a provider URL, file path or credential as input.
module.exports.template = Object.freeze(template);
module.exports.writeNew = writeNew;
