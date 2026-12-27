const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// Short-lived, local-only generation receipts contain no payload or paths.
// A known id cannot start a second request. The stream carries the ZIP once.
module.exports = function tracking() {
  const records = new Map();
  return {
    valid(id) { return typeof id === "string" && uuid.test(id); },
    get(id) { return records.get(id); },
    start(id) {
      if (records.size >= 64) records.delete(records.keys().next().value);
      records.set(id, { stage: "generating", completed: 0, total: 0, reused: 0 });
      return (value) => records.set(id, value);
    },
    fail(id, cancelled) {
      if (!id) return;
      const { total, completed, reused } = records.get(id);
      records.set(id, { stage: cancelled ? "cancelled" : "failed", total, completed, reused });
    },
  };
};

