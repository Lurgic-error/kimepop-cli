// S3 credentials and network destinations belong to the local operator. Never
// accept them from a session, project source, or generated service environment.
const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");
const { createHash } = require("node:crypto");
const aws4 = require("aws4");
const { UserError } = require("../utils/project");

const hash = (b) => createHash("sha256").update(b).digest("hex");
const fail = (message) => {
  throw new UserError(message);
};
const invalid = () => fail("Check the operator’s private file-storage.json and its permissions.");
const safe = (v, re) => typeof v === "string" && re.test(v);
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

function profiles(file) {
  if (!fs.existsSync(file)) return [];
  try {
    const stat = fs.lstatSync(file);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size > 131072 ||
      stat.mode & 0o077 ||
      (process.getuid && stat.uid !== process.getuid())
    )
      invalid();
    const config = JSON.parse(fs.readFileSync(file, "utf8"));
    const used = new Set(["local"]);
    if (!Array.isArray(config.profiles) || config.profiles.length > 8) invalid();
    return config.profiles.map((p) => {
      const {
        id,
        label,
        endpoint,
        region,
        bucket,
        prefix,
        accessKeyId,
        secretAccessKey,
        sessionToken,
        ca,
        minDays = 0,
      } = p;
      const url = new URL(endpoint);
      if (
        !safe(id, /^[a-z][a-z0-9-]{0,31}$/) ||
        used.has(id) ||
        !safe(label, /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,47}$/u) ||
        url.protocol !== "https:" ||
        url.origin !== endpoint ||
        !safe(region, /^[a-z0-9][a-z0-9-]{0,46}$/) ||
        !safe(bucket, /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/) ||
        bucket.includes("..") ||
        !safe(prefix, /^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/) ||
        prefix.length > 180 ||
        !safe(accessKeyId, /^[A-Za-z0-9_-]{4,128}$/) ||
        !safe(secretAccessKey, /^[!-~]{16,256}$/) ||
        (sessionToken !== undefined && !safe(sessionToken, /^[!-~]{1,8192}$/)) ||
        (ca !== undefined && (!safe(ca, /^-----BEGIN CERTIFICATE-----/u) || ca.includes("PRIVATE KEY"))) ||
        !Number.isSafeInteger(minDays) ||
        minDays < 0 ||
        minDays > 3650
      )
        invalid();
      used.add(id);
      const binding = hash(JSON.stringify([id, endpoint, region, bucket, prefix]));
      return {
        id,
        label,
        url,
        region,
        bucket,
        prefix,
        accessKeyId,
        secretAccessKey,
        sessionToken,
        ca,
        minDays,
        binding,
      };
    });
  } catch {
    invalid();
  }
}

function transfer(profile, id, body) {
  const { url, region, prefix, bucket, accessKeyId, secretAccessKey, sessionToken, ca } = profile;
  if (!safe(id, uuid)) invalid();
  const method = body ? "PUT" : "GET",
    location = "/" + bucket + "/" + prefix + "/" + id;
  const headers = { Host: url.host, "X-Amz-Content-Sha256": hash(body || "") };
  if (body)
    Object.assign(headers, {
      "Content-Type": "application/octet-stream",
      "Content-Length": body.length,
      "If-None-Match": "*",
    });
  const signed = aws4.sign(
    { service: "s3", region, method, path: location, headers, body },
    { accessKeyId, secretAccessKey, sessionToken },
  );
  return new Promise((resolve, reject) => {
    const req = https.request(
      new URL(location, url),
      {
        agent: false,
        method,
        headers: signed.headers,
        ca,
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
        signal: AbortSignal.timeout(15000),
      },
      (res) => {
        const code = res.statusCode;
        res.on("error", reject);
        if (code !== 200 || body) {
          res.destroy();
          resolve({ code });
          return;
        }
        let n = 0;
        const chunks = [];
        res.on("data", (chunk) => {
          n += chunk.length;
          if (n > 524288) res.destroy(new Error("Oversized object"));
          else chunks.push(chunk);
        });
        res.on("end", () => resolve({ code, bytes: Buffer.concat(chunks) }));
      },
    );
    req.once("error", reject);
    req.end(body);
  });
}

module.exports = function storage(stateDir) {
  const file = path.join(stateDir, "file-storage.json");
  function catalogue() {
    try {
      return {
        providers: profiles(file).map(({ id, label, binding, minDays }) => ({ id, label, binding, minDays })),
      };
    } catch {
      return { providers: [], providerError: true };
    }
  }
  function get(provider, binding) {
    return (
      profiles(file).find((p) => p.id === provider && p.binding === binding) ||
      fail("Storage destination changed. Check the original operator profile before continuing.")
    );
  }
  function policy(input) {
    const { provider = "local", binding = "", days = 0 } = input;
    const minDays = provider === "local" ? 0 : get(provider, binding).minDays;
    if (
      (provider === "local" && binding !== "") ||
      !Number.isSafeInteger(days) ||
      days < minDays ||
      days > 3650
    )
      fail("Choose the reviewed destination and a retention period of " + minDays + " to 3,650 days.");
    return { provider, binding, days };
  }
  function prepare(config, entry, reviewed) {
    if (!config.provider || config.provider === "local") {
      if (reviewed) fail("Review the changed local storage policy.");
      return;
    }
    const profile = get(config.provider, reviewed);
    if (config.binding !== reviewed || config.days < profile.minDays)
      fail("Review the changed storage policy.");
    entry.mirror = {
      provider: profile.id,
      binding: profile.binding,
      label: profile.label,
      state: "Outcome unknown",
    };
  }
  async function download(entry) {
    if (!entry.mirror) fail("Choose a stored S3 copy.");
    const profile = get(entry.mirror.provider, entry.mirror.binding);
    try {
      const result = await transfer(profile, entry.id);
      if (result.code === 200 && result.bytes?.length === entry.size && hash(result.bytes) === entry.sha256)
        return result.bytes;
    } catch {}
    fail("Could not verify the private S3 copy. Check access, storage and the exact version.");
  }
  async function sync(entry, body) {
    const result = { state: "Outcome unknown", checkedAt: Date.now() };
    try {
      if (body) {
        if (hash(body) !== entry.sha256) fail("Local file changed.");
        const profile = get(entry.mirror.provider, entry.mirror.binding);
        const { code } = await transfer(profile, entry.id, body);
        if ([400, 401, 403, 404, 405, 413, 415].includes(code)) return { ...result, state: "Rejected" };
        if (![200, 412].includes(code)) return result;
      }
      const profile = get(entry.mirror.provider, entry.mirror.binding);
      const checked = await transfer(profile, entry.id);
      if (!body && checked.code === 404) result.state = "Missing";
      if (
        checked.code === 200 &&
        checked.bytes?.length === entry.size &&
        hash(checked.bytes) === entry.sha256
      )
        result.state = "Verified";
    } catch {}
    return result;
  }
  return { catalogue, policy, prepare, download, sync, get };
};
