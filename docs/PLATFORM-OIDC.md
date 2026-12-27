# External identity for generated Node.js and Go APIs

Use this profile when a trusted identity provider owns sign-in, MFA and revocation. The generated service accepts an access token issued for its own API, checks current authorization with the issuer on every request and applies the existing route and record rules. For local accounts, use the embedded or standalone [Kimepop issuer](PLATFORM-TEMPORARY-ACCESS.md). For Go enterprise services, see [enterprise identity](GO.md#enterprise-identity-and-service-controls).

For the managed GUI, follow [Connect one service to an OpenID Connect provider](CONSOLE-OIDC.md). It covers private profile installation, permission review and rotation for both runtimes.

## Go enterprise discovery

Use the [enterprise profile](GO.md#enterprise-identity-and-service-controls) with its required isolated database, mutual TLS, key management and revocation store. Set `AUTH_MODE=jwt`, `OIDC_DISCOVERY=true`, the exact `JWT_ISSUER`, `JWT_AUDIENCE`, `TENANT_ID` and `SERVICE_PURPOSE`. List permitted machines in `SERVICE_SUBJECTS`. To check authorization with the issuer on every request, supply the three service-specific settings below together.

- `KIMEPOP_OIDC_CLIENT_ID` identifies the confidential client. It must differ from the API audience.
- `KIMEPOP_OIDC_CLIENT_SECRET` comes from the server's secret manager. Use 32–4096 printable ASCII characters without spaces.
- `KIMEPOP_OIDC_PERMISSIONS` sets the ceiling for this service. Supply 1–128 distinct business operations separated by single spaces, such as `invoice:read invoice:create`.

Keep the enterprise signed-token requirements. Return matching identity, scope, MFA and assignment claims from the issuer's same-origin HTTPS introspection endpoint. Set `active` to true only for a current identity. The verifier intersects signed, live and permitted operations. The generated request handler also checks local revocation. Withdrawn tenant roles cannot add grants. If confirmation fails, access is denied. An optional `KIMEPOP_OIDC_REDIRECT_URI` pins the exact HTTPS callback for the server-side `BeginSignIn` adapter. Register the route and bind the flow to the initiating browser in the trusted host.

For a private issuer, optionally set `KIMEPOP_OIDC_CA_FILE` to an absolute, normalized path on that server. Use one regular readable file, at most 64 KiB, without a symlink or group or public write access. Supply exactly one valid PEM CA certificate with certificate-signing usage. Keep the CA private key off the service. This setting replaces the root pool only for the live Go provider client. It uses TLS 1.3, verifies the issuer hostname and does not present the service's mutual TLS keys. Other clients retain their own trust settings. Restart with a reviewed replacement file to rotate the root. An invalid file or untrusted issuer stops startup.

With all `KIMEPOP_OIDC_*` settings absent, ordinary Go discovery keeps signed-token verification and local revocation without a live issuer check. Partial profiles, static keys and workload federation cannot be combined with this option. When adapting an authored starter, pass `discoveryPolicy.ProviderClient()` to `core.Discover` and keep the verifier returned by `discoveryPolicy.Bind`. Passing only its embedded authority would omit live checks.

For an existing service, back up the source and settings, preview `kimepop-go upgrade --dry-run`, review the changes, then run `kimepop-go upgrade`, `kimepop-go doctor` and `go test ./...`. Review authored entrypoints manually before enabling live checks. Roll back the matching source and configuration together with protected traffic paused.

## Require human sign-in

For either live verifier, [review service access in the console](CONSOLE-OIDC.md#limit-access-to-people). In a separately launched, **upgraded** service, an operator can instead supply `KIMEPOP_OIDC_REQUIRE_HUMAN=true` directly to the API. Omit this flag for the original policy. All other values are rejected. Keep `SERVICE_SUBJECTS` unchanged so its identities cannot act as people. The flag only narrows access. It never substitutes for the required operator profile, active grant or multifactor sign-in.

Before deploying a restriction, check that the generated verifier supports it. An older standalone Node.js runtime may ignore settings introduced after it was generated. Run a real denied service request and a separate allowed human request before sending traffic. The managed console checks the source before trusting a restricted approval. For rollback, leave traffic paused until equivalent protections are verified again.

## Configure a Node.js consumer

1. Choose **External** when creating the service. For an existing consumer, follow the [upgrade steps](#upgrade-and-rollback) below.
2. Register a confidential client for this service at the provider. Allow introspection of tokens intended for the API. Give the API a distinct resource audience. Configure the issuer to include the [required claims](#token-and-introspection-contract).
3. Provision a dedicated database connection and the settings below in the service's trusted launch environment. This profile does not load a project `.env`. Keep credentials out of source control, shared shell profiles, command arguments, saved designs, screenshots and logs.
4. Start the service behind a trusted HTTPS endpoint. Verify one permitted request, one denied request, then revoke the first credential and repeat the original request. A health probe alone cannot establish issuer availability. Discovery happens on the first eligible authentication request.

The [managed console guide](CONSOLE-OIDC.md) covers a private operator profile and review of permitted operations. Use a separate profile and separate database credentials for each service. Token scope alone does not isolate physical data.

| Launch setting | Required value |
|---|---|
| `AUTH_MODE`, `OIDC_DISCOVERY` | `jwt` and `true` |
| `JWT_ISSUER` | Exact HTTPS issuer, optionally including a realm path. Omit trailing slash, credentials, query and fragment. |
| `JWT_AUDIENCE` | One resource audience, distinct from the confidential client ID. |
| `TENANT_ID`, `SERVICE_PURPOSE` | Each starts with a letter and contains up to 63 letters, digits, underscores or hyphens. |
| `KIMEPOP_OIDC_CLIENT_ID`, `KIMEPOP_OIDC_CLIENT_SECRET` | Server-provisioned ID plus a random secret of 32–4096 printable ASCII characters without spaces. Use a secret manager. |
| `KIMEPOP_OIDC_PERMISSIONS` | A ceiling of 1–128 distinct business operations, separated by single spaces. For example, `invoice:read invoice:create`. |
| `KIMEPOP_OIDC_ASSIGNED_MODULES` | Optional Node.js [record assignment checks](#assigned-records-in-nodejs) for named modules. Omit to leave them off. |
| `SERVICE_SUBJECTS` | Optional list of up to 128 distinct allowed machine subjects separated by single spaces. The default denies all machines. |
| `KIMEPOP_OIDC_REDIRECT_URI` | Optional exact HTTPS callback registered with the provider. Only needed by the server-side sign-in adapter. |
| `DATABASE_URL` or `MONGO_URI` | The service's own database. Apply migrations separately with an authorized migration principal. |

An audience, client ID or service subject contains 1–256 printable ASCII characters without spaces or wildcards. Each permission has one resource and operation separated by `:`. Each part starts with a letter and uses up to 64 letters, digits, underscores or hyphens. The profile refuses wildcards, IAM administration, role assertions and the protected `admin`, `console` and `workflow` namespaces. Use explicit business permissions. Do not treat a provider group name as a Kimepop permission.

This profile requires a dedicated service without embedded users, roles, sessions or authentication modules. Shared JWT secrets, Kimepop session bridges, account policy, the isolated Kimepop tenant launcher, API keys and alternate workload issuers cannot share its authority. Misconfiguration stops startup. An issuer outage cannot switch authentication to local development.

## Token and introspection contract

The service uses `openid-client` for discovery, confidential client authentication, token introspection and sign-in. `jose` checks the API access token against the issuer's published public keys. The issuer and endpoints must use HTTPS on the same origin. The client refuses redirects, enforces a four-second timeout per request and limits response bodies to 256 KiB. Key data can be cached for five minutes. Publish overlapping key IDs before rotation. An unknown key can trigger a refresh after the 30-second cooldown.

| Check | API requirement |
|---|---|
| Discovery | The configured issuer exposes `.well-known/openid-configuration`, `jwks_uri` and `introspection_endpoint`. The confidential client uses `client_secret_basic`. |
| Access token | A signed `at+jwt` with a key ID, RS256 or EdDSA, up to 8192 characters. Require `iat` and `exp` in Unix seconds with a positive lifetime of at most 15 minutes. |
| Identity | `iss`, one `aud`, nonblank `sub` and `jti`, `tenantId`, `purpose`, `principalType` and expiry match the active introspection response. An optional `userId` must match `sub`. If present, the session ID and organization must agree. Conflicting scope aliases fail. |
| Human | `principalType` is `human` and `amr` includes `mfa`. A reserved service identity cannot sign in as a person. |
| Machine | `principalType` is `service` with an explicitly allowed subject. Every requested business grant must remain authorized. |
| Grants | Use an array of exact `permissions`. If absent, the service reads operation names from space-delimited `scope`. An explicit empty permission list grants nothing. A request can use only permissions present in the access token, the current introspection result and the service's operator ceiling. |
| Active status | Require `active: true` from introspection. Disabled, retired, revoked, stale and mismatched identities are rejected. Project-specific actor attributes must still match the live issuer. |

The issuer must return the claims needed for these checks in the access token and introspection response. Some providers require custom claim mappers. For a local example with generated APIs, see [Keycloak configuration and verification](KEYCLOAK.md). A realm URL alone cannot establish access. Verify the issuer's audience shape, token type, mapping, MFA and revocation behavior in an isolated environment before deployment.

The consumer uses HTTP 401 for invalid or unconfirmed identities. An authenticated user who lacks a required operation receives HTTP 403. Set an explicit [record policy](PLATFORM-RECORD-ACCESS.md) and define any organization restrictions the project needs. The generated service does not infer ownership from a field name. Signed service integrations still enforce their exact receiver subject, grant, tenant, organization and purpose.

## Assigned records in Node.js

This option applies to external-only Node.js consumers. The service checks access to records. It does not assign a reviewer, approve a transition or add workflow powers to the caller.

1. Configure **Creator and assigned staff** on a guarded module and regenerate it. Check that stored creator IDs match stable subject IDs from the issuer. Keep human subjects distinct from service accounts and the reserved `service:` namespace.
2. An operator names up to 128 distinct top-level modules in `KIMEPOP_OIDC_ASSIGNED_MODULES`, separated by single spaces. Use each exact module key and at least one operation on that resource in `KIMEPOP_OIDC_PERMISSIONS`. For example, use `claim` and `claim:read` respectively. Keep record IDs and human attestations out of both settings.
3. In a managed service, review **Assigned records for claim** and the permitted claim operations under **Environment → OpenID Connect**. Save and restart. A profile change requires another review. Removing the check denies access through this profile while the module remains restricted.
4. Configure the issuer to return `principalType` of `human`, an `amr` array containing `mfa`, and an explicit `permissions` array in the signed access token and live introspection. Reading one's own claim requires `claim:read` and `workflow:human`. A reviewer reading another person's case needs both plus `claim:assigned:c42` for an example case with ID `c42`. Substitute the exact generated record ID. Each change still needs its own permitted operation.
5. Verify a creator, an unrelated reader and a reviewer on two synthetic cases. Remove one assignment at the provider. The same access token must lose access on the next request. Disabling an account or failing to confirm the session must stop the request entirely.

Only the named module's record check can consume this human and assignment evidence. It expires with the request or token. It never enters the actor snapshot, operation permission list, saved design or service settings. A machine identity, a group name or a wildcard cannot qualify. Keep separate authorization and separation-of-duties rules for business commands. Workflows requiring a Kimepop reviewer session still require that issuer.

## Optional browser sign-in

No callback route is registered automatically. A trusted host may call `createProvider(process.env)` from `src/core/iam/oidc.js` and retain the returned adapter on the server.

1. Generate a fresh opaque binding for the initiating browser, for example 32 random bytes encoded as base64url. Save it in the server's protected session. Call `await provider.beginSignIn(binding)`. Keep the returned flow on the server for at most five minutes. Redirect the browser to `flow.url`. Redact login URLs and callback parameters from logs.
2. At the registered callback retrieve and consume that exact flow using the existing browser session. Call `await flow.complete(binding, callbackURL)` with the trusted configured callback URL and the original response query. Keep the original query so repeated parameters can be rejected. A failed attempt consumes the flow. Begin a fresh flow after cancellation, expiry or error.
3. Keep the returned session server-side. The host can read `session.userId` and `session.expiresAt` and call `session.authorization()` only for requests to the configured API. Never put the access token into a browser cookie, URL or diagnostic. Use an opaque secure session cookie. End the host session on logout or a refused token and revoke through the provider.

The adapter uses an authorization code, S256 PKCE, state, nonce, an issuer-bound response and a signed RS256 ID token. The ID token and accepted human access token must name the same subject and session. The issuer must advertise S256 support and return `iss` on the callback. The adapter does not run an authorization server, create a public login endpoint, synchronize directories, refresh browser sessions or implement provider logout.

## Upgrade and rollback

Back up the source, lockfile, installed package versions and service configuration first. Review `kimepop upgrade-iam --dry-run`. The command recognizes exact historical stock helpers and guards against edited files and unsafe paths. For existing record checks, review both the request adapter and policy helper. Services predating record checks also need a reviewed `kimepop upgrade`. Merge authored identity handlers manually. Apply the reviewed changes with `kimepop upgrade-iam`, update and review the lockfile with npm, regenerate and run `kimepop doctor`. Keep the new generated manifest's exact `openid-client`, `jose` and `oauth4webapi` versions and overrides. A stale installation cannot activate the profile.

If sign-in fails after rollout, pause protected traffic. Restore the matching source, dependencies and approved configuration together. Revoke outstanding credentials at the issuer and verify a permitted and a denied request before reopening. Do not enable development authentication as recovery.

## Local verification

Set up the disposable generated dependencies on `NODE_PATH` using [the GUI test kit](GUI.md#repeat-the-local-gui-checks). Rebuild an older kit from the current generated manifest. Use a host with OpenSSL and a loopback port available. The focused command is

```sh
node --test --test-concurrency=1 tests/oidc-provider.cjs tests/iam-principal.cjs
go test -p=1 -count=1 -run '^Test(LiveDiscoveryAccess|LiveDiscoveryPrivateCA|LiveDiscoveryCAFile|LiveDiscoverySettings|DiscoveryAndRotation|ProviderFailures|BrokerSignIn|WorkloadFederation)$' ./internal/core
go test -p=1 -count=1 -run '^Test(LiveOIDCStarter|LiveOIDCDocumentStarter|UpgradeSecurityEntrypoint|UpgradeFederationEntrypoint)$' ./internal/scaffold
```

[The fixture](../tests/fixtures/oidc-issuer.cjs) is a disposable HTTPS test provider. [The tests](../tests/oidc-provider.cjs) exercise generated SQLite services, limits on explicit business grants, assigned records, disabled accounts, issuer outages, key overlap, scoped machine subjects, authorization codes, callback reuse, dependency pinning and source upgrades. The server adapter runs in a child process. These checks use no cloud credentials or external provider.
