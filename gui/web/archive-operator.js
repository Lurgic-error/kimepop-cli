import { el, button, modal, panel, downloadFile } from "./ui.js";

const note = (text) => el("p", { class: "adm-note" }, text);
const line = (key, value) => el("div", {}, el("dt", {}, key), el("dd", {}, value));
const when = (iso) => iso.replace("T", " ").replace("Z", " UTC");
function facts(data) {
  const { file, bytes, object, until, sha256, version, retainUntil } = data;
  const extension = /\.([a-z0-9]{1,16})$/i.exec(file)?.[1];
  return el(
    "dl",
    { class: "adm-review-facts" },
    line("File", file),
    line("Type by extension", extension ? extension.toUpperCase() + " file" : "—"),
    line("Size", bytes.toLocaleString("en-US") + (bytes === 1 ? " byte" : " bytes")),
    line("Destination", object),
    line("Retain through", when(until)),
    line("Expected SHA-256", el("code", {}, sha256)),
    version && line(retainUntil ? "Last verified version" : "Expected version", version),
    retainUntil && retainUntil !== until ? line("Stored through", when(retainUntil)) : null,
  );
}

// Keep the page tied to its own local project. A refresh only reads the
// host's receipt. Sending or checking the object always needs a user action.
export function fileArchive(ctx, container, inOrder, refreshActivity) {
  const { signal, request, workspace } = ctx;
  const { revision, design } = workspace;
  let timer, overlay;
  const active = () => container.isConnected && !signal.aborted;
  const api = (action, args = {}) =>
    inOrder(() => request("/archive-operator", { action, revision, ...args }, signal));
  signal.addEventListener(
    "abort",
    () => {
      clearTimeout(timer);
      overlay?.close();
    },
    { once: true },
  );

  function open(title, trigger, children, approve) {
    const close = button(approve ? "Cancel" : "Close guide", null, () => overlay.close());
    const accept =
      approve &&
      button(
        "Lock 1 file",
        "encrypted",
        () => {
          accept.disabled = true;
          overlay.close("lock");
        },
        "primary",
      );
    const dialog = modal(title, el("div", { class: "body" }, ...children), el("footer", {}, close, accept));
    overlay = dialog;
    dialog.className = "adm file-lock-dialog";
    dialog.addEventListener(
      "close",
      () => {
        if (overlay === dialog) overlay = null;
        if (!active()) return;
        if (dialog.returnValue === "lock") approve();
        else if (trigger.isConnected) trigger.focus({ preventScroll: true });
      },
      { once: true },
    );
    // A long confirmation must open at the consequence and file identity.
    if (dialog.scrollHeight > dialog.clientHeight) {
      const title = dialog.querySelector("h2");
      title.tabIndex = -1;
      title.focus({ preventScroll: true });
      dialog.scrollTop = 0;
    } else close.focus();
  }
  function guide(event) {
    open("Set up file archive", event.currentTarget, [
      note(
        "One private file, 1 byte to 5 GiB. A local operator prepares it outside the project. Opening a review sends nothing to storage.",
      ),
      el(
        "ol",
        {},
        el(
          "li",
          {},
          "In this project’s private console directory, create archive-files with owner-only access (0700). Copy the approved file there with mode 0600. Use a simple filename without spaces or slashes.",
        ),
        el(
          "li",
          {},
          "Save archive-operator.json beside that folder with mode 0600. Include project (“" +
            design.name +
            "”), file (name only), sha256 (independently recorded), origin, head, kms and until (UTC).",
        ),
        el(
          "li",
          {},
          "For a new lock, add put. To check an existing object, supply its version instead. Keep signed links and the key ARN in the private profile.",
        ),
        el(
          "li",
          {},
          "Choose Reload file to review. To remove an unsent selection, move the profile out of this directory and reload. Keep the source and profile for any submitted file.",
        ),
      ),
    ]);
  }
  function show(data, focus = false) {
    if (!active()) return;
    const { state } = data;
    const controls = el("div", { class: "adm-actions" });
    const content = el("div", { class: "body" });
    const reload = () => load(true, data.uncertain ? data : undefined);
    const pending = ["preparing", "sending", "checking"].includes(state);
    const feedback = el("p", { role: data.problem ? "alert" : "status", class: "adm-note", tabindex: "-1" });
    if (data.problem) {
      feedback.textContent = data.problem;
      controls.append(button(data.uncertain ? "Check status" : "Reload file", "refresh", reload));
    } else if (state === "empty") {
      feedback.textContent =
        "No file is staged. Prepare one approved file to lock or verify in immutable storage.";
      controls.append(
        button("Set up file archive", "document", guide),
        button("Reload file", "refresh", reload),
      );
    } else {
      feedback.textContent = {
        draft:
          "Draft · The console checks the file against the expected checksum before upload. To clear this selection, move the private profile and reload.",
        unverified: "Ready to verify · Check the existing object without uploading the file.",
        preparing: "Preparing the request. Wait for the local console to start the operation.",
        sending:
          "Sending · The local checksum is checked first. You can return to Audit log while the lock runs.",
        checking: "Checking retention, encryption, file size and checksum. No file will be uploaded.",
        rejected:
          "File check failed before upload. Check the local file, checksum and available disk space, then reload.",
        unknown:
          "Outcome unknown. Check status using the original file and a current signed metadata link. This never uploads the file.",
        verified:
          "Verified · The stored version matches the file, encryption key and compliance retention policy.",
      }[state];
      if (state === "draft") {
        const review = button("Review file lock", "encrypted", () =>
          open(
            "Lock one file",
            review,
            [
              note(
                "Upload 1 file from “" +
                  design.name +
                  "”. Compliance retention prevents deletion of this copy through the date shown. A lock cannot be cancelled after sending.",
              ),
              facts(data),
            ],
            () => submit("put", data),
          ),
        );
        controls.append(button("Reload file", "refresh", reload), review);
      } else if (state === "rejected") {
        controls.append(button("Reload file", "refresh", reload));
      } else if (!pending) {
        if (state === "verified") {
          controls.append(
            button("Save file receipt", "download", () => {
              const { version, bytes, sha256, retainUntil } = data;
              downloadFile(
                "kimepop-file-receipt.json",
                "application/json",
                JSON.stringify({ version, bytes, sha256, retainUntil, mode: "COMPLIANCE" }, null, 2) + "\n",
              );
            }),
          );
        }
        controls.append(
          button(state === "unknown" ? "Check status" : "Verify file", "check", () => submit("verify", data)),
        );
      }
    }
    content.append(feedback);
    if (data.file) content.append(facts(data));
    container.replaceChildren(
      panel("File archive", "encrypted", controls.childElementCount ? controls : null, content),
    );
    if (focus) (controls.lastElementChild || feedback).focus({ preventScroll: true });
    clearTimeout(timer);
    if (pending) timer = setTimeout(() => load(document.activeElement === feedback, data), 900);
  }
  async function submit(action, data) {
    if (!active()) return;
    show({ ...data, state: "preparing" }, true);
    clearTimeout(timer);
    try {
      const next = await api(action, { approval: data.approval, ...(action === "put" && { confirmed: true }) });
      show(next, container.contains(document.activeElement));
    } catch (e) {
      const known = [400, 403, 409, 422].includes(e.httpStatus);
      show(
        {
          problem: known
            ? "The request was refused. Reload the file and check the saved project and destination."
            : "Outcome unknown. Check status to retrieve this attempt without sending again.",
          uncertain: !known,
          approval: data.approval,
        },
        true,
      );
    }
  }
  async function load(focus, prior) {
    if (!active()) return;
    for (const button of container.querySelectorAll("button")) button.disabled = true;
    try {
      const next = await api("review");
      if (prior && prior.approval !== next.approval) throw Error();
      show(next, focus);
      if (prior && ["verified", "unknown"].includes(next.state)) refreshActivity();
    } catch {
      show(
        {
          problem: prior
            ? "Outcome unknown. Restore the original profile and check status."
            : "File review unavailable. Check the private profile, permissions and project, then reload.",
          uncertain: !!prior,
          approval: prior?.approval,
        },
        focus,
      );
    }
  }
  load(false);
}
