# Choosing and verifying field types

Open **Fields** in the project builder, choose a module and open **Type** on a field. Both Go and Node.js offer the [42 field types](GUI.md#fields). Search by name or purpose. The checkmark shows the saved choice while the outline follows keyboard focus. Press **Enter** to choose or **Escape** to return to the field. In the terminal, run `kimepop field-types` or `kimepop-go field-types`.

## Choose the right shape

| Need | Choice | Behaviour |
| --- | --- | --- |
| A named, validated structure | `object` | Choose **Properties** and declare each property. Unknown keys fail validation. |
| A list of structures | `object` with **Array** selected | Each entry uses the same properties. Properties can also be lists. |
| A flexible record | `json` | Send a JSON object. Its values can include lists and other objects. For multiple records choose **Array**. |
| A link to another local module | `ref` | Choose the target and review its archive and delete rules. |
| An external MongoDB identifier | `objectId` | Use 24 hexadecimal characters. An external model name is optional. Clear the name to keep the ID without a model hint. |
| A snapshot of a person or service | `actor` | Supply a nonblank `userId` string. This describes data and confers no permission. |
| Metadata about an existing attachment | `attachment` | Supply `attachmentId`, `originalName`, `storedName`, `mimeType`, `url` and a nonnegative whole-number `size`. This field does not upload bytes. |

For example, both CLIs accept this field declaration with `--fields`.

```text
name:string!,destinations:object(country:country!,remoteKeys:objectId[])[]
```

The corresponding request body can contain several destinations.

```json
{
  "name": "Sample parcel",
  "destinations": [
    { "country": "TZ", "remoteKeys": ["507f1f77bcf86cd799439011"] },
    { "country": "KE", "remoteKeys": [] }
  ]
}
```

The designer allows 35 list types at the module level. The seven single-value types are `file`, `image`, `document`, `polymorphicRef`, `secret`, `encrypted` and `sequence`. Inside an object, those seven and `ref` stay at the module level. The remaining 34 types may be properties or lists until the eight-level nesting limit prevents another object.

## Keep requests portable

- Use JSON booleans and numbers. Integers must fit the JavaScript safe integer range. For larger whole numbers choose `bigInteger`. Use exact-value fields for decimal amounts.
- For `date`, send a real calendar day such as `2024-02-29` or a timestamp with a zone such as `2024-02-29T09:30:00+03:00`. A date cannot roll into the following month.
- Text limits count Unicode code points. A single `😃` fits a one-character field. A composed symbol can include multiple code points. The editor also has separate safety limits for default text and descriptions.
- Configure defaults on supported single-value fields. The designer supports 21 fixed default types. The four generated defaults are the current instant for `date` and `timestamp`, today's UTC date for `dateOnly` and a new UUID for `uuid`.
- Omit `sequence` and calculated results from create and edit requests, including when the value is `null`. Supply only the inputs to the calculation. Older standard Go services could silently discard a supplied number or result and commit the remaining fields. After a framework upgrade, the entire request is rejected. Select writable fields instead of sending a whole response back as an edit.
- Upload bytes before linking a managed `file`, `image` or `document`. Go supports multipart uploads to the record's `/files` endpoint. In the Node.js console, upload to project storage and authorize the file for the actor and record. A restart can require a fresh file grant. A file ID does not grant access. For documents include the checksum of the uploaded bytes.
- Verify `secret` and `encrypted` fields by their permitted use. The ordinary record response omits both. Keep the configured encryption key available across service restarts.

Node.js retains its existing top-level request conversions for numeric text and the strings `"true"` and `"false"`. Send native JSON types when the same client needs to work with either runtime. Previously tolerated values such as a boolean used as a number, `"mistyped"` used as false, a one-element array used as an ID or an incomplete actor can now be rejected.

## Update an existing service

1. Back up the source and data. Open a private copy and review existing records for incompatible shapes before regenerating. Correct invalid data in a separate reviewed migration. A later partial edit can revalidate the whole entity.
2. Open **Project tools → Upgrade framework** when the installed runtime is older. Review the generated code and authored-file conflicts. The Node CLI supports `kimepop upgrade --dry-run` for this review. Regenerate and restart the copy after accepting the upgrade.
3. Open the module, change one field, and choose **Review changes**. Check the affected fields before applying. Reopen the project and confirm the property list, external model, defaults and limits. Run the generated tests and representative create and edit requests. Preserve private field grants and keys.
4. Older Node.js examples can contain placeholder text for actors and attachments. New generated tests substitute structured examples in that case, leaving authored source alone. Regeneration does not repair existing database records. If verification fails, keep the current service on the last verified release and reconcile the copy before proceeding.

## Reproduce the checks

Use the matching CLI build, installed repository and generated-service dependencies, and a local Playwright Chromium installation. The first live checks use private SQLite fixtures. The optional Jest check needs Jest on the same module search path as the generated service.

```sh
export KIMEPOP_GO="$(command -v kimepop-go)"
export KIMEPOP_GUI_TEST_GO="$KIMEPOP_GO"
node --test --test-concurrency=1 tests/field-catalog.cjs
KP_OPERATIONS_LIVE=1 KP_CATALOG_JEST=1 node --test --test-concurrency=1 tests/field-wire.cjs
node --test --test-concurrency=1 tests/browser/fields-advanced.cjs
node --test --test-concurrency=1 tests/design-equivalence.cjs
```

The catalog tests check declarations, regeneration and reviewed source edits. The SQLite checks exercise actual requests for 11 field families and nested lists. The archive comparison covers all 42 declarations on SQLite, PostgreSQL, MySQL and MongoDB. Archive equality alone cannot verify each engine's storage, constraints, migrations or driver-specific features.

## Exercise all 42 types on live services

Use the matching local Go CLI and repository dependencies from the previous section. For PostgreSQL, set `KP_PRIVATE_PG_BIN` to the folder containing the server tools. For MongoDB, set `KP_PRIVATE_MONGOD` to a local `mongod` executable. MySQL requires a local Docker daemon with `mysql:8.4` already available. The fixture creates and removes its own databases and temporary projects. No application database URL is required.

```sh
export GOMAXPROCS=2 GOFLAGS=-p=1 GOPROXY=off
go test -count=1 -run '^TestGeneratedInputContract$' ./internal/scaffold
for engine in sqlite postgres mysql mongodb
do
  KP_OPERATIONS_LIVE=1 KP_CATALOG_DB="$engine" \
    node --test --test-concurrency=1 scripts/gui-live/field-catalog.cjs || exit 1
done
```

Each engine runs Go and Node.js separately. A fresh service stores 38 ordinary request fields, including two protected values. The service assigns a sequence and the test links three managed files. The checks include all 35 supported list types and 34 nested types, denied requests, unchanged versions, file bytes, a reviewed framework upgrade, an authored hook, a field edit and a restart. They use the GUI's planning and operations code with real CLI and HTTP calls. Browser coverage is separate.

For the Go input policy regression, optionally set `KP_CATALOG_GO_FROM` to the absolute path of a trusted baseline CLI built from the same source with only the earlier `internal/core/write.go`. The fixture creates the project and first record with that implementation, checks the proposed Go file change, applies it and reads the earlier record before further edits. This paired check intentionally rejects unrelated Go code changes. Leave the variable unset for normal testing.
