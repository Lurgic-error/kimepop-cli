const fs = require("node:fs");
const path = require("node:path");
const { newModuleNaming, parseFieldsFlag } = require("../utils/spec");
const { UserError, loadSpec } = require("../utils/project");

// Both CLI commands and a fresh service batch must parse the same flags,
// including the implicit parent link and runtime-specific field options.
module.exports = async function declaration(project, key, options, existingSpecPath, parent) {
  const documents = ["files", "export", "publication", "unarchive"].some(k => options[k] !== undefined);
  if (existingSpecPath) {
    if (options.fieldOptions !== undefined || options.moduleOptions !== undefined || documents)
      throw new UserError("Edit the existing spec and run generate.");
    return loadSpec(existingSpecPath);
  }
  const name = key.split("/").at(-1);
  const domain = options.domain || (parent && (parent.domain || key.split("/")[0]));
  const raw = {
    name,
    ...(domain ? { domain } : {}),
    ...newModuleNaming(name, options),
    fields: {
      ...(parent ? {
        [parent.naming.camelSingular]: { type: "string", required: true, index: true, parent: true },
      } : {}),
      ...parseFieldsFlag(options.fields || ""),
    },
    ...(options.statuses ? { statuses: options.statuses.split(",").map((s) => s.trim()).filter(Boolean) } : {}),
  };
  if (options.fieldOptions !== undefined) {
    const { applyOptions } = await import("../gui/web/field-options.mjs");
    try {
      applyOptions(raw.fields, options.fieldOptions);
    } catch (error) {
      throw new UserError("Invalid field options. " + error.message);
    }
  }
  // Expose the locked links while validating additional index columns.
  // Always merge their own unique key after applying the module options.
  const pair = options.junction !== undefined && require("./junction")(project, raw, options.junction);
  if (options.moduleOptions !== undefined || documents) {
    const { applyBehavior } = await import("../gui/web/domain.mjs");
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(project.root, "package.json"), "utf8"));
      let input = options.moduleOptions;
      if (documents) {
        if (pair) throw Error("Use a business module for document routes.");
        if (options.publication && input !== undefined)
          throw Error("Choose --publication or --module-options.");
        const settings = input === undefined ? {} : JSON.parse(input);
        for (const name of ["files", "export", "publication", "unarchive"]) {
          const value = options[name];
          if (value === undefined) continue;
          const prop = name === "export" ? "exportFields" : name;
          if (Object.hasOwn(settings, prop) || (name === "export" ? typeof value !== "string" : value !== true))
            throw Error("Supply --" + name + " only once.");
          settings[prop] = name === "export" ? value.split(",").map(s => s.trim()) : true;
        }
        if (settings.publication && options.statuses === undefined)
          raw.statuses = ["draft", "published", "archived"];
        input = JSON.stringify(settings);
      }
      applyBehavior(raw, input, pkg.kimepop?.database || "mongodb");
    } catch (error) {
      throw new UserError("Invalid module options. " + error.message);
    }
  }
  if (pair) raw.indexes = [pair, ...(raw.indexes || [])];
  return raw;
};

