// Node SQL documents have their own versioned envelope. The encrypted
// format contains data only, never schema DDL or connection settings.
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual: same } = require("node:util");
const {
  randomUUID,
  randomBytes,
  hkdfSync,
  createCipheriv,
  createDecipheriv,
  createHash,
} = require("node:crypto");
const { regular } = require("./enterprise-tenant-profile");
const { UserError } = require("../utils/project");
const magic = Buffer.from("KPNODE1\0");
const saltSize = 32,
  ivSize = 12,
  tagSize = 16;
const headerSize = magic.length + saltSize + ivSize;
const maxSize = 32 * 1024 * 1024;
const evidence = (data) => ({
  bytes: data.length,
  sha256: createHash("sha256").update(data).digest("hex"),
});

function key(secret, salt) {
  return hkdfSync("sha256", Buffer.from(secret, "base64"), salt, magic, 32);
}

function parameters(cipher, header, scope) {
  cipher.setAAD(Buffer.concat([header, Buffer.from(JSON.stringify(scope))]));
  return cipher;
}

function serialize(rows) {
  const body = Buffer.from(JSON.stringify(rows));
  if (body.length + headerSize + tagSize > maxSize)
    throw new UserError("The encrypted archive would exceed the 32 MiB limit.");
  return body;
}

function seal(body, secret, scope) {
  const salt = randomBytes(saltSize),
    iv = randomBytes(ivSize);
  const header = Buffer.concat([magic, salt, iv]);
  const cipher = parameters(createCipheriv("aes-256-gcm", key(secret, salt), iv), header, scope);
  return Buffer.concat([header, cipher.update(body), cipher.final(), cipher.getAuthTag()]);
}

function load(file, secret, scope) {
  try {
    const identity = regular(file);
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let data;
    try {
      const stat = fs.fstatSync(fd, { bigint: true });
      if (
        !same(identity, [String(stat.dev), String(stat.ino)]) ||
        stat.size <= headerSize + tagSize ||
        stat.size > maxSize
      )
        throw Error();
      data = fs.readFileSync(fd);
      if (
        BigInt(data.length) !== stat.size ||
        !same(identity, regular(file)) ||
        fs.fstatSync(fd, { bigint: true }).ctimeNs !== stat.ctimeNs
      )
        throw Error();
    } finally {
      fs.closeSync(fd);
    }
    const header = data.subarray(0, headerSize);
    if (!header.subarray(0, magic.length).equals(magic)) throw Error();
    const salt = header.subarray(magic.length, magic.length + saltSize);
    const iv = header.subarray(-ivSize);
    const cipher = parameters(createDecipheriv("aes-256-gcm", key(secret, salt), iv), header, scope);
    cipher.setAuthTag(data.subarray(-tagSize));
    // Never parse, stage or return a single document until the complete
    // encrypted envelope has been authenticated against local scope.
    const body = Buffer.concat([cipher.update(data.subarray(headerSize, -tagSize)), cipher.final()]);
    const rows = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    if (!serialize(rows).equals(body)) throw Error();
    return { rows, proof: evidence(data) };
  } catch {
    throw new UserError(
      "Cannot verify this Node.js archive. Check the file, tenant, keys, indexes and migrations.",
    );
  }
}

function unused(file) {
  if (fs.lstatSync(file, { throwIfNoEntry: false }))
    throw new UserError("Choose an unused archive name in the private operator profile.");
}

function save(file, data, submitted) {
  // Publish a complete archive exactly once. Never replace a competing
  // file or expose partial bytes at the final name.
  const temp = path.join(path.dirname(file), "." + randomUUID() + ".staging");
  const fd = fs.openSync(temp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
    fs.linkSync(temp, file);
    submitted();
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(temp);
  }
  regular(file);
}

module.exports = { serialize, seal, load, unused, save, evidence };
