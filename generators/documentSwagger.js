const { routes } = require("../utils/documentOptions");
const { stringifyForSwaggerComment: quote } = require("../utils/swaggerComment");

const fileId = { type: "string", format: "uuid" };
const bytes = { type: "string", format: "binary" };
const metadata = {
  type: "object",
  properties: {
    fileId,
    name: { type: "string" },
    contentType: { type: "string" },
    size: { type: "integer", minimum: 1, maximum: 8388608 },
    sha256: { type: "string", pattern: "^[0-9a-f]{64}$" },
    createdAt: { type: "string", format: "date-time" },
  },
};
function body(mime, key, field) {
  const schema = {
    type: "object",
    additionalProperties: false,
    required: [key],
    properties: { [key]: field },
  };
  return { required: true, content: { [mime]: { schema } } };
}
function parameters(spec, route) {
  const id = spec.naming.idField;
  if (route.name !== "export")
    return [
      { in: "path", name: id, required: true, schema: { type: "string" } },
      ...(route.name === "uploadFile" ? [{
        in: "header",
        name: "X-Kimepop-Parent-Version",
        required: false,
        description: "Send the reviewed record version once, as decimal digits without leading zeros. A stale version returns 409 without attaching the file.",
        schema: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
      }] : []),
      ...(route.path.includes("{attachmentKey}")
        ? [
            {
              in: "path",
              name: "attachmentKey",
              description: "Use the attachment fileId.",
              required: true,
              schema: fileId,
            },
          ]
        : []),
    ];
  const query = (name, schema) => ({ in: "query", name, schema });
  return [
    query("page", { type: "integer", minimum: 1, maximum: 9999999, default: 1 }),
    query("limit", { type: "integer", minimum: 1, maximum: 100, default: 25 }),
    query("sort", { type: "string", default: "-createdAt" }),
    ...(spec.statuses ? [query("status", { type: "string", enum: spec.statuses })] : []),
    ...spec.queryableFields
      .filter((f) => f.filterable && spec.exportFields.includes(f.name))
      .map((f) => query(f.name, f.type === "enum" ? { type: "string", enum: f.values } : { type: "string" })),
  ];
}
function response(spec, name) {
  if (name === "export")
    return {
      description: "CSV page of visible active records",
      headers: {
        "X-Kimepop-Has-Next": { schema: { type: "boolean" } },
        "X-Kimepop-Page": { schema: { type: "integer" } },
      },
      content: { "text/csv": { schema: { type: "string" } } },
    };
  if (name === "downloadFile")
    return {
      description: "Attachment bytes with the stored media type",
      content: { "application/octet-stream": { schema: bytes } },
    };
  const data = {
    uploadFile: metadata,
    listFiles: { type: "array", maxItems: 20, items: metadata },
    deleteFile: { type: "object", properties: { fileId, deleted: { type: "boolean" } } },
    unarchive: { $ref: "#/components/schemas/" + spec.naming.singular },
  }[name];
  return {
    description: name === "unarchive" ? "Record restored" : "Attachment request completed",
    content: {
      "application/json": { schema: { type: "object", properties: { success: { type: "boolean" }, data } } },
    },
  };
}

// Keep all verbs for one attachment URL together. Swagger parsers merge
// annotation blocks by path, which would otherwise hide sibling operations.
module.exports = function documentSwagger(spec, routePath, tag, errorRefs) {
  const paths = new Map();
  for (const route of routes(spec)) {
    const { name, method, path, permission, read } = route;
    const summary = {
      export: "Export a page of active records",
      unarchive: "Restore an archived record",
      uploadFile: "Attach a file to a record",
      listFiles: "List record attachments",
      deleteFile: "Delete an attachment",
      downloadFile: "Download an attachment",
    }[name];
    const url = "/api/v1/" + routePath + path.replace("{id}", "{" + spec.naming.idField + "}");
    if (!paths.has(url)) paths.set(url, [url + ":"]);
    let description = "Requires " + [permission, read].filter(Boolean).join(" and ") + ".";
    if (name === "uploadFile")
      description +=
        " Send one TXT, PDF, JPEG or PNG file up to 8 MiB. Service settings can restrict this further.";
    if (name === "export")
      description += " CSV columns in order: " + [spec.naming.idField, ...spec.exportFields].join(", ") + ".";
    const request =
      name === "uploadFile"
        ? body("multipart/form-data", "file", bytes)
        : name === "deleteFile"
          ? body("application/json", "reason", {
              type: "string",
              minLength: 1,
              description: "Up to 500 UTF-8 bytes.",
            })
          : null;
    paths
      .get(url)
      .push(
        "  " + method.toLowerCase() + ":",
        "    summary: " + summary,
        "    operationId: document" + name.charAt(0).toUpperCase() + name.slice(1) + spec.naming.singular,
        "    description: " + quote(description),
        "    tags: [" + tag + "]",
        "    security: [{ bearerAuth: [] }]",
        "    parameters: " + quote(parameters(spec, route)),
        ...(request ? ["    requestBody: " + quote(request)] : []),
        "    responses:",
        "      " + (name === "uploadFile" ? "201" : "200") + ": " + quote(response(spec, name)),
        ...(name === "uploadFile" ? ["      413: { description: Request larger than allowed }"] : []),
        ...errorRefs([400, 401, 403, 404, 409, 422]),
      );
  }
  return paths.values();
};
