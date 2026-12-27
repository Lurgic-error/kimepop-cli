# Connect one service to an OpenID Connect provider

An operator registers the API with an identity provider. In Kimepop a developer chooses which of the operator’s allowed permissions the service accepts. A provider must still issue a valid access token and confirm the current grants. The API enforces its own record, tenant, purpose and workflow rules.

Open a generated service in the full project builder. Select **IAM → Users & authentication → Set up OpenID Connect** to download the blank template, check this computer or review a staged profile. You can still copy the service commands. Keep provider credentials out of designs, arguments, screenshots, environment forms and source code.

## Choose a compatible service

| Service | Database | Before provisioning |
|---|---|---|
| Dedicated Node.js consumer | SQLite, PostgreSQL, MySQL or MongoDB | Install the exact dependencies for the current generated access verifier. For older sources review `kimepop upgrade-iam --dry-run`. |
| Dedicated Go enterprise consumer | SQLite or PostgreSQL | Review generated verifier files and [enterprise requirements](GO.md#enterprise-identity-and-service-controls). Prepare mutual TLS, revocation storage and the required enterprise settings. |

Keep local IAM, workspace identity bindings, local tenant deployments and competing authentication settings separate. A modified or outdated verifier needs manual review. Back up source and settings before an upgrade. Do not overwrite custom handlers.

## Install a private profile

Run these commands from the root of the generated service. The drawer shows `kimepop-go` for Go enterprise and `kimepop` for Node.js. Both launchers use the same profile validation for either supported runtime.

| Task | Go launcher | Node.js launcher |
|---|---|---|
| Show the required fields | `kimepop-go oidc-profile --template` | `kimepop oidc-profile --template` |
| Receive private JSON on standard input | `kimepop-go oidc-profile --install` | `kimepop oidc-profile --install` |
| Check the installed profile locally | `kimepop-go oidc-profile --check` | `kimepop oidc-profile --check` |

The Go command needs Node.js and the matching Kimepop CLI on the operator's trusted `PATH`. An operator can set `KIMEPOP_NODE_CLI` to the absolute path of that installation's `bin/cli.js`. Install the companion outside the service. The launcher checks the package, design and setup guide before passing the input to the companion. This compatibility check assumes a trusted installation. If it fails, correct the installation or use the matching Node.js command directly. Earlier Go launchers can use the Node.js commands in the right column.

Set `KIMEPOP_GUI_OIDC_DIR` to the absolute path of an operator-owned directory outside all project trees. Use mode `0700` on Unix and restrict access to the operator on Windows. Do not share this directory with untrusted processes or commit it. The operator and console must see the same service path and profile directory.

Run `--template` to print the required JSON fields. Prepare those values in your secret manager. Review the [provider requirements](PLATFORM-OIDC.md) before installation.

| Setting | Required value |
|---|---|
| `AUTH_MODE` and `OIDC_DISCOVERY` | The strings `jwt` and `true`. |
| `JWT_ISSUER` | The exact HTTPS issuer identifier, including the realm if required. Omit a trailing slash. |
| `JWT_AUDIENCE` | The intended API audience. |
| `TENANT_ID` and `SERVICE_PURPOSE` | The tenant and purpose for this service. |
| `KIMEPOP_OIDC_CLIENT_ID` | A confidential client distinct from the API audience. |
| `KIMEPOP_OIDC_CLIENT_SECRET` | 32–4096 printable ASCII characters without spaces. Supply it only in the private input. |
| `KIMEPOP_OIDC_PERMISSIONS` | 1–128 distinct business operations separated by single spaces. Use the permission registry for exact names. |
| `KIMEPOP_OIDC_ASSIGNED_MODULES` | Optional for Node.js. Name only [modules with assigned record access](PLATFORM-OIDC.md#assigned-records-in-nodejs). Review each assignment check and a matching operation in Environment. Keep record IDs out of the profile. |

Optional settings include `SERVICE_SUBJECTS` for machine identities and `KIMEPOP_OIDC_REDIRECT_URI` for a trusted host’s sign-in adapter. Go enterprise can pin a separate issuer CA file with `KIMEPOP_OIDC_CA_FILE`. Never put the service’s private TLS key in the profile.

Pipe the completed environment object directly from the approved secret manager to the selected `--install` command. The CLI accepts up to 64 KiB of UTF-8 JSON including the service identity it adds. Use exactly one mode. Interactive entry, credential arguments and repeated options are rejected. The filesystem must support hard links. Creation is exclusive, so racing installs cannot replace an existing profile. If a terminal response is lost, run `--check` in the same directory before attempting another install.

Run `--check` to validate the local profile only. It neither contacts the provider nor saves a permission decision. The stored file is an owner-only regular file named with the SHA-256 of the canonical service path in UTF-8 and the suffix `.json`. Its contents bind the canonical root, service name, runtime, database and private environment. On Unix use mode `0600`. A moved or renamed service needs a matching reviewed profile.

### Install from the console

This optional route lets an operator stage a profile and a developer confirm it. Both use the same trusted computer. The browser never receives the private JSON.

1. Start the console with the private profile directory in `KIMEPOP_GUI_OIDC_DIR`. Use **Download blank template** for the exact field names. Fill in the values in a secret manager.
2. Under that directory, create a directory called `pending` with access limited to the owner. The parent and the pending directory must be outside all projects. For **only** the CLI install process, point `KIMEPOP_GUI_OIDC_DIR` at that pending directory. Pipe the completed JSON to the matching install command from the service root. Keep the console pointed at the parent.
3. Choose **Check local profile**, then **Review staged profile**. Read the service name and permissions. **Install profile** publishes one private copy without replacing an existing profile. The review expires after five minutes. Changing the source, configuration, trust root or private input requires a fresh review.
4. If a reply was lost, return to **Users & authentication → Check provider status → Check status**. A status lookup cancels an install that has yet to start. After a confirmed installation the operator can remove this service’s staged copy. Confirm the final profile with `--check` first.
5. Select **Open environment**. Installation leaves every grant unselected. A local profile check does not contact the identity provider.

See the browser and live service evidence.

## Review permissions and start the service

1. Launch `kimepop gui` with the same `KIMEPOP_GUI_OIDC_DIR`. Keep all `KIMEPOP_OIDC_*` settings out of the console’s shared launch environment.
2. For Go enterprise, configure the API certificate and keys separately with `TLS_CERT_FILE`, `TLS_KEY_FILE` and `TLS_CA_FILE`. For the console client use `KIMEPOP_CONSOLE_CA`, `KIMEPOP_CONSOLE_CERT` and `KIMEPOP_CONSOLE_KEY`. Keep the provider trust root separate from the service and client identities.
3. Open the service, then **Environment → OpenID Connect**. Filter permissions, select the smallest required set and choose **Review settings**. Check the named service and all additions and removals, including selections hidden by a filter. Choose **Save settings**. If the response is lost, choose **Check status**.
4. Run the service’s reviewed migrations. Start or restart its managed API. The console rechecks the profile before launch. Only the API gets the private provider credentials. Go enterprise migration identity uses the reviewed tenant and audience.
5. Choose **Use token** and supply an access token issued for this API. Verify an allowed read and a denied operation against synthetic records. Withdraw a test grant with the issuer and check that access changes. Check both the HTTP response and the stored record.

**Saved** confirms the console choice. Provider connectivity, permission to access a particular record and live revocation require actual requests. The operator’s provider manages accounts, sign-in and MFA. This console flow does not host a browser redirect or edit an external directory.

### Limit access to people

When the private profile reserves one or more service subjects, **OpenID Connect** shows their count. **Require human sign-in** starts checked for a new review. Keep it checked to deny all those services while accepting authorized people with current multifactor evidence. Clear it only when the named consumer must accept machine requests. Review the service identity count and selected operations together, then save and restart. The issuer must still authorize every request. The list of subject IDs stays private.

Existing approvals keep their prior behavior until reviewed. The restriction preserves every reserved machine ID, including when the provider presents the same ID as a person. Removing the IDs from the profile would remove this protection. To change the list itself, have the operator rotate the profile. Stop the service first.

Older generated consumers continue to use their existing permissions. Upgrade before restricting a service to people. The console blocks startup if a restricted service is rolled back to a verifier that cannot enforce the restriction. The environment form derives the setting from your review. Keep `KIMEPOP_OIDC_REQUIRE_HUMAN` out of private profile files and the console’s own launch environment.

## Rotation and recovery

Stop the managed API before rotating the profile. Preserve the previous approved source and configuration securely. Prepare the replacement in an operator-controlled location, keep its service binding, and use an atomic replacement on the same filesystem. Run `--check`, reopen Environment and review the complete permission set again. Any profile change invalidates the previous selection, including replacement of the client secret or the pinned Go CA. A missing, invalid or conflicting profile blocks launch after configuration. Removing the file alone does not change the authentication method. Configuration changes do not revoke tokens in an already running process.

If a rollout fails, keep protected traffic paused, restore the matching approved source, dependencies, trust settings and private profile, then check the local profile and review access again. Coordinate revocation with the issuer. Test a permitted request and a denied request before resuming traffic.

## Verify locally

Use the [GUI test kit](GUI.md#repeat-the-local-gui-checks) with dependencies matching the current generated manifest. Set `KIMEPOP_GUI_TEST_GO` and `KIMEPOP_GO` to the rebuilt CLI. The fixtures create disposable services and an HTTPS issuer on loopback.

```sh
node --test --test-concurrency=1 tests/oidc-profile-companion.cjs
node --test --test-concurrency=1 tests/enterprise-oidc-settings.cjs tests/oidc-settings.cjs tests/oidc-provider.cjs
for browser in chromium firefox webkit; do
  KIMEPOP_GUI_ENGINE="$browser" node --test --test-concurrency=1 tests/browser/oidc-settings.cjs
done
for driver in postgres mysql mongodb; do
  KP_PRIVATE_OIDC_DB="$driver" node --test --test-concurrency=1 --test-name-pattern="the browser selects a permission" tests/browser/oidc-settings.cjs
done
```

For the last loop supply the private fixture database binaries described in the field [verification guide](PLATFORM-FIELD-VISIBILITY.md#reproduce-the-acceptance-checks). PostgreSQL covers both runtimes. MySQL and MongoDB exercise the Node.js consumer. Use SQLite for the browser loop. The clipboard check uses a page-local substitute so it never touches the operator’s clipboard. The tests do not use a deployed provider.
