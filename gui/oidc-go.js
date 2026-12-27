// Fail closed on a stale generated verifier. This checks compatibility with
// the console's reviewed grant semantics. Only start trusted local projects.
const fs = require("node:fs");
const path = require("node:path");
const { createHash, X509Certificate } = require("node:crypto");

// Compare the managed Go startup and token path with stock enterprise
// fixtures. Do not run an application's code to decide whether to trust it.
// Refresh after reviewing both fixtures in tests/enterprise-oidc-settings.cjs.
// Reviewed versions include local session reporting and a launcher that
// exits non-zero on failed shutdown. Neither changes the external issuer
// checks or permission ceiling. Keep exact digests for older stock projects.
const verifiers = new Set([
  "6b9746fe075d60b16ebdd4db1d0b8570db73b0d9324bb928c382b6272aa83519",
  "01901c252517c957b9d511cfc5ac81f15afabc66133775c9e151eb60d666abea",
  "fc00c7023bbbf4037d414955392b29113a096cf8e78afa73344a7caeaa479d5d",
  // The telemetry launcher also supports a private collector CA.
  "92147b6632fd32ff78984098685add75025a032c84d0b979b9e9c5b874ca5bbd",
  "5d690ecb30968e0c66ce859c6cd6b6b37b519a41d5f8ce9a474fff9f48c34b41",
]);
// Only these reviewed verifier / launcher pairs retain the reserved service
// IDs and enforce the additional human sign-in requirement on each request.
const humanVerifiers = new Set([
  // The launcher waits for integration workers after the HTTP server stops.
  "4e4a86bfc93b4888c32b4cdc7452ab597185b049216c1212f41c36a9f3c7bf6f",
  "07db7fb85e5d69cac739ab7529fd4fe3334e2362b2299a7bc260156833afece7",
  "5e1061e4c7e0e031f1a549ed1ee0c53d605e81da4cd8667e1ebfd0fb2f90f4b5",
  "f7d90ba87e3e5ea5b6bc77feafa511337254dcd2d0172f6e590552ec095df30f",
  "54d05291d471ca3fa2321aeffeb4adb5b3e289e395b80ab7d1873fb7f003d4cd",
]);
const sources = [
  "main.go",
  "internal/core/auth_http.go",
  "internal/core/provider.go",
  "internal/core/provider_live.go",
  "internal/core/provider_transport.go",
  "internal/core/signin.go",
  "internal/identity/authority.go",
  "internal/identity/token.go",
];

function managed(folder, rel) {
  const file = path.join(folder, rel);
  if (fs.realpathSync(file) !== file) throw Error();
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > 1 << 20) throw Error();
  return fs.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
}

function fingerprint(folder, name) {
  const hash = createHash("sha256");
  for (const rel of sources) {
    const text = managed(folder, rel).replaceAll(
      '"kimepop.local/' + name + "/internal/",
      '"kimepop.local/project/internal/',
    );
    hash.update(rel).update("\0").update(text).update("\0");
  }
  return hash.digest("hex");
}

function ready(folder, design, requireHuman = false) {
  try {
    const registry = managed(folder, "internal/modules/registry_gen.go").split("\n");
    const digest = fingerprint(folder, design.name);
    return (
      registry.includes("const Enterprise = true") &&
      registry.includes('const DefaultDriver = "' + design.database + '"') &&
      (humanVerifiers.has(digest) || (!requireHuman && verifiers.has(digest)))
    );
  } catch {
    return false;
  }
}

// Pin the public provider root to the permission review, even when the
// operator rotates it in place. The service also checks X.509 key usage,
// critical extensions, the TLS chain and the requested issuer hostname.
function providerRoot(file) {
  if (file === undefined) return;
  if (!path.isAbsolute(file) || path.normalize(file) !== file) throw Error();
  const info = fs.lstatSync(file);
  if (
    !info.isFile() ||
    info.size < 1 ||
    info.size > 65536 ||
    (process.platform !== "win32" && info.mode & 0o022)
  )
    throw Error();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const opened = fs.fstatSync(fd);
    if (
      opened.ino !== info.ino ||
      opened.dev !== info.dev ||
      opened.size !== info.size ||
      opened.mode !== info.mode
    )
      throw Error();
    const pem = fs.readFileSync(fd, "utf8").trim();
    if (!/^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+\r?\n-----END CERTIFICATE-----$/.test(pem))
      throw Error();
    const ca = new X509Certificate(pem);
    const now = Date.now();
    if (!ca.ca || !(Date.parse(ca.validFrom) <= now && now < Date.parse(ca.validTo))) throw Error();
    return ca.fingerprint256;
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { ready, providerRoot, fingerprint };
