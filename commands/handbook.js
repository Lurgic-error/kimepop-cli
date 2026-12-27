// Offline search is confined to bundled Markdown. Return one hit per section.
const fs = require("node:fs");
const path = require("node:path");
const { UserError } = require("../utils/project");
module.exports = function handbook(term) {
  const directory = path.join(__dirname, "../docs");
  const words = term.toLowerCase().trim().split(/\s+/);
  if (!words[0] || words.length > 12 || term.length > 200)
    throw new UserError("Enter up to 12 search terms.");
  const matches = [];
  for (const file of fs
    .readdirSync(directory, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))) {
    if (!file.isFile() || !file.name.endsWith(".md")) continue;
    const lines = fs.readFileSync(path.join(directory, file.name), "utf8").split(/\r?\n/);
    let title = file.name,
      matched = false,
      code = false;
    for (const [index, line] of lines.entries()) {
      if (line.startsWith("```")) code = !code;
      if (!code && /^#{1,6} /.test(line)) {
        title = line.replace(/^#+ /, "");
        matched = false;
      }
      if (matched) continue;
      const text = (title + " " + line).toLowerCase();
      if (!words.every((w) => text.includes(w))) continue;
      matched = true;
      const start = Math.max(0, line.toLowerCase().indexOf(words[0]) - 70);
      matches.push({
        path: "docs/" + file.name,
        line: index + 1,
        title,
        excerpt: line.slice(start, start + 220),
      });
    }
  }
  return matches;
};
