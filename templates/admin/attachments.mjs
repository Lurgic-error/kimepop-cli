import { t, formatValue } from "./i18n.mjs";
import { node, input, button } from "./controls.mjs";

const limit = 8 * 1024 * 1024;
const validFile = (file) =>
  file &&
  typeof file.fileId === "string" &&
  /^[A-Za-z0-9_-]{1,128}$/.test(file.fileId) &&
  typeof file.name === "string" &&
  !/[\\/\x00-\x1f]/.test(file.name) &&
  typeof file.contentType === "string" &&
  Number.isSafeInteger(file.size) &&
  file.size > 0 &&
  file.size <= limit &&
  typeof file.sha256 === "string" &&
  /^[a-f0-9]{64}$/.test(file.sha256);
async function digest(file) {
  const hash = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(hash)].map((n) => n.toString(16).padStart(2, "0")).join("");
}

export function attachments(
  dialog,
  { id, key, canUpload, canDownload, request, trackedWrite, pending, activity, finish },
) {
  const root = "/" + id + "/files";
  const heading = node("div", null, "bar"),
    title = node("h2", t("Files {id}", { id }));
  title.id = "files-title";
  const status = node("p");
  status.role = "status";
  const field = input(t("Choose one file"), "file", "");
  const picker = field.lastElementChild;
  picker.accept = ".txt,.pdf,.jpg,.jpeg,.png";
  const intake = node("div", null, "fields"),
    details = node("span", null, "wide");
  const guide = node(
    "span",
    t(
      "TXT, PDF, JPG or PNG. Up to 8 MiB each and 20 per record. Selection stays local until upload. Upload changes the record version.",
    ),
    "wide",
  );
  field.className = "wide choose-file";
  guide.id = "file-guide";
  details.id = "file-details";
  details.role = "status";
  picker.setAttribute("aria-describedby", guide.id + " " + details.id);
  const list = node("div"),
    actions = node("div", null, "actions wide");
  let working = false,
    changed = false,
    ready = false,
    version,
    amount = 0;
  const close = button(t("Close"), () => {
    if (working || (picker.files.length && !confirm(t("Discard this file selection?")))) return;
    activity(false, false);
    dialog.close();
    finish(changed);
  });
  heading.append(title, close);
  const render = () => {
    const file = picker.files[0];
    const valid = file && file.size > 0 && file.size <= limit && /\.(txt|pdf|jpe?g|png)$/i.test(file.name);
    picker.disabled = !canUpload || working || pending() || !ready || amount >= 20;
    upload.disabled = picker.disabled || !valid;
    remove.disabled = working || !file;
    close.disabled = working;
    list.inert = working;
    activity(working, !!file);
    details.hidden = !file;
    details.textContent = file
      ? [
          file.name,
          file.type || t("Unknown type"),
          t("{count} bytes", { count: file.size }),
          valid ? "" : t("Check the file type and size."),
        ]
          .filter(Boolean)
          .join(" · ")
      : "";
  };
  function start(message) {
    working = true;
    status.textContent = message;
    render();
  }
  function stop() {
    working = false;
    render();
  }
  const remove = button(t("Remove"), () => {
    picker.value = "";
    render();
    picker.focus();
  });
  picker.onchange = render;
  async function download(file) {
    if (!canDownload || working) return;
    start(t("Checking download…"));
    try {
      const blob = await request(root + "/" + file.fileId, "GET", undefined, { binary: true });
      if (blob.size !== file.size || (await digest(blob)) !== file.sha256) throw Error();
      const link = node("a");
      link.download = file.name;
      const url = (link.href = URL.createObjectURL(blob));
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      status.textContent = t("Verified file sent to the browser.");
    } catch (error) {
      status.textContent = error.status ? error.message : t("Could not verify this download.");
    } finally {
      stop();
    }
  }
  async function currentVersion() {
    const { data } = await request("/" + id);
    if (data?.[key] !== id || !Number.isSafeInteger(data.version) || data.version < 1) throw Error();
    return data.version;
  }
  async function read() {
    ready = false;
    version = await currentVersion();
    const { data } = await request(root);
    if (
      !Array.isArray(data) ||
      data.length > 20 ||
      !data.every(validFile) ||
      new Set(data.map((f) => f.fileId)).size !== data.length
    )
      throw Error();
    list.replaceChildren();
    amount = data.length;
    for (const file of data) {
      const row = node("div", null, "bar");
      row.append(
        node(
          "span",
          [
            file.contentType,
            t("{count} bytes", { count: file.size }),
            file.createdAt && formatValue({ type: "timestamp" }, file.createdAt),
          ]
            .filter(Boolean)
            .join(" · "),
        ),
        canDownload
          ? button(t("Download {name}", { name: file.name }), () => download(file))
          : node("strong", file.name),
      );
      list.append(row);
    }
    ready = true;
  }
  function staleParent() {
    ready = false;
    status.textContent = t("The record changed. Close Files and reopen it before uploading.");
  }
  const upload = button(
    t("Upload"),
    async () => {
      if (!canUpload || working || !ready || pending() || upload.disabled) return;
      const file = picker.files[0];
      start(t("Uploading…"));
      let confirmed = false;
      try {
        // Preflight avoids sending the file when we already know the parent
        // changed. The service also checks this version in its transaction.
        if ((await currentVersion()) !== version) return staleParent();
        const hash = await digest(file);
        const form = new FormData();
        form.set("file", file);
        await trackedWrite(async () => {
          const { data } = await request(root, "POST", form, { parentVersion: version });
          if (!validFile(data) || data.name !== file.name || data.size !== file.size || data.sha256 !== hash)
            throw Error();
        });
        picker.value = "";
        confirmed = changed = true;
        await read();
        status.textContent = t("Uploaded and verified.") + " " + t("Version {version}", { version });
      } catch (error) {
        if (!confirmed && error.status === 409) return staleParent();
        status.textContent = confirmed
          ? t("Upload confirmed. Reopen Files to refresh the list.")
          : pending()
            ? t("Save outcome unknown. Check with the service owner before submitting another change.")
            : error.status
              ? error.message
              : t("Could not prepare the file. Nothing was sent.");
      } finally {
        stop();
      }
    },
    "primary",
  );
  actions.append(remove, upload);
  intake.append(guide, field, details, actions);
  dialog.replaceChildren(heading, status, ...(canUpload ? [intake] : []), list);
  dialog.oncancel = (e) => {
    e.preventDefault();
    close.click();
  };
  dialog.onclose = () => dialog.replaceChildren();
  dialog.showModal();
  start(t("Loading files…"));
  read()
    .then(
      () =>
        (status.textContent =
          t("Version {version}", { version }) +
          " · " +
          (amount === 1 ? t("1 file") : t("{count} files", { count: amount }))),
    )
    .catch((e) => (status.textContent = e.status ? e.message : t("Could not read the file list.")))
    .finally(stop);
}
