// Ephemeral private material for one synthetic workspace. No host trust changes.
const fs = require("node:fs");
const path = require("node:path");
const { generateKeyPairSync } = require("node:crypto");
const { execFileSync } = require("node:child_process");
module.exports = function workspaceIdentity(owner) {
  const key = path.join(owner, "service.key"),
    cert = path.join(owner, "service.crt"),
    cfg = path.join(owner, "test.cnf");
  fs.writeFileSync(
    cfg,
    "[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=local\n[dn]\nCN=Local fixture\n[local]\nbasicConstraints=critical,CA:TRUE\nsubjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth,clientAuth\n",
  );
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-days",
      "1",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-config",
      cfg,
      "-out",
      cert,
      "-keyout",
      key,
    ],
    { stdio: "pipe" },
  );
  fs.chmodSync(key, 0o600);
  const { publicKey } = generateKeyPairSync("ed25519");

  return {
    JWT_ISSUER: "fixture",
    TENANT_ID: "north",
    SERVICE_PURPOSE: "stock",
    TLS_CERT_FILE: cert,
    TLS_CA_FILE: cert,
    TLS_KEY_FILE: key,
    JWT_PUBLIC_KEYS: JSON.stringify({ primary: publicKey.export({ format: "jwk" }).x }),
  };
};
