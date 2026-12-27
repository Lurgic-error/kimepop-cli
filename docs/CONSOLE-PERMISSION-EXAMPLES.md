# Explain access with a fictional request

Open a saved Go or Node.js service. Go to **API documentation**, find a generated route and choose **Inspect → Explain access**. You can check the example with the server stopped. You do not need credentials or a database.

To compare the saved seed roles before starting a service, open [Permission matrix](CONSOLE-PERMISSION-MATRIX.md) in **API documentation**.

1. Choose **None** under **Route grants**, then **Check example**. The result names the missing grant.
2. Choose **Exact** to include the declared grants. A records query may require both an action grant and the module's read grant. Compare **Action only** and **Read only** to see why each is insufficient.
3. For a creator policy, compare **Creator** with **Someone else**. For an assigned record, try **This record**, **Other record** and **None**. Change the request to **Service** or clear **Include workflow:human** and check again.
4. Press **Escape** to return to the inspected route. Press it again to return to the filtered route list.

**Allowed in this example** means the fictional request passed the selected route and record checks. It gives no one access. To see your own current grants, use [Check my access](PLATFORM-GRANT-INSPECTOR.md). To confirm a live decision on an authorized test service, choose **Test request** in the route inspector and use [API testing](PLATFORM-API-STUDIO.md).

## How to interpret the choices

| Saved rule | How the example works |
| --- | --- |
| Route grants | Exact includes every declared route grant. Wildcard supplies the route wildcard where available. A route wildcard does not supply the separate human or record assignment requirements. |
| Creator | The candidate must have been created by the fictional actor. |
| Assigned | The actor must be human and explicitly have `workflow:human`. An existing row also needs the same creator or an exact assignment. Creation always requires the same creator. |
| Register, Go only | The shared register allows reads of another creator's record. Writes require the original creator. |
| List, lookup or projected query | The check examines one fictional candidate. It does not preview real results or counts. |

The console models the supported subset of `permissions explain` with explicit grants. It does not use a seed role, any signed-in user, an identity provider, live assignments, stored rows or application hooks. Tenant, purpose, workflow decisions, field visibility, service credentials and authored policies can further restrict actual requests. **Check example** sends only predefined choices and the route and project context to the local console. The host constructs all synthetic facts in memory and runs no project code or CLI process.

Only recognized top-level business routes with a generated collection and record identifier qualify. The console supports ordinary CRUD, archive, restore, status, lookup and built-in records queries. It excludes IAM, child, bulk, file, audit and export operations, authored handlers, advanced access, query or context policies and deployment views. The CLI remains available for more detailed synthetic facts on supported services.

Changing a choice clears the last result. Closing the dialog discards the example. If the service, session, saved files or generated policy changed, refresh **API documentation**. If the check still fails, compare the source with the generated routes and review regeneration before trying again.

## Local verification

Use a private `KIMEPOP_GUI_HOME`, set `KIMEPOP_GO` to a trusted local build, and make Playwright and a local browser available for the second command.

```sh
node --test --test-concurrency=1 tests/permission-examples.cjs
node --test --test-concurrency=1 tests/browser/permission-examples.cjs
```

The fixtures generate local SQLite projects and leave both application servers stopped. The host test independently invokes each CLI with fixed test labels. The browser checks use the actual local console, including the saved-source guard and delayed responses.
