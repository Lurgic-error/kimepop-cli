# Build and check a saved Go service

Open the service and choose **Console → Releases & deployment**. Finish any running operation and stop the managed development server. Apply source edits before you build. The console uses the saved revision on disk.

The following tools apply to a saved Go service opened directly on its trusted host. A tenant deployment or a workspace approval link has a narrower scope. Node.js keeps its existing signed source ZIP, review and deployment controls. The additional commands below run through the Go CLI.

## Download a developer build

**Developer builds** offers two outputs for the operating system and architecture of the console host.

| Choose | Native command | Download |
|---|---|---|
| Build binary | `kimepop-go build` | The executable named after the service, with `.exe` on Windows |
| Package ZIP | `kimepop-go package` | A ZIP containing the executable and `SHA256SUMS` |

1. Review the name, service and saved revision. Confirm the build.
2. Follow **Release activity**. If the reply is interrupted, choose **Check status**. This checks the same operation ID.
3. Choose **Download** on the matching row. The host compares the private file with its stored checksum and size. The browser repeats both checks before starting the download.
4. When you need to rebuild, choose **Remove** on that row. Confirm the file, size, revision and digest. This deletes one private build. Existing downloads, signed releases and project files remain unchanged.

These are unsigned development outputs. They cannot serve as signed artifacts, approvals or runner input. The native command runs in a temporary copy and uses cached Go dependencies. It leaves project-owned files in `bin/` intact. A missing dependency, invalid toolchain or failed checksum stops publication. The console retains one binary and one ZIP per project, each up to 96 MiB. A new revision requires a new build. Downloading older or altered bytes is blocked.

The host stores these private copies in its project-specific `developer-builds` directory. If the source folder has been replaced or private storage was interrupted, return to the original folder and check the host’s private storage. Keep the existing registry and file evidence together during recovery.

## Run a signed release check

Build a signed release with the normal operator configuration. In **Signed artifacts**, choose **Release checks** on the intended version. Review the target, commit and artifact fingerprint before choosing **Run check**. A review expires after three minutes. A changed target, active service, operator switch, source edit or stale review blocks a new run.

| Check | CLI | Required evidence |
|---|---|---|
| Database preflight | `release preflight` | Clean signed source, matching database driver, existing configured store and applied migrations |
| Smoke test | `release smoke` | Health and readiness report success and the signed commit |
| After deployment | `release post-deploy` | Matching, confirmed deployment and the same two service responses |
| After rollback | `release post-rollback` | Matching, confirmed rollback and those responses from the earlier release |

The host rechecks signatures through the Go CLI. Service probes verify the selected commit in a detached local checkout. You can check an earlier release while keeping the developer checkout on a newer commit. The earlier commit must still be available locally. These checks do not start the service, grant approval, invoke the runner, publish files or perform a rollback.

The two post-release checks use the latest runner attempt for the selected project and environment. Its action, version, folder, commit and artifact digest must match. A newer unresolved attempt blocks an older result. **Check outcome** can attach an independently signed result to its exact attempt. For a reconciled attempt, the console rechecks the applied result, independent key, original approval and stored dispatch receipt. A rejected outcome, missing proof or changed identity blocks the check. A direct **Smoke test** remains available without asserting a deployment outcome.

Open the row in **Release activity** to inspect its receipt. A failed check means the console could not establish the requested evidence. It does not change the state of the deployed service. Investigate a failed health response or a different revision before deciding what action is appropriate.

## Private operator configuration

Use the private project state directory under `KIMEPOP_GUI_HOME` or `~/.kimepop/console`. The existing directory name is the lowercase SHA-256 digest of the absolute canonical project root. Keep state outside the project. Only the operator should have access. Use mode `0700` for directories and `0600` for each regular file on systems with Unix permissions. Symbolic and hard links are refused.

For service probes, provision `release-probe.json` in that directory with exactly three fields. The example describes an isolated local test service. Substitute the reviewed service name, environment label and actual listening port.

```json
{
  "project": "desk",
  "environment": "local",
  "origin": "http://127.0.0.1:42310"
}
```

The **environment** label must match the runner receipt for a post-release check. The console accepts a literal `127.0.0.1` origin with a port from 1024 through 65535. Supply only the origin. Paths, embedded credentials, alternate host spellings, additional keys and remote endpoints are refused. The CLI requests `/health` and `/ready` and checks their `X-Kimepop-Revision` headers. Redirects do not provide valid evidence.

For an enterprise release, use HTTPS with mutual TLS and provision three additional private files in the same directory.

| File | Role |
|---|---|
| `release-client.pem` | Client certificate for the probe |
| `release-client.key` | Corresponding private key |
| `release-ca.pem` | Trusted CA for the intended local service |

The native probe requires TLS 1.3 and checks that the server requires the client certificate. The host stages approved inputs privately for the check. Credential bytes and filesystem paths are excluded from the review and receipt.

Database preflight uses the existing console database and identity settings. It accepts a regular existing SQLite file or an explicitly local database on `127.0.0.1` with an explicit nonprivileged port. PostgreSQL accepts a direct URL with optional `sslmode=disable`, `require` or `verify-full`. Go MySQL uses `tcp(127.0.0.1:PORT)` and optional `parseTime=true`. MongoDB requires `directConnection=true`. Use a dedicated database. Enterprise checks require the reviewed JWT issuer, audience and tenant. Resolve any environment conflict before continuing.

## Export the extension catalog

On a saved Go service, open **Console → Extensions → Signed extensions → Download docs**. The console runs `kimepop-go extension docs` for the installed catalog. It offers the exact Markdown bytes as `SERVICE-extensions.md`, up to 1 MiB. Documentation is downloaded as data. The console never renders the extension author's Markdown as HTML.

The download is available with a verified, enabled extension and a valid lock. A changed publisher key, lock, release scope or source revision blocks completion. Correct the saved configuration and refresh. The export leaves the project, lock, extension states and release history intact.

