# A product, line and ticket service

These specifications exercise the data features in the Go generator. Use a
new directory and a development database. The commands below assume the
repository root and a local build of the CLI.

```sh
work=$(mktemp -d)
go build -o "$work/kimepop-go" ./cmd/kimepop-go
specs="$PWD/examples/go-data"
cd "$work"
"$work/kimepop-go" new sample --db sqlite
cd sample
for module in product line ticket
do
    "$work/kimepop-go" m "$module"
done
for module in product line ticket
do
    cp "$specs/$module.spec.json" "internal/modules/$module/"
done
"$work/kimepop-go" g
"$work/kimepop-go" doctor
go test -race ./...
export KIMEPOP_FIELD_KEY="$(openssl rand -base64 32)"
APP_ENV=development AUTH_MODE=dev go run .
```

Keep the key for the lifetime of this disposable database. Replacing it makes
stored private notes unreadable. Use an approved key store for real data.
Development mode grants wildcard permissions. Run it only in an isolated
environment with synthetic data. For PostgreSQL omit the SQLite option and
provide DATABASE_URL for a fresh database.

## Verify the calculation

1. POST `{"name":"Standard","rate":"5.75"}` to `/api/v1/products`.
2. Use the returned productId as item in a POST to `/api/v1/lines` with
   `{"name":"First","item":"<productId>","count":4}`. Expect cost `"23.00"`.
3. Change the product rate and PATCH the line with `{"count":3}`.
   Expect `"17.25"`. The line keeps its original price until its reference
   changes. Reading the target requires both the find grant and permission on
   the specific product. Choose a snapshot only when future readers of the
   line should be allowed to see that historical price.
4. Inspect `metadata.calculations.cost` for operands, operator, rounding,
   scale, version and result. Virtual fields omit the stored result. Previous
   audit snapshots retain the persisted calculation and its version.

## Verify the number register

POST `{"name":"First"}` to `/api/v1/tickets/validate`, then POST the same
request to `/api/v1/tickets`. In a fresh database expect `A-1` and
`metadata.numberStates.number` equal to `reserved`. PATCH
`/api/v1/tickets/<ticketId>/status` with `{"status":"approved"}`, then with
`{"status":"cancelled","reason":"Withdrawn"}`. The state becomes `issued`
then `void`. Voids consume their number permanently. Deletion and
reactivation are refused. Use status permissions and record policies to
control who may issue and void numbers.

`gapless` retains all committed allocations, including voids, within one
database, module, field and resolved format. A failed transaction advances
nothing. An independent database or a new format starts an independent
series. Use a database bound to one tenant for tenant numbering. A property
provided by a client cannot enforce tenant isolation. Reconcile historical
numbers and backfill states before adding a lifecycle to existing rows.

## File revisions

Upload a file to a ticket and set attachmentRef to its fileId and sha256.
For a new version upload a different file and replace the reference.
The parent audit links the old and new versions. Old files remain
downloadable while retained and authorized. A linked file cannot be
deleted. Once unlinked, the old bytes can be removed by an authorized
user. A version reference alone provides no retention guarantee.
