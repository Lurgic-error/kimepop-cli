#!/usr/bin/env node
// Generate the command crosswalk from the real command trees. Never load a project or dispatch an action.
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
// Terminal tasks have their own source and tests. Browser trace reports only
// cover command-surfaces.cjs, whose entries all require an editor gesture.
const terminal = (location, go, node, boundary, source, test, nodeOptions = []) => ({
  location, go, node, boundary, goOptions: [], nodeOptions, terminal: {source, test},
});
const matrix = [
  ...require("./command-surfaces.cjs"),
  terminal("CLI → Generate administration", [], ["build-admin"],
    "The companion CLI builds a static administration client from a Go or Node.js design in a new directory. See [administration](GENERATED-ADMIN.md).",
    "commands/adminApp.js", "tests/browser/admin-app.cjs", ["build-admin --profile"]),
  terminal("CLI → Search developer guides", ["handbook"], ["handbook"],
    "Search bundled Markdown for both runtimes without loading a project.",
    "commands/handbook.js", "tests/runtime-tools.cjs"),
  terminal("CLI → Publish and download packages", [], ["marketplace","marketplace publish","marketplace search","marketplace fetch"],
   "The companion CLI verifies Go and Node.js bundles, publishes a static catalogue and downloads a reviewed version and digest. See [marketplace](MARKETPLACE.md).",
   "commands/marketplace.js","tests/marketplace.cjs"),
  terminal("CLI → Search local extensions", ["extension search"], ["extension", "extension search"],
    "Verify each signed bundle before filtering. Installation is separate. See the [runtime guide](RUNTIME-ROADMAP.md).",
    "gui/operation-node-extensions.js", "tests/runtime-tools.cjs"),
];
const root = path.resolve(__dirname, "../..");
const file = path.join(root, "docs/CLI-SURFACES.md");
const read = (exe, args) =>
  execFileSync(exe, args, {
    cwd: root,
    encoding: "utf8",
    timeout: 20000,
    maxBuffer: 1024 * 1024,
    env: { PATH: process.env.PATH, LANG: "C", NO_COLOR: "1" },
  });
const nested = {
  workflow: "show check set design validate simulate import-bpmn export-bpmn",
  permissions: "matrix explain",
  privacy: "inventory fixtures release anonymize pseudonymize",
  contract: "generate merge diff",
  archive: "put verify",
  "api-key": "issue list revoke",
  "tenant-operation": "review apply status",
  indexes: "plan status apply",
  workspace: "sync up build verify",
  release: "build verify preflight smoke post-deploy post-rollback",
  extension: "search test docs run bind install upgrade disable enable",
};
const words = (text) => text.trim().split(/\s+/).filter(Boolean);
const unique = (values) => [...new Set(values)].sort();

function discover() {
  const binary = process.env.KIMEPOP_GO || "kimepop-go";
  const help = read(binary, ["--help"]);
  const completion = read(binary, ["completion", "bash"]).match(/^complete -W '([a-z \-]+)' kimepop-go\s*$/);
  if (!completion) throw Error("Unsupported Go completion output");
  const go = { commands: words(completion[1]), options: unique(help.match(/--[a-z][a-z-]*/g)) };
  const migrations = help.match(/^  migrate (check\|create .+)$/m);
  if (!migrations) throw Error("Missing migrate help");
  for (const verb of ["diff", ...migrations[1].split("|").map((part) => part.split(" ")[0])])
    go.commands.push("migrate " + verb);
  for (const [cmd, verbs] of Object.entries(nested)) {
    const joined = help
      .split("\n")
      .filter((line) => line.trim().startsWith(cmd + " "))
      .join(" ");
    for (const verb of words(verbs)) {
      if (!new RegExp("(^|[ |])" + verb + "($|[ |])").test(joined))
        throw Error("Missing Go help for " + cmd + " " + verb);
      go.commands.push(cmd + " " + verb);
    }
  }

  // Patch Commander in a disposable child only. Parsing returns the tree instead of calling a handler.
  const node = JSON.parse(
    read(process.execPath, [
      "-e",
      `
    const {Command} = require("commander");
    Command.prototype.parse = function() {
      const tree = { commands: [], options: [] };
      function visit(parent, prefix) {
        for (const child of parent.commands) {
          if (child._hidden) continue;
          const name = prefix + child.name();
          tree.commands.push(name, ...child.aliases().map(alias => prefix + alias));
          for (const option of child.options) tree.options.push(name + " " + (option.long || option.short));
          visit(child, name + " ");
        }
      }
      for (const option of this.options) tree.options.push(option.long || option.short);
      visit(this, "");
      process.stdout.write(JSON.stringify(tree));
      return this;
    };
    process.argv = [process.execPath, require.resolve("./bin/cli.js")];
    require("./bin/cli.js");
  `,
    ]),
  );
  // Commander declares one positional argument for these operations. Keep their
  // accepted values in sync with the actual dispatch guards, never an inferred label.
  const source = (name) => fs.readFileSync(path.join(root, "commands", name + ".js"), "utf8");
  function accepted(command, block) {
    if (!block || !/^(?:\s*"[a-z-]+"\s*,?\s*)+$/.test(block))
      throw Error("Review the positional actions of " + command);
    const items = JSON.parse("[" + block.replace(/,\s*$/, "") + "]");
    for (const item of items) node.commands.push(command + " " + item);
  }
  accepted("migrate", source("migrate").match(/const valid\s*=\s*\[([^\]]+)\]/)?.[1]);
  for (const cmd of ["indexes", "references"])
    accepted(cmd, source(cmd).match(/!\[([^\]]+)\]\.includes\(action\)/)?.[1]);
  const tenant = source("tenantOperation");
  const tenantActions = [...tenant.matchAll(/operation\s*[!=]==\s*"([a-z-]+)"/g)].map((m) => m[1]);
  if (!tenantActions.length) throw Error("Review the tenant dispatch");
  for (const op of unique(tenantActions)) node.commands.push("tenant-operation " + op);
  return { go, node };
}

function filePaths(row) {
  if (row.terminal) return row.terminal;
  return {
    view: "gui/web/" + row.view + ".js",
    host: "gui/" + row.host + ".js",
    test: "tests/browser/" + row.test + ".cjs",
  };
}
function verify(state, rows) {
  for (const runtime of ["go", "node"]) {
    for (const key of ["commands", "options"]) {
      const actual = state[runtime][key];
      const claimed = rows.flatMap((row) => (key === "commands" ? row[runtime] : row[runtime + "Options"]));
      const errors = [];
      for (const [name, values] of [
        ["inventory", actual],
        ["matrix", claimed],
      ]) {
        for (const v of unique(values.filter((v, i) => values.indexOf(v) !== i)))
          errors.push("duplicate " + name + " entry " + v);
      }
      for (const v of actual.filter((v) => !claimed.includes(v))) errors.push("missing " + v);
      for (const v of claimed.filter((v) => !actual.includes(v))) errors.push("unknown " + v);
      if (errors.length) throw Error(runtime + " " + key + "\n" + errors.join("\n"));
    }
  }
  for (const row of rows) {
    if (!row.location || !row.boundary || !(row.node.length + row.go.length))
      throw Error("Missing guide details for " + row.location);
    for (const ref of Object.values(filePaths(row))) {
      if (
        !/^(?:gui\/(?:web\/)?[a-z0-9-]+\.js|commands\/[a-zA-Z0-9-]+\.js|tests\/(?:browser\/)?[a-z0-9-]+\.cjs)$/.test(ref) ||
        !fs.statSync(path.join(root, ref), { throwIfNoEntry: false })?.isFile()
      )
        throw Error("Invalid guide link " + ref);
    }
  }
}

const ticks = (value) => "`" + value + "`";
const list = (values) => values.map(ticks).join(", ") || "—";
function render(state, rows) {
  const text = [
    "# CLI commands in the Kimepop console",
    "",
    "Start in [the console guide](PLATFORM-CAPABILITIES.md) for setup, database restrictions and the feature matrix. Use [the walkthroughs](DEVELOPER-TASKS.md) to complete each task. This index maps each public command to its task and review boundary. A dash means that the runtime does not advertise the command. Command aliases share the same task.",
    "",
    "## Where to work",
    "",
    "| Console task | Go | Node.js | Scope and safeguards | Source and test |",
    "| --- | --- | --- | --- | --- |",
  ];
  for (const row of rows) {
    const refs = Object.entries(filePaths(row))
      .map(([name, ref]) => "[" + name + "](../" + ref + ")")
      .join(" · ");
    text.push("| " + [row.location, list(row.go), list(row.node), row.boundary, refs].join(" | ") + " |");
  }
  text.push(
    "",
    "## Options and review rules",
    "",
    "Go options are indexed once by purpose across command help. Node.js options include their owning command. A flag can be relevant to more than one task. Use command help for supported combinations.",
    "",
    "| Task | Go switches | Node.js switches |",
    "| --- | --- | --- |",
  );
  for (const row of rows) {
    if (!row.goOptions.length && !row.nodeOptions.length) continue;
    const grouped = new Map();
    for (const value of row.nodeOptions) {
      const [name, flag] = value.split(/ (?=--)/);
      if (!grouped.has(flag ? name : "")) grouped.set(flag ? name : "", []);
      grouped.get(flag ? name : "").push(flag || name);
    }
    text.push(
      "| " +
        [
          row.location,
          list(row.goOptions),
          [...grouped].map(([name, opts]) => (name ? ticks(name) + " " : "") + list(opts)).join("<br>") ||
            "—",
        ].join(" | ") +
        " |",
    );
  }
  text.push(
    "",
    "## Verification boundary",
    "",
    "The crosswalk covers " +
      rows.length +
      " tasks, " +
      state.go.commands.length +
      " Go command entries and " +
      state.node.commands.length +
      " Node.js command entries. Counts include aliases, group names and the indexed subcommands. The switch inventory covers " +
      state.go.options.length +
      " distinct Go long options in global help and " +
      state.node.options.length +
      " registered Node.js options.",
    "",
    "The check reads Bash completion and global help from the local Go build. It reads public Commander registrations in a separate process without running a project. It checks known Go subcommands against help and enumerates the migration list. The Node.js positional action list comes from the accepted values for migrations, references, indexes and tenant operations. Private workers are excluded.",
    "",
    "Source links and tests are navigation aids. Verify each command against your local environment.",
    "",
    "Rebuild the local Go CLI, set " +
      ticks("KIMEPOP_GO") +
      " to its absolute path, then run the following commands from the repository root.",
    "",
    "```sh",
    "node scripts/acceptance/command-coverage.cjs --build",
    "node --test tests/acceptance/command-coverage.cjs",
    "```",
    "",
  );
  return text.join("\n");
}
module.exports = { discover, verify, matrix, render };
if (require.main === module) {
  const state = discover();
  verify(state, matrix);
  const expected = render(state, matrix);
  if (process.argv[2] === "--build") fs.writeFileSync(file, expected);
  else if (fs.readFileSync(file, "utf8") !== expected) throw Error("CLI guide is stale");
  console.log(
    JSON.stringify({
      tasks: matrix.length,
      goEntries: state.go.commands.length,
      nodeEntries: state.node.commands.length,
      goOptions: state.go.options.length,
      nodeOptions: state.node.options.length,
    }),
  );
}
