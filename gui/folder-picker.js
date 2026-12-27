const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs");
const path = require("node:path");
const { UserError } = require("../utils/project");
const warning = "Open a trusted Kimepop project or workspace. Generation can execute code from this folder.";

// The request can only summon a native picker. Paths and executable arguments
// are never taken from the browser, the project or a local node_modules bin.
function installed(platform, env, exists, warning) {
  if (platform === "darwin" && exists("/usr/bin/osascript"))
    return ["/usr/bin/osascript", ["-e", 'POSIX path of (choose folder with prompt "' + warning + '")']];
  if (platform === "linux" && (env.WAYLAND_DISPLAY || env.DISPLAY)) {
    if (exists("/usr/bin/zenity"))
      return ["/usr/bin/zenity", ["--file-selection", "--directory", "--title=" + warning]];
    if (exists("/usr/bin/kdialog"))
      return ["/usr/bin/kdialog", ["--title", warning, "--getexistingdirectory"]];
  }
  if (platform === "win32" && /^[a-z]:\\[^\\/:*?"<>|]+$/i.test(env.SystemRoot)) {
    const exe = path.win32.join(env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    if (exists(exe))
      return [
        exe,
        [
          "-NoLogo",
          "-NoProfile",
          "-NonInteractive",
          "-STA",
          "-Command",
          [
            "$ErrorActionPreference = 'Stop'",
            "Add-Type -AssemblyName System.Windows.Forms",
            "[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)",
            "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
            "$dialog.Description = '" + warning + "'",
            "$dialog.ShowNewFolderButton = $false",
            "try { if ($dialog.ShowDialog() -eq 'OK') { [Console]::WriteLine($dialog.SelectedPath) } } finally { $dialog.Dispose() }",
          ].join("; "),
        ],
      ];
  }
  return null;
}

module.exports = function folderPicker({
  platform = process.platform,
  env = process.env,
  exists = fs.existsSync,
  run = promisify(execFile),
  purpose = "open",
} = {}) {
  const copy = purpose === "source-copy";
  const selection = installed(platform, env, exists, copy
    ? "Choose a private parent folder for a new source copy. The original project stays unchanged."
    : purpose === "go-init"
    ? "Choose an empty project folder for Go. Review the files in Kimepop before creating them."
    : purpose === "node-import"
    ? "Choose a standalone Node.js project to review its public modules. Its files will stay unchanged."
    : warning);
  if (!selection) return null;
  const [file, args] = selection;
  return async () => {
    try {
      const { stdout } = await run(file, args, { timeout: 120000, maxBuffer: 65536, shell: false });
      const directory = stdout.replace(/\r?\n$/, "");
      if (platform === "win32" && !directory) return null;
      if (
        /[\r\n\0]/.test(directory) ||
        !(platform === "win32" ? /^[a-z]:\\/i.test(directory) : path.posix.isAbsolute(directory))
      )
        throw Error();
      return directory;
    } catch (error) {
      if (platform === "darwin" && error.stderr?.includes("(-128)")) return null;
      if (platform === "linux" && error.code === 1 && !error.stderr?.trim()) return null;
      if (copy || purpose === "node-import" || purpose === "go-init") throw new UserError("Could not choose a folder. Check the desktop session and review again.");
      throw new UserError(
        "Could not use the folder picker. Use the terminal command to open a trusted project.",
      );
    }
  };
};
