# Service configuration

Set APP_ENV and KIMEPOP_SETTINGS to the environment name and an absolute JSON
file path. Use the matching template and validate against schema.json. Publish
a new revision by atomic rename. Send SIGHUP to reload flags. Invalid revisions
leave the previous snapshot active. To roll back, publish the old percentages
with a higher revision. History retains 256 accepted digests in memory.

Use operations.Feature(ctx, "preview", stableSubject) after authorization.
Zero disables the feature. Percentages select stable cohorts by subject.
Flags must never substitute for access checks.

Use JWT_SECRET_FILE, DATABASE_URL_FILE, KIMEPOP_FIELD_KEYS_FILE,
KIMEPOP_LDAP_PASSWORD_FILE or KIMEPOP_VAULT_TOKEN_FILE for mounted values.
Use mode 0400 or 0440 and avoid an inline value for the same setting.
Rotate by replacing files and rolling the service. Enterprise server
certificates reload at new handshakes. Roll clients and trust roots separately.
