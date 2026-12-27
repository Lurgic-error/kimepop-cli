// Operator-only offline build. No maven, registry login, mounted project
// directory or privileged container. Never auto-install this in a realm.
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const image = "quay.io/keycloak/keycloak@sha256:9409c59bdfb65dbffa20b11e6f18b8abb9281d480c7ca402f51ed3d5977e6007";

function localDocker(env = process.env) {
  const refused = () => Error("Use one unambiguous local Docker socket.");
  if (env.DOCKER_HOST && env.DOCKER_CONTEXT) throw refused();
  const endpoint = env.DOCKER_HOST || execFileSync(
    "docker", ["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"],
    { env, encoding: "utf8", timeout: 10000, stdio: "pipe" },
  ).trim();
  if (!/^unix:\/\/\/[^\r\n\0]+$/.test(endpoint)) throw refused();
  // Pin the checked endpoint across build, start, copy and cleanup even if
  // the operator changes the active Docker context while a test is running.
  const fixed = { ...env, DOCKER_HOST: endpoint };
  delete fixed.DOCKER_CONTEXT;
  return (args, options) => execFileSync("docker", ["--host", endpoint, ...args], { ...options, env: fixed });
}

function compile() {
  const docker = localDocker();
  const script = [
    "set -eu",
    "umask 077",
    "mkdir -p /tmp/classes/META-INF/services",
    "cat > /tmp/LiveAmr.java",
    "echo io.kimepop.keycloak.LiveAmr > /tmp/classes/META-INF/services/org.keycloak.protocol.ProtocolMapper",
    'printf -v deps "%s:" /opt/keycloak/lib/lib/main/*.jar',
    'java -m jdk.compiler/com.sun.tools.javac.Main -g:none -proc:none -cp "$deps" -d /tmp/classes /tmp/LiveAmr.java',
    "java -m jdk.jartool/sun.tools.jar.Main --create --date=2026-01-01T00:00:00Z --file /tmp/live.jar -C /tmp/classes .",
    "cat /tmp/live.jar",
  ].join("\n");
  const result = docker([
    "run", "--rm", "-i", "--pull=never", "--network", "none",
    "--memory", "512m", "--cpus", "1", "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
    "--entrypoint", "/bin/bash", image, "-ec", script,
  ], { input: fs.readFileSync(path.join(__dirname, "LiveAmr.java")), timeout: 90000, maxBuffer: 256 * 1024 });
  if (result.length < 128 || result.readUInt32LE(0) !== 0x04034b50) throw Error("Invalid provider archive.");
  return result;
}

if (require.main === module) {
  const dest = process.argv[2];
  if (process.argv.length !== 3 || !dest.endsWith(".jar")) {
    console.error("Usage: node integrations/keycloak/build.cjs <new-file.jar>");
    process.exitCode = 2;
  } else {
    try {
      const result = compile();
      fs.writeFileSync(dest, result, { flag: "wx", mode: 0o600 });
      console.log("Provider SHA-256 " + createHash("sha256").update(result).digest("hex"));
    } catch (err) {
      console.error(err.code === "EEXIST" ? "Choose a new, unused artifact path." :
        "Could not build the provider. Verify the pinned local image, Docker socket and output directory.");
      process.exitCode = 1;
    }
  }
}
module.exports = { compile, image, localDocker };
