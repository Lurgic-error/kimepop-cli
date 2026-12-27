// Optional compatibility checks. The isolated full GUI run always uses Chromium.
const { chromium, firefox, webkit } = require("playwright");
const engines = { chromium, firefox, webkit };
const name = process.env.KIMEPOP_GUI_ENGINE || "chromium";
if (!Object.hasOwn(engines, name)) throw Error("Choose chromium, firefox or webkit for the GUI checks.");
// Option+Tab includes buttons and checkboxes in macOS WebKit keyboard traversal.
const fullTab = name === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
// macOS 27 may deny a directly launched Firefox access to its normal app
// data even with a fresh Playwright profile (Mozilla bug 2060476). Keep
// app data local to the browser process, including concurrent test launches.
async function launchLocalFirefox(options = {}) {
  const fs = require("node:fs");
  const base = require("node:os").tmpdir();
  const folder = fs.mkdtempSync(require("node:path").join(base, "kp-firefox-"));
  const cleanup = () => fs.rmSync(folder, { force: true, recursive: true, maxRetries: 3 });
  try {
    const browser = await firefox.launch({
      ...options,
      env: { ...(options.env || process.env), MOZ_APP_DATA: folder },
    });
    browser.once("disconnected", cleanup);
    return browser;
  } catch (error) {
    cleanup();
    throw error;
  }
}
const browserType = name === "firefox" && process.platform === "darwin"
  ? { name: () => firefox.name(), launch: launchLocalFirefox }
  : engines[name];
module.exports = { browserType, fullTab };
