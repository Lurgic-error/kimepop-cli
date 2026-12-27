// A release operator can independently attest an interrupted runner invocation.
// This module has no runner, network or signing capability.
const { createHash, verify } = require("node:crypto");
const { result: key } = require("./operation-authorities");
const fs = require("node:fs"),
  path = require("node:path");
const { UserError } = require("../utils/project");
const hash = (data) => createHash("sha256").update(data).digest("hex");
const bad = () => {
  throw new UserError("Check the signed result, attempt receipt and independent result key.");
};
function decode(value, max) {
  if (typeof value !== "string" || !value || value.length > max) bad();
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) bad();
  return bytes;
}
const available = () => {
  try {
    key();
    return true;
  } catch {
    return false;
  }
};

function inspect(dir, run, packet) {
  if (!run?.release || run.kind !== "execute" || run.status !== "Outcome unknown" || run.result)
    throw new UserError("Choose an unresolved release attempt.");
  try {
    const { publicKey, authority } = key();
    if ([run.release.approvalAuthority, run.release.artifactAuthority].includes(authority)) bad();
    if (Object.keys(packet).sort().join(",") !== "result,signature") bad();
    const bytes = decode(packet.result, 4096),
      signature = decode(packet.signature, 88);
    if (
      signature.length !== 64 ||
      !verify(null, Buffer.concat([Buffer.from("kimepop-release-result-v1\0"), bytes]), publicKey, signature)
    )
      bad();
    const body = JSON.parse(bytes);
    if (
      !Buffer.from(JSON.stringify(body)).equals(bytes) ||
      Object.keys(body).sort().join(",") !==
        "action,approval,artifact,commit,completedAt,environment,project,run,runner,status"
    )
      bad();
    for (const field of ["approval", "action", "project", "environment", "commit", "artifact", "runner"])
      if (typeof body[field] !== "string" || body[field] !== run.release[field]) bad();
    if (body.run !== run.id || !["applied", "rejected"].includes(body.status)) bad();
    const file = path.join(dir, "releases", "attempt-" + hash(body.approval));
    const info = fs.lstatSync(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > 4096) bad();
    const attempt = JSON.parse(fs.readFileSync(file));
    const completed = Date.parse(body.completedAt);
    if (
      attempt.approval !== body.approval ||
      attempt.run !== run.id ||
      !Number.isSafeInteger(attempt.attempted) ||
      attempt.attempted < run.started ||
      !Number.isFinite(completed) ||
      new Date(completed).toISOString() !== body.completedAt ||
      completed < attempt.attempted ||
      completed > Date.now()
    )
      bad();
    return { digest: hash(bytes), status: body.status, completedAt: body.completedAt, authority };
  } catch {
    bad();
  }
}
module.exports = { inspect, available };
