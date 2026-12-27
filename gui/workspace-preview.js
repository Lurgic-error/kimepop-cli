// This module accepts only reviewed file objects. Paths supplied by a browser
// never become filesystem reads. A hunk is a range, not permission to return text.
const { isUtf8 } = require("node:buffer");
const { isDeepStrictEqual: same } = require("node:util");
const { UserError } = require("../utils/project");
const ownership = require("./source-ownership");
const { safeText, publicDefinition, generatedComparison } = require("./source-inspector");
const perPage = 32;

function span(file, prefix, suffix) {
  if (!file) return null;
  const data = file.data;
  const bytes = data.length;
  if (data.includes(0) || !isUtf8(data)) return { bytes };
  let lines = bytes && data.at(-1) !== 10 ? 1 : 0;
  let from = 1,
    to = 1;
  for (let i = data.indexOf(10); i !== -1; i = data.indexOf(10, i + 1)) {
    lines++;
    if (i < prefix) from++;
    if (i < bytes - suffix - 1) to++;
  }
  return { bytes, lines, ...(prefix + suffix < bytes && { from, to }) };
}

function compare({ old, next }) {
  // The first and last changed bytes bound the displayed region. Intervening
  // unchanged lines can be included. No line arrays or copies for large files.
  const a = old?.data,
    b = next?.data;
  const length = Math.min(a?.length || 0, b?.length || 0);
  let left = 0,
    right = 0;
  while (left < length && a[left] === b[left]) left++;
  while (right < length - left && a[a.length - right - 1] === b[b.length - right - 1]) right++;
  return {
    saved: span(old, left, right),
    proposed: span(next, left, right),
    ...(a && b && a.length === b.length && left === length && { metadataOnly: true }),
  };
}

function fieldLines({ rel, old, next }, name, { files, sources }) {
  const go = rel === "internal/modules/" + name + "/module_gen.go";
  if (!go && rel !== "src/modules/" + name + "/_generated/schema.js") return;
  const source = sources.get(name);
  if (
    !source ||
    source.mod.domain === "iam" ||
    source.spec.iam ||
    source.spec.contextPolicy ||
    source.spec.accessRules?.length ||
    !publicDefinition(source.rel, safeText(files.get(source.rel)))
  )
    return;
  if ([old, next].some((file) => file && !ownership.generated(rel, file))) return;
  // Only approved names still present in the saved declaration may appear.
  // Never infer public names from a former generated revision.
  return generatedComparison({ old, next }, go, source.mod, source.mod);
}

function describe(row, change, source, index) {
  // The single-project preview has a separate rendering policy. A workspace
  // never forwards contextual source excerpts from the staging directory.
  delete row.diff;
  const preview = (row.preview = { ...compare(change), kind: "restricted" });
  if (
    row.path.length > 512 ||
    !/^[\w./-]+$/.test(row.path) ||
    row.path.split("/").some((part) => !part || part === "." || part === "..") ||
    !safeText({ data: Buffer.from(row.path) })
  ) {
    row.path = "Protected file " + (index + 1);
    for (const key of ["module", "related", "identicalPath", "effect", "origin", "outline"]) delete row[key];
    return;
  }
  if (row.origin === "guide" && row.outline) {
    preview.kind = "guide";
    return;
  }
  if (row.origin !== "generated") return;
  preview.kind = "summary";
  const lines = fieldLines(change, row.module, source);
  if (!lines?.length) return;
  preview.kind = "fields";
  preview.count = lines.length;
  preview.pages = Math.ceil(lines.length / perPage);
  row.diff = lines.slice(0, perPage).join("\n");
}

function page(query, scope, change, current) {
  const refuse = () => {
    throw new UserError("Review this workspace comparison again.");
  };
  const { id, revision, selectionScope, index, page } = query;
  if (!Number.isSafeInteger(page) || page < 0 || page >= scope.pages) refuse();
  const rel = scope.rel;
  if (
    change.rel !== "services/" + scope.owner + "/" + rel ||
    !same(change.old, current.files.get(rel)) ||
    Object.hasOwn(ownership.ownedFiles(current.files), rel)
  )
    refuse();
  const reviewed = { ...change, rel };
  ownership.protect(current.files, [reviewed], current.sources, current.sources);
  const lines = fieldLines(reviewed, scope.module, current);
  if (!lines || lines.length !== scope.count) refuse();
  const diff = lines.slice(page * perPage, (page + 1) * perPage).join("\n");
  if (!diff || Buffer.byteLength(diff) > 65536) refuse();
  return { id, revision, selectionScope, index, page, pages: scope.pages, count: scope.count, diff };
}

module.exports = { compare, describe, page };
