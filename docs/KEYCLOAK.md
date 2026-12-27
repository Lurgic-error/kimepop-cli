# Connect a service to Keycloak

Use the [external identity profile](PLATFORM-OIDC.md) for a Node.js API or a Go enterprise API whose accounts live in Keycloak. The provider issues access tokens. Kimepop checks both the signed token and its current status at Keycloak before applying the service's operation and record rules.

The local test used Keycloak 26.4.7 with a private HTTPS realm, a generated Go enterprise service with mutual TLS, a generated Node.js service and separate SQLite databases. It tested the live discovery profile. Go's separate workload role translator and a production realm need their own checks.

## Set up an isolated client

1. Give one service its own confidential client for introspection. Keep the client secret on the server. Set `JWT_ISSUER` to the realm's exact HTTPS issuer URL, including its realm path. Use a distinct API audience in `JWT_AUDIENCE`. Check that discovery, public keys and introspection all use that issuer's HTTPS origin.
2. For a machine caller, enable service accounts on its own confidential client. Disable standard sign-in and direct password grants on that client. Pin its service account subject in `SERVICE_SUBJECTS`. Another account holding the same operation must still be refused. Never obtain the allowlist from an incoming request.
3. Select only the operations the API should accept. Install the private profile using [the operator guide](CONSOLE-OIDC.md). In the console, open the service's **Environment** page, review the allowed operations, save and restart the service. The reviewed subset still requires an actual grant from the issuer.
4. Test an allowed read, a forbidden write, an unlisted account and withdrawal of a current credential. Check the results against each intended service before enabling traffic.

## Match the token and live response

| Purpose | Local configuration and checks |
| --- | --- |
| Token type | The client used `access.token.header.type.rfc9068=true` and an RS256 signature. Require the access-token header `at+jwt`. Never send an ID token as the API bearer. |
| Audience | An audience mapper supplied one custom API audience. Check for an unwanted second audience from a default client scope. |
| Subject | A subject mapper supplied the account's `sub`. Keep the same subject, token ID, expiry and any session ID on introspection. |
| Actor and scope | The isolated machine client mapped `principalType` to `service`. The dedicated client scope supplied `tenantId` and `purpose`. The service verified them against its own configuration. Keep these mappers under operator control. |
| Operation | A client scope named `claim:read` was included in the token scope. The server also permitted exactly that operation. Choose your service's actual operation names. Preserve the scope in introspection. If using a `permissions` array instead, an explicit empty array grants nothing. |
| Withdrawal | The test enabled `client_credentials.use_refresh_token=true` for a session-backed machine credential. After Keycloak revoked the access token, introspection returned inactive and both APIs rejected the same token. Check this behavior on the chosen realm and session settings. |

Enable both access-token and introspection output on each required mapper. Keep a short lifetime, at most 15 minutes. For human sign-in require actual MFA and a session-bound authorization code flow. Never hardcode a human MFA claim, grant business access from an unreviewed group name or treat a role as a case assignment. Review record-specific restrictions separately in [record access](PLATFORM-RECORD-ACCESS.md).

## Confirm human sign-in with Keycloak 26.4.7

The service needs proof of MFA in **both** the signed access token and the live introspection result. In this Keycloak version the [built-in AMR mapper](https://www.keycloak.org/docs-api/26.4.7/javadocs/org/keycloak/protocol/oidc/mappers/AmrProtocolMapper.html) reads completed authentication steps for access and ID tokens. The stock client in our realm supplied no `amr` on introspection. Both APIs returned 401 even after a successful challenge.

If your issuer already supplies current, session-bound methods in both places, keep that configuration. Machine accounts do not need a human sign-in mapper. Otherwise, operators who control a matching Keycloak installation can review the optional [live AMR mapper](../integrations/keycloak/LiveAmr.java) in a **source checkout**. It uses Keycloak's [introspection interface](https://www.keycloak.org/docs-api/26.4.7/javadocs/org/keycloak/protocol/oidc/mappers/package-summary.html) and its own AMR collector. It checks that the user is enabled and that the session and issuing client match. It supplies no business roles, scopes or hardcoded methods.

### Prepare an isolated realm

1. Back up the realm and its matching server configuration. Test in isolation before changing any shared environment. A Keycloak extension runs with server privileges. Review its source, builder and image digest. Follow the [Keycloak provider installation guide](https://www.keycloak.org/server/configuration-provider).
2. Use the [offline builder](../integrations/keycloak/build.cjs) from the repository root. It requires a local Unix Docker socket and the pinned 26.4.7 image already present. Choose an unused path in a private directory outside the project. The builder prints the SHA-256 digest and writes one owner-only JAR. It never installs a provider.

   ```sh
   node integrations/keycloak/build.cjs "${PRIVATE_BUILD_DIR:?Set a private output directory}/kimepop-live-amr.jar"
   ```

3. In the approved test server image, place the reviewed artifact in Keycloak's `providers/` directory. Grant the server read access and keep write access restricted to the operator. Rebuild an optimized image with `bin/kc.sh build` before starting it. Generated APIs and their dependencies stay unchanged.
4. Create a separate confidential browser client with standard sign-in, S256 PKCE and one exact HTTPS callback. Disable service accounts and direct password grants on that client. Set `principalType` to `human` only for a client with an enforced human flow. Supply the same API audience, tenant, purpose and permitted operation as on the protected API. Restrict who can use that client and which subjects receive the operation.
5. Require a password followed by a separate OTP challenge. In the test flow, the password execution used `default.reference.value=pwd`. Only the required second step used `default.reference.value=mfa`. Do not label a standalone factor as MFA. After enrollment, require a fresh challenge in a new session. See [Keycloak authentication executions](https://www.keycloak.org/docs/latest/server_admin/).
   Set `default.reference.maxAge` in seconds for each step. The [Keycloak age check](https://github.com/keycloak/keycloak/blob/26.4.7/services/src/main/java/org/keycloak/protocol/oidc/utils/AmrUtils.java) runs again at introspection. The test uses 300 seconds for the password and access token, and 45 seconds for the second factor to exercise expiry.
6. Keep the standard `oidc-amr-mapper` for the signed access and ID tokens. On the issuing browser client's dedicated scope, add **Kimepop live authentication methods** (`kimepop-live-amr`) and enable **Add to token introspection** (`introspection.token.claim=true`). It defaults off. Remove competing sources of `amr`. Keep a separate control client without this mapper.
7. Bind the generated [server-side sign-in adapter](PLATFORM-OIDC.md#optional-browser-sign-in) or Go's `BeginSignIn` to the initiating browser session and register the exact callback in `KIMEPOP_OIDC_REDIRECT_URI`. Keep the confidential client and all access credentials on the server. The generator does not open a public callback route.

Test the exact server version and client configuration again on every upgrade. In particular, confirm each service's introspection client can check the intended audience. If the server's audience rules and the API profile are incompatible, keep the client disabled. Do not turn off audience checks.

## Repeat the local check

Use a disposable development environment with the [GUI test dependencies](GUI.md#repeat-the-local-gui-checks), Chromium, OpenSSL, an existing local Go generator and a local Docker socket. The exact Keycloak image digest in [the builder](../integrations/keycloak/build.cjs) must already be installed. The check never pulls an image or connects to an existing realm. Use the repository root and point `KIMEPOP_GUI_TEST_GO` at your local build.

```sh
KP_KEYCLOAK_LIVE=1 node --test --test-concurrency=1 tests/keycloak-live.cjs
```

The [test](../tests/keycloak-live.cjs) creates a short-lived realm with new credentials and binds HTTPS on an ephemeral loopback port. It checks HTTP 401 without an identity and with an unlisted subject, 200 on an authorized read, 403 on a denied write, 401 after withdrawal and 200 with a fresh credential. It removes the local resources on completion. Never reuse any fixture configuration as a production realm.

Chromium enrolls a disposable authenticator, then uses fresh sessions for the control, Node.js and Go clients. The control's signed token contained both methods and the active introspection response omitted them. Both APIs returned 401. With the mapper enabled, each generated sign-in adapter accepted its own callback once. Both APIs returned 200 for a read and 403 for a write. Once the second factor aged out, both refused an active, unexpired credential. Revocation also returned both services to 401.

## Roll back

Pause protected traffic and revoke outstanding access. Remove the custom mapper from the issuing clients before removing its JAR. Restore the matching reviewed server image, realm settings and service profile. Rebuild and restart the server as required. Retest the control client, an allowed operation, a forbidden write and revocation. Keep human access closed until current MFA evidence is again available from a trusted source. Keep TLS, MFA and live verification enabled.
