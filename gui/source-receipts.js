// A review authorizes exactly one application in its original private
// project session. Browsers keep only the opaque ID across reloads.
const { UserError } = require("../utils/project");

module.exports = function sourceReceipts(project, chooseCopyParent, chooseImport) {
  const attempts = new Map();
  function reject(entry, message) {
    if (entry?.state === "ready") {
      entry.state = "rejected";
      entry.message = message;
    }
  }
  function lookup(id) {
    const attempt = attempts.get(id);
    if (!attempt)
      throw new UserError(
        "This session cannot verify that attempt. Inspect the project and its backup folder.",
      );
    return attempt;
  }
  function status(id) {
    const attempt = lookup(id);
    if (attempt.state === "saved") {
      const latest = project.read();
      return {
        ...latest,
        backup: attempt.backup,
        ...(attempt.restored ? { restored: true } : {}),
        state: latest.revision === attempt.revision ? "saved" : "newer",
      };
    }
    if (attempt.state === "rejected" || attempt.state === "copied") {
      const { kind, copyAvailable, ...result } = attempt;
      return result;
    }
    return { state: attempt.state, count: attempt.count };
  }
  return {
    async review(input) {
      const { revision, design, task } = input;
      const restore = task === "restore-source";
      const importing = task === "import-node";
      const scoped = task === "regenerate-module";
      const specifications = require("./specification-review").isSpecificationTask(task);
      if (specifications && (!project.reviewSpecifications || typeof revision !== "string" ||
          Object.keys(input).length !== 2))
        throw new UserError("Choose a saved Go service and review its specifications without extra options.");
      if ((scoped || Object.hasOwn(input, "module")) &&
          (!scoped || !project.reviewModule || typeof revision !== "string" ||
           typeof input.module !== "string" || Object.keys(input).length !== 3))
        throw new UserError("Choose one saved module in the active service. No design or extra options are accepted.");
      if (importing && (!chooseImport || !project.reviewNode || typeof revision !== "string" ||
          Object.keys(input).length !== 2))
        throw new UserError("Open a standalone Go service with the desktop folder chooser to import modules.");
      if (restore || Object.hasOwn(input, "receipt")) {
        if (!restore || !project.reviewRestore || typeof input.receipt !== "string" ||
            typeof revision !== "string" || Object.keys(input).length !== 3)
          throw new UserError("Choose the latest source save in this project session.");
      }
      // Opening a code excerpt grants no permission to apply it. It must
      // also leave an existing, reviewed source transaction untouched.
      if (Object.hasOwn(input, "inspect")) {
        if (task !== undefined && task !== "generate")
          throw new UserError("Inspect generated declarations separately from framework tasks.");
        return project.inspect(revision, design, input.inspect);
      }
      project.sourceHistory?.checkPublication?.();
      // Starting another review invalidates the project's earlier staged copy.
      for (const attempt of attempts.values()) reject(attempt, "A later review replaced this staged change.");
      const review = specifications
        ? await project.reviewSpecifications(revision, task)
        : scoped
        ? await project.reviewModule(revision, input.module)
        : importing
        ? await project.reviewNode(revision, chooseImport)
        : restore
        ? project.reviewRestore(revision, input.receipt)
        : await project.review(revision, design, task);
      if (review.files.length) {
        project.compareReview?.(review.id, review.files, project.sourceHistory);
        const kind = task === "workspace" ? design.operation : task || "generate";
        const copyAvailable = !!chooseCopyParent && !restore && !review.deadlineRemoval &&
          (project.isWorkspace ? kind !== "rollback-module" : project.canCopy?.());
        if (copyAvailable) review.copyAvailable = true;
        attempts.set(review.id, { state: "ready", revision, kind, draft: design, count: review.files.length, copyAvailable });
        if (attempts.size > 32) attempts.delete(attempts.keys().next().value);
      }
      return review;
    },
    status,
    cancel(id) {
      // Cancellation can win only before the host accepts the write. A
      // delayed original request then finds this ID irrevocably rejected.
      reject(lookup(id), "The pending apply was cancelled. It did not run.");
      return status(id);
    },
    busy(id) {
      reject(attempts.get(id), "Another project was generating. Review your changes again.");
    },
    apply(id, copy = false) {
      const attempt = lookup(id);
      if (attempt.state === "rejected") throw new UserError(attempt.message);
      if (attempt.state !== "ready") return status(id);
      if (copy && !attempt.copyAvailable)
        throw new UserError("Open a complete project or workspace on a desktop to publish a separate copy.");
      attempt.state = "running";
      let settle;
      const rejected = error => {
        attempt.state = "unknown";
        // A failed restore may have left partial changes. Never turn an
        // ambiguous disk outcome into authorization for a fresh attempt.
        let unchanged = error instanceof UserError && error.beforeWrite;
        if (!unchanged && !copy) {
          try {
            unchanged = project.read().revision === attempt.revision;
          } catch {
            // A corrupt or inaccessible checkout cannot prove rollback.
          }
        }
        if (unchanged) {
          // Only the original revision proves an interrupted publication was
          // reversed. An unavailable history store must stay unconfirmed.
          try { settle?.("rejected"); } catch {}
          attempt.state = "rejected";
          attempt.message =
            error instanceof UserError
              ? error.message
              : "The source files did not change. Check the project and backup folder before reviewing again.";
          throw new UserError(attempt.message);
        }
        throw Error("Source outcome unknown");
      };
      const saved = result => {
        if (copy) {
          attempts.set(id, {
            state: "copied", count: attempt.count, folder: result.folder, files: result.files,
            revision: attempt.revision, draft: attempt.draft,
          });
          return status(id);
        }
        attempts.set(id, { state: "saved", revision: result.revision, backup: result.backup, restored: result.restored });
        return { ...result, state: "saved" };
      };
      // Choose once on this computer. A copy has its own destination and
      // never registers an in-place save / rollback on the original.
      if (copy) {
        const publish = async () => {
          let destination;
          try {
            destination = await chooseCopyParent();
            if (!destination) throw new UserError("Folder selection cancelled. No copy was published.");
            project.assertSelection?.();
            project.sourceHistory?.checkPublication?.();
            if (project.operations?.active() || project.workspaceActivity?.())
              throw new UserError("Wait for the workspace operation to finish before publishing a copy.");
          } catch (error) {
            throw Object.assign(error instanceof UserError ? error : new UserError("Check the selected folder and review again."), { beforeWrite: true });
          }
          return project.apply(id, undefined, destination);
        };
        return publish().then(saved, rejected);
      }
      let result;
      try {
        result = project.apply(id, project.sourceHistory
          ? (changes) => (settle = project.sourceHistory.begin(id, attempt.kind, changes))
          : undefined);
      } catch (error) {
        return rejected(error);
      }
      return result instanceof Promise ? result.then(saved, rejected) : saved(result);
    },
  };
};
