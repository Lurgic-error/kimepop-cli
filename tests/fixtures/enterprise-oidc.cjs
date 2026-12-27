// Local HTTPS issuer and mutual TLS API use separate, ephemeral test roots.
// No trust store changes, network dependencies or credentials on the command line.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { issuer } = require("./oidc-issuer.cjs");
const provision = require("./oidc-profile.cjs");

function authority(dir, stem) {
  const run = (...args) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" });
  const cert = path.join(dir, stem + ".crt");
  const key = path.join(dir, stem + ".key");
  const config = path.join(dir, stem + ".cnf");
  fs.writeFileSync(
    config,
    [
      "[req]",
      "prompt=no",
      "distinguished_name=dn",
      "x509_extensions=authority",
      "[dn]",
      "CN=Test " + stem,
      "[authority]",
      "basicConstraints=critical,CA:TRUE,pathlen:0",
      "keyUsage=critical,keyCertSign,cRLSign",
      "[server]",
      "basicConstraints=critical,CA:FALSE",
      "extendedKeyUsage=serverAuth",
      "subjectAltName=IP:127.0.0.1",
      "[client]",
      "basicConstraints=critical,CA:FALSE",
      "extendedKeyUsage=clientAuth",
    ].join("\n") + "\n",
  );
  run(
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    key,
    "-config",
    config,
    "-days",
    "1",
    "-out",
    cert,
  );
  fs.chmodSync(cert, 0o600);
  const issue = (name, usage) => {
    const paths = { key: path.join(dir, name + ".key"), cert: path.join(dir, name + ".pem") };
    const request = path.join(dir, name + ".csr");
    run(
      "req",
      "-new",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      paths.key,
      "-out",
      request,
      "-subj",
      "/CN=" + name,
    );
    run(
      "x509",
      "-req",
      "-in",
      request,
      "-CA",
      cert,
      "-CAkey",
      key,
      "-set_serial",
      usage === "client" ? "2" : "1",
      "-days",
      "1",
      "-extfile",
      config,
      "-extensions",
      usage,
      "-out",
      paths.cert,
    );
    return paths;
  };
  return { cert, issue };
}

module.exports = async (t, database = "sqlite", target, issue = issuer) => {
  const original = process.env;
  const cli = original.KIMEPOP_GUI_TEST_GO;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "kp-go-oidc-"));
  const root = path.join(home, "registry");
  const privateDir = path.join(home, "providers");
  const env = require("../../scripts/verify-gui.cjs").testEnvironment(original, home);
  Object.assign(env, {
    KIMEPOP_GO: cli,
    KIMEPOP_GUI_TEST_GO: cli,
    DB_DRIVER: database,
    ...(target
      ? { DATABASE_URL: target.uri("kp_workflow") }
      : database === "sqlite" && { DATABASE_URL: path.join(home, "local.db") }),
  });
  t.after(() => {
    process.env = original;
    fs.rmSync(home, { recursive: true, force: true });
  });
  const run = (cwd, ...args) => execFileSync(cli, args, { cwd, env, stdio: "pipe" });
  run(home, "new", "registry", "--enterprise", "--db", database);
  run(root, "m", "claim", "-f", "name:string!");
  if (target || database === "sqlite") {
    run(root, "migrate", "create", "initial");
  }
  const workspace = require("../../gui/project")(root, [cli]);
  const { design } = workspace.read();
  const mtls = authority(home, "local");
  const provider = authority(home, "provider");
  const api = mtls.issue("api", "server");
  const client = mtls.issue("console", "client");
  const server = provider.issue("identity", "server");
  const material = ({ cert, key }) => ({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) });
  const idp = await issue(t, home, material(server), provider.cert);
  const profileEnv = { ...idp.env, KIMEPOP_OIDC_CA_FILE: provider.cert };
  if (target || database === "sqlite") {
    execFileSync(cli, ["migrate", "apply"], {
      cwd: root,
      stdio: "pipe",
      env: { ...env, TENANT_ID: profileEnv.TENANT_ID, JWT_AUDIENCE: profileEnv.JWT_AUDIENCE },
    });
  }
  const config = provision(root, design, privateDir, profileEnv);
  Object.assign(env, {
    KIMEPOP_GUI_OIDC_DIR: privateDir,
    TLS_CA_FILE: mtls.cert,
    TLS_KEY_FILE: api.key,
    TLS_CERT_FILE: api.cert,
    KIMEPOP_CONSOLE_CA: mtls.cert,
    KIMEPOP_CONSOLE_KEY: client.key,
    KIMEPOP_CONSOLE_CERT: client.cert,
  });
  process.env = env;
  return {
    original,
    env,
    root,
    design,
    home,
    idp,
    config,
    workspace,
    profileEnv,
    mtls: {
      ...material(client),
      ca: fs.readFileSync(mtls.cert),
      rejectUnauthorized: true,
      minVersion: "TLSv1.3",
    },
  };
};
