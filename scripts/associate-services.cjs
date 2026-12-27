// Local-only, explicit association. The preview hash also covers service source.
const { associate } = require("../gui/service-workspace");
const { UserError } = require("../utils/project");
const [folder, ...args] = process.argv.slice(2);
try {
  if (!folder)
    throw new UserError("Usage: node scripts/associate-services.cjs ROOT name=port ... [--confirm=REVISION]");
  const confirmation = args.at(-1)?.startsWith("--confirm=") ? args.pop().slice(10) : undefined;
  const { services, revision } = associate(folder, args, confirmation);
  if (confirmation) console.log("Created services.json. No member files changed.");
  else {
    console.log(JSON.stringify({ services }, null, 2));
    console.log("Preview only. To create services.json, repeat with --confirm=" + revision);
  }
} catch (error) {
  console.error(
    error instanceof UserError
      ? error.message
      : "Could not associate these services. Check local access and folder structure.",
  );
  process.exitCode = 1;
}
