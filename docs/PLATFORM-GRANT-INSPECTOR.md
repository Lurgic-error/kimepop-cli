# Check your access and inspect service roles

To explore saved permission rules before signing in or starting a server, [explain access with a fictional request](CONSOLE-PERMISSION-EXAMPLES.md).

## Check your own session

Sign in to a running service with local IAM or a connected Kimepop issuer. Choose **My account → Check my access**. The drawer shows the current service, tenant and purpose when configured, and the time of the last check. Choose a module or search by path, operation, permission or result. Select **Recheck** after a role change. Use **Refresh session** to pick up newly approved permissions when required.

| Session result | What to check |
| --- | --- |
| Covered | Your current session includes the displayed grant, either directly or through the displayed wildcard. The service still enforces record, assignment, tenant, purpose, field and workflow rules. |
| Missing | At least one required grant is absent. Look for **Needs** and the exact permission to request from the administrator. |
| Undeclared | The generated route has no permission metadata. Verify its policy before use. |

The console reads your own issuer's `/auth/me` response and compares the current grants with the service's generated route catalogue. It does not impersonate another account or submit a business request. Only the grants relevant to these operations appear in this report. Closing it clears the local search. An unavailable or replaced session removes the results. Reopen **My account** after signing in again.

The issuer determines which grants are active. These can include direct permissions, roles and approved temporary access. A grant can have more than one source. This view explains the match to a session grant without guessing its source. For a specific role use the administrator view below. To verify a record-level decision, use [API testing](PLATFORM-API-STUDIO.md) with an authorized test record.

## Follow a permission from a role to an operation

Open the workspace folder and select the service that owns identity. This can be the application with embedded IAM or a separate identity service. Start its server and sign in as an active administrator. Open **IAM → Roles** (`?view=roles`).

1. Narrow **Roles** to the role you want. The permission matrix covers active roles on that page.
2. Choose **Inspect role access**. Pick a role if several are listed. Check its version, the time of the check and the issuer tenant and purpose when available.
3. Choose the service. The service list comes from the open workspace. A service opened on its own can inspect its own routes. When several modules are available, select a module to narrow the list.
4. Search **Operation grants** by path, method or grant. For example, a supplier reader might cover `GET /api/v1/suppliers` while `POST /api/v1/suppliers` still needs `supplier:create`.
5. Select **Recheck** after a change. If the service or role changed, refresh the matrix and inspect its new version. Escape closes the drawer and returns focus to the matrix.

## Interpret the result

| Result | Meaning |
| --- | --- |
| Covered | This role provides every listed grant, either directly or through the shown wildcard. |
| Missing | At least one grant is absent from this role. Another active role could provide it. |
| Undeclared | The generated route supplied no permission metadata. This says nothing about public access. |

The inspector explains one role against generated routes. It sends no test requests to sibling services, reads no sibling database and grants no permissions. Sibling paths use the generated prefix. The running service still enforces authentication, record scope, policy, assignments and field rules. Use [API testing](PLATFORM-API-STUDIO.md) with a restricted test account to verify an actual decision.

The host rereads the signed-in account and target role through their protected APIs, checks the active administrator assignment and role version, and verifies workspace membership and revision. A stale result is removed. The browser receives operation metadata and grant matches. Account details, bearer credentials and local paths stay out of that response.

## Local verification

Use a private `KIMEPOP_GUI_HOME`, a locally built `KIMEPOP_GO`, generated dependencies and Playwright.

```sh
node --test --test-concurrency=1 tests/browser/grant-inspector.cjs
node --test --test-concurrency=1 tests/browser/temporary-access.cjs
node --test --test-concurrency=1 tests/browser/workspace-access-live.cjs
```

The fixtures generate Go and Node.js services with private SQLite databases. The first suite compares the active account's checks with real reads and denied writes, rejects other identities and stale sessions, and keeps cross-service role inspection restricted to administrators. It covers 1807, 1440, 1120, 768 and 320 CSS pixels, including doubled text at 320. The second checks an inherited permission before approval, after approval and after revocation. The third switches the user's role in both directions of a mixed-runtime issuer and consumer pairing. These checks exercise Kimepop-managed accounts. External providers manage their own sign-in and grant explanations.
