# Temporary access for local IAM

Use temporary access when someone needs a business permission for a limited time. A requester chooses a role, a recipient and an end time. A different reviewer approves it. The recipient keeps their ordinary roles throughout.

## Give someone access

1. Open the **issuer** in the workspace. For embedded IAM this is the application itself. For standalone IAM open the identity service. Use a configured local JWT issuer with a database and account policy. An external identity provider remains responsible for its own grants.
2. Under **Account policy**, choose **Add temporary role**. Pick individual business permissions or inherit another temporary role. The policy is private to the issuer. It does not belong in the design ZIP. Refresh the workspace permission catalog if a consumer operation is missing.
3. Choose the review interval. A value of zero means one initial approval. A positive value pauses access if the next review is overdue. Choose **Review settings**, save and restart the issuer. For an environment-managed policy, update the original private configuration instead.
4. Sign in to the running issuer and choose **Users & authentication → View user → Temporary access**. Select **Request access**, choose the role, enter the start delay and duration in hours and supply a case reference. Use a case ID without personal details. Check the user ID, permissions and local start and end times before submitting.
5. A reviewer other than the requester or recipient opens the same user and chooses **Approve access**. The recipient signs in again or refreshes their session after the grant starts. Approval does not override tenant, record, field or workflow restrictions.
6. Choose **Review access** for a periodic review. This records a case reference and keeps the original end time. Choose **Revoke access** to withdraw a pending request or remove an approved grant. This does not remove a separate permanent or temporary grant.

If the result is uncertain, use **Check status**. The console stores the attempt reference for this tab. Check the assignment and issuer audit before retrying a write. A changed assignment requires a fresh review. Read access alone never renews a grant.

## Permissions and limits

The console requires a signed-in, session-bound account on the issuer with access to read the recipient in the user directory. Grant specific operations to trusted accounts.

| Action | Authority |
| --- | --- |
| Request | `user:delegate` and each requested permission from ordinary grants |
| Inspect | `user:reviewAccess` |
| Approve | `user:approveGrant` and inspection permission in the console |
| Reconfirm | `user:renewGrant`, periodic reviews enabled and inspection permission in the console |
| Revoke | `user:revokeGrant` and inspection permission in the console |

Temporary roles use up to 128 explicit operation names, including inherited permissions. The policy allows 64 roles and each recipient can have 64 unexpired assignments. Circular or missing parents, wildcards and protected namespaces for users, roles, sessions, authentication, console operations and workflow authority are denied. A start delay and duration together cannot exceed 90 days. A review interval can be 0–90 days.

The issuer checks the original delegator's ordinary authority, role scope, review and time window when resolving a session. A recipient cannot delegate a permission obtained solely through a temporary grant. Loss of authority suspends its effect. **Revoke the assignment** if it must remain withdrawn after the delegator regains access or the previous role definition is restored. A changed permission set requires a new request. An approved badge records the decision, not the outcome of a particular API request. Expired grants leave the active list. The audit retains the history.

The console supports standard requests and reviews. Go's separate emergency access policy is configured by the operator and is outside this request flow. The console never issues a provider credential, modifies a remote identity provider, or adds access to an unselected database. These controls do not change JWT lifetimes or grant approval to deploy a service.

## Existing projects and rollback

Stop the issuer and back up its source, private settings, signing and factor keys, and database. A source upgrade alone enables no temporary role.

- For a previous generated Node.js issuer use **Users & authentication → Review IAM upgrade**, or inspect and apply `kimepop upgrade-iam --dry-run` and `kimepop upgrade-iam`. Check `kimepop doctor` and the generated permission registry before restarting. The previous stock session-bound issuer can keep its existing account policy during review. Mixed or authored guards require explicit source reconciliation. The upgrader refuses to replace them.
- For Go, review `kimepop-go upgrade --dry-run` and follow the [Go upgrade checks](GO.md#import-and-upgrade). The current issuer sends an empty permissions array when the user has no grants. Older tokens with a null permission list still fail strict consumer validation. Sign in again after upgrading the issuer. A paired consumer should then return HTTP 403 for a valid session without permission and HTTP 401 for an anonymous request.

To retire the feature, revoke outstanding assignments before removing the roles and restarting the issuer. If rolling back source, restore its matching policy and key material together. Reconcile sessions and audits before resuming writes. Never clear MFA settings or change permanent roles to force access.

## Local checks

Use the [private GUI verification setup](GUI.md#repeat-the-live-gui-checks), a disposable home, a local Go generator and the generated Node.js dependencies. The MongoDB check starts a private single-node replica set. Run it on an isolated machine with no external MongoDB URI. The SQL profile creates separate databases and service users with data privileges only.

```sh
go test -p 1 -count=1 ./internal/application -run '^Test(TemporaryRolesExcludeProtectedAuthority|AssignmentReview|PeriodicReview|IAMEmptyPermissionArrays|NodeLoginAndRotation)$'
node --test --test-concurrency=1 tests/integration/delegation-upgrade.cjs tests/integration/delegation.cjs
KP_TEST_DELEGATION_MONGO=1 node --test tests/integration/delegation.cjs
scripts/verify-gui-live.sh --sql-iam
node --test --test-concurrency=1 tests/browser/workspace-access-live.cjs
scripts/verify-gui-live.sh --workspace-iam
for engine in chromium webkit firefox
do
  KIMEPOP_GUI_ENGINE="$engine" node --test --test-concurrency=1 tests/browser/temporary-access.cjs || exit 1
done
```

The service tests use real generated requests. They race approvals, inspect committed audit counts, inject a failed audit write to verify transaction rollback, wait for expiry and remove ordinary authorization.

The embedded browser test generates an issuer for each runtime with private SQLite, submits policy and access decisions through the console and checks protected requests. It deliberately loses one browser response after the service commits and verifies recovery without resending. The standalone test pairs a Go issuer with a Node.js consumer and then reverses their roles. It checks the initial denial, independent approval, a fresh sign-in and immediate withdrawal at the consumer. Run it directly with SQLite or use the workspace profile for PostgreSQL, MySQL and MongoDB. The earlier [role inspector checks](PLATFORM-GRANT-INSPECTOR.md) cover directory and service selection separately.

## Release note · 24 December 2026

Local Go and Node.js issuers now support reviewed temporary business roles in the console. Requests, approvals, time limits and revocation work for both embedded and separate services. Existing projects require a compatible issuer and an explicit policy. A recipient must refresh their session to obtain approved access. Revocation takes effect on the next protected request.

The [embedded journey](../tests/browser/temporary-access.cjs) passed six cases across Chromium, WebKit and Firefox. Both [standalone pairings](../tests/browser/workspace-access-live.cjs) passed in Chromium on SQLite. The [Node.js service tests](../tests/integration/delegation.cjs) passed two cases per engine on SQLite, PostgreSQL 16.16, MySQL 8.4.13 and MongoDB 8.0.10. Reviewed upgrades preserved authored work in both runtimes. The [Go profile regression](../internal/application/empty_permissions_test.go) checks empty grants before assignment and after withdrawal.

| Check | Verdict | Observed result |
|---|---|---|
| B1 | Met | Role rows reached both sides of the panel in the 1440 px policy view. |
| B2 | Met | Pointer filtering and keyboard selection worked. Escape closed the role list and restored trigger focus. |
| B3 | Not applicable | This change adds no segmented choices. |
| B4 | Met | Edit and Remove shared a height. The drawer fit 1440, 768 and 320 CSS px, including doubled text at 320 and visible keyboard focus in Forced Colors. |
| B5 | Met | Request and approval summaries kept the recipient, dates and scope together. The ten text checks deferred by axe in six light and dark scenes measured 6.47–17.92 to 1 against the visible backgrounds. |
| W1 | Met | Reload and receipt lookup preserved the user filter and returned focus to Refresh results. |
| W2 | Met | Switching actors, changing the archive scope and submitting a stale assignment revision each blocked the original operation. |
| W3 | Met | Case validation and the cancel path preserved the edited duration and case reference. |
| W4 | Not applicable | The access flow has no file transfer. |
| W5 | Met | One concurrent approval committed. An injected audit failure rolled back a real revocation before a successful retry. |
| W6 | Met | Losing the response after a real review and checking status after reload recovered that review without resending. |
| W7 | Met | A single named grant required an independent reviewer. Reconfirmation preserved the end time. |
| W8 | Not applicable | The access flow has no export. |

These results apply to synthetic local fixtures. The combined Docker profiles above still need an integrated rerun with the added assertions. External providers, Go emergency role configuration, deployment and whole-application accessibility certification remain outside this check.
