const path = require("path");
const fs = require("fs/promises");
const ejs = require("ejs");

/**
 * Template renderer.
 *
 * Walks a template tree, interpolating EJS in both file contents and
 * file/folder names, and records every write so callers can report a
 * manifest and support --dry-run.
 *
 * Two classes of output (see docs/generated-vs-authored.md):
 *   - derived files live under a `_generated/` segment and are always
 *     overwritten, so re-running the generator re-applies the spec;
 *   - everything else is authored and is written once, never clobbered.
 */

/**
 * npm rewrites a published package's `.gitignore` to `.npmignore`, and
 * leading-dot template files are easy to lose in tooling. Templates store
 * them undotted and they are renamed on the way out.
 */
const DOTFILE_RENAMES = Object.freeze({
  gitignore: ".gitignore",
  npmignore: ".npmignore",
  dockerignore: ".dockerignore",
  "env.example": ".env.example",
  npmrc: ".npmrc",
});

const GENERATED_SEGMENT = "_generated";

function isGeneratedPath(relativePath) {
  return relativePath.split(path.sep).includes(GENERATED_SEGMENT);
}

/**
 * Authored files that must never be clobbered, even by `--force`.
 *
 * `--force` exists to let `create-project` refresh `templates/project` and
 * `templates/core` on an existing directory (the documented framework-
 * upgrade procedure — docs/UPGRADING.md). `kimepop.config.js` sits in that
 * same tree, but it is a hand-authored declaration that four derived
 * artifacts (the actor snapshot reducer, its mongoose sub-schema, its
 * OpenAPI schema, and its indexes) depend on — force-overwriting it with the
 * empty template would silently blank all four. Keyed on the destination
 * basename so any future project-root authored file can join this list in
 * one place rather than each command special-casing its own exceptions.
 */
const NEVER_OVERWRITE = new Set(["kimepop.config.js"]);

async function ensureDir(dirPath) {
  await fs.mkdir(dirPath, { recursive: true });
}

async function pathExists(p) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

function renderString(templateString, data) {
  return ejs.render(templateString, data, { rmWhitespace: false });
}

/**
 * Marker written at the top of derived files. `kimepop doctor` uses it to
 * warn when a generated file has been hand-edited.
 */
function generatedBanner(commentStyle, specPath) {
  const line1 = "kimepop:generated — do not edit.";
  const line2 = `Derived from ${specPath}. Re-run \`kimepop generate\` after changing it.`;
  if (commentStyle === "md") return `<!-- ${line1} ${line2} -->\n\n`;
  return `/* ${line1}\n   ${line2} */\n\n`;
}

/**
 * @returns {Promise<{written:string[],skipped:string[],overwritten:string[]}>}
 */
async function renderDirectory(templateDir, destDir, data, opts = {}) {
  const {
    ignore = ["node_modules", ".DS_Store"],
    dryRun = false,
    force = false,
    manifest = { written: [], skipped: [], overwritten: [] },
    root = destDir,
  } = opts;

  if (!dryRun) await ensureDir(destDir);

  const entries = await fs.readdir(templateDir, { withFileTypes: true });

  for (const entry of entries) {
    if (ignore.includes(entry.name)) continue;

    const srcPath = path.join(templateDir, entry.name);

    // Angle brackets are invalid in Windows paths and Go module archives.
    const pattern = entry.name.replace(/^__camelSingular__/, "<%= camelSingular %>");
    const interpolated = pattern.includes("<%")
      ? renderString(pattern, data)
      : pattern;

    const isEjs = interpolated.endsWith(".ejs");
    const stripped = isEjs ? interpolated.replace(/\.ejs$/, "") : interpolated;
    const finalName = DOTFILE_RENAMES[stripped] ?? stripped;

    const destPath = path.join(destDir, finalName);

    if (entry.isDirectory()) {
      await renderDirectory(srcPath, destPath, data, {
        ...opts,
        manifest,
        root,
      });
      continue;
    }

    const relative = path.relative(root, destPath);
    const generated = isGeneratedPath(relative);
    const protectedFile = NEVER_OVERWRITE.has(finalName);
    const exists = await pathExists(destPath);

    // Authored files are written once. Derived files always re-render. A
    // protected file (NEVER_OVERWRITE) is written once even under --force —
    // it must still be created when absent, just never clobbered once it
    // exists.
    if (exists && !generated && (!force || protectedFile)) {
      manifest.skipped.push(relative);
      continue;
    }

    let content;
    if (isEjs) {
      content = await ejs.renderFile(srcPath, data, {
        async: true,
        rmWhitespace: false,
      });
      if (generated) {
        const style = finalName.endsWith(".md") ? "md" : "js";
        content = generatedBanner(style, data.specPath || "the module spec") + content;
      }
    } else {
      content = await fs.readFile(srcPath);
    }

    if (!dryRun) {
      await ensureDir(path.dirname(destPath));
      await fs.writeFile(destPath, content);
    }

    (exists ? manifest.overwritten : manifest.written).push(relative);
  }

  return manifest;
}

/** Writes one already-rendered string, honouring the same rules. */
async function writeGenerated(destPath, content, opts = {}) {
  const { dryRun = false, root = process.cwd(), manifest = null } = opts;
  const relative = path.relative(root, destPath);
  const exists = await pathExists(destPath);

  // Targeted regeneration also visits reverse dependencies. Keep unchanged
  // source mtimes intact so file watchers and build caches stay useful.
  if (exists && !dryRun) {
    const info = await fs.lstat(destPath);
    if (!info.isFile()) throw new Error("Expected a regular generated file.");
    if (info.size === Buffer.byteLength(content) && (await fs.readFile(destPath)).equals(Buffer.from(content))) {
      return { path: destPath, overwritten: false };
    }
  }
  if (!dryRun) {
    await ensureDir(path.dirname(destPath));
    await fs.writeFile(destPath, content, "utf8");
  }

  if (manifest) {
    (exists ? manifest.overwritten : manifest.written).push(relative);
  }
  return { path: destPath, overwritten: exists };
}

module.exports = {
  ensureDir,
  pathExists,
  renderDirectory,
  renderString,
  writeGenerated,
  generatedBanner,
  isGeneratedPath,
  DOTFILE_RENAMES,
  GENERATED_SEGMENT,
  NEVER_OVERWRITE,
};
