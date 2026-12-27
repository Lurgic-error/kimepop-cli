// Bind a request to one private console. Confirmed receipts are published in
// the same atomic replacement as the settings, so checking never needs to
// replay credentials. The workspace session owns unreceived cancellations.
const { UserError } = require("../utils/project");
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const actions = new Set(["update", "connect", "activate", "remove", "rename"]);

module.exports = function configurationChanges(config, directory) {
  const requests = new Map();
  function check(id) {
    if (typeof id !== "string" || !uuid.test(id)) throw new UserError("Invalid configuration receipt.");
    const settings = config();
    const saved = settings.changes?.find((r) => r?.id === id);
    if (saved) {
      if (!actions.has(saved.action) || !Number.isSafeInteger(saved.time) || saved.time <= 0)
        return { status: "unknown" };
      return {
        status: settings.latestChange === id ? "saved" : "newer",
        action: saved.action,
        time: saved.time,
      };
    }
    const known = requests.get(id);
    return { status: known?.status === "saved" ? "newer" : (known?.status ?? "unreceived") };
  }
  function reserve(id, state) {
    if (requests.size >= 4096) throw new UserError("Reopen the project before making more changes.");
    requests.set(id, state);
  }
  function status({ action, changeId, confirmed }) {
    const found = check(changeId);
    if (action !== "cancel-change") return found;
    if (confirmed !== true) throw new UserError("Confirm cancellation of the unsent change.");
    if (found.status === "unreceived") reserve(changeId, { status: "cancelled" });
    return check(changeId);
  }
  function commit(c, id) {
    if (id === undefined) {
      delete c.latestChange;
      return;
    }
    const entry = requests.get(id);
    if (entry?.status !== "running") throw new UserError("Check the configuration receipt first.");
    const item = { id, action: entry.action, time: Date.now() };
    c.changes = [item, ...(c.changes || [])].slice(0, 128);
    c.latestChange = id;
  }
  async function run(route, body, execute) {
    const { changeId, action } = body;
    if (changeId === undefined) return execute();
    if (!actions.has(action) || (action === "update") !== (route === "settings"))
      throw new UserError("Choose a configuration operation.");
    if (check(changeId).status !== "unreceived")
      throw new UserError("This attempt is already recorded. Check its status before continuing.");
    const entry = { status: "running", action };
    reserve(changeId, entry);
    try {
      const result = await require("./operation-backups").exclusive(directory, () => {
        // A separate local host may have committed while this one was waiting.
        if (check(changeId).status !== "running") throw new UserError("Check the saved configuration.");
        return execute();
      });
      entry.status = "saved";
      return result;
    } catch (error) {
      // The atomic settings replacement can succeed before rendering or
      // releasing the lock fails. Only pre-publication errors are rejections.
      entry.status = "unknown";
      let outcome;
      try {
        outcome = check(changeId).status;
      } catch {
        throw new Error("Check status when settings are readable again.");
      }
      if (outcome === "saved" || outcome === "newer") {
        entry.status = "saved";
        throw new Error("Check status before editing saved settings.");
      }
      entry.status = "rejected";
      throw error;
    }
  }
  return { status, run, commit };
};
