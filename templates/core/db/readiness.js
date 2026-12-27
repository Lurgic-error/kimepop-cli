// The process can be alive while its store is unavailable. Return only a
// boolean, never driver errors, connection details or a row from the store.
module.exports = function readiness({ mongoose, ready }) {
  let pending;
  async function probe() {
    if (ready) return ready() && require("./sql").checkReady();
    const connection = mongoose.connection;
    if (connection.readyState !== 1 || !connection.db) return false;
    const db = connection.db;
    const result = await db.command({ ping: 1 }, { timeoutMS: 1500 });
    return result?.ok === 1 && connection.readyState === 1 && connection.db === db;
  }

  return async function check(_req, res) {
    if (!pending) {
      // A pool may stall before its query timer starts. Bound the response,
      // but keep one attempt until it settles so probes cannot fill the pool.
      let timer;
      const attempt = probe().catch(() => false);
      const deadline = new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), 2000);
      });
      pending = Promise.race([attempt, deadline]);
      attempt.then(() => {
        clearTimeout(timer);
        pending = undefined;
      });
    }
    const success = (await pending) === true;
    res.set("Cache-Control", "no-store").status(success ? 200 : 503).json({ success });
  };
};
