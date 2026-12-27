#!/bin/sh
# Run from the generator checkout on a local or self-hosted machine.
set -eu
cd "$(dirname "$0")/.."
# Bound concurrent test files on smaller machines without changing the cases,
# reporters or the independence of the instrumented and uninstrumented passes.
case ${KIMEPOP_TEST_CONCURRENCY:-} in
    '') set -- ;;
    0*|*[!0-9]*) echo 'KIMEPOP_TEST_CONCURRENCY must be a positive integer' >&2; exit 2 ;;
    *) set -- "--test-concurrency=$KIMEPOP_TEST_CONCURRENCY" ;;
esac
# The generated service builds share the package's Go test deadline.
# Keep the normal budget unless the operator selects a bounded extension.
package_timeout=${KIMEPOP_GO_TEST_TIMEOUT:-60m}
case $package_timeout in
    60m|90m|120m) ;;
    *) echo 'KIMEPOP_GO_TEST_TIMEOUT must be 60m, 90m or 120m' >&2; exit 2 ;;
esac
: "${KIMEPOP_TEST_POSTGRES:?Set a disposable PostgreSQL DSN}"
: "${KIMEPOP_POSTGRES_BIN:?Set the directory containing initdb and pg_ctl}"
for tool in go npm node govulncheck gitleaks; do
    command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }
done
test -x "$KIMEPOP_POSTGRES_BIN/initdb" && test -x "$KIMEPOP_POSTGRES_BIN/pg_ctl" || exit 1
# Exercise catalogue inspection and both concurrent workflow decisions on
# test-owned loopback clusters in both passes. Never read ambient PGHOST.
KP_PRIVATE_PG_BIN=$(cd "$KIMEPOP_POSTGRES_BIN" && pwd -P)
export KP_PRIVATE_PG_BIN
umask 077
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
trap 'exit 1' INT TERM
git rev-parse HEAD
git status --short
go version
node --version
"$KIMEPOP_POSTGRES_BIN/pg_ctl" --version
go mod verify
go mod tidy -diff
go vet ./...
govulncheck ./...
for tree in internal cmd gui scripts; do
    gitleaks dir --redact --no-banner --no-color "$tree"
done
node --test scripts/*.test.cjs
mkdir "$scratch/bindings"
KIMEPOP_DECLARATION_TRACES="$scratch/bindings" node internal/scaffold/testdata/capture.cjs --check
node --test "$@" --test-reporter=./scripts/node-results.cjs tests/*.test.js >"$scratch/cases"
node --test "$@" --test-reporter=./scripts/node-results.cjs tests/integration/*.test.js >>"$scratch/cases"
# Keep the original uninstrumented runs independent of assertion tracing.
mkdir "$scratch/traces"
KIMEPOP_ASSERTIONS="$scratch/traces" node --require ./scripts/trace-node-assertions.cjs --test "$@" tests/*.test.js tests/integration/*.test.js >"$scratch/trace.log" || {
    tail -30 "$scratch/trace.log"
    exit 1
}
node scripts/check-go-assertions.cjs "$scratch/traces"
export KIMEPOP_NODE_PARITY=1
export GOFLAGS="${GOFLAGS:-} -race"
echo "Go race test timeout per package: $package_timeout"
go test -count=1 -timeout="$package_timeout" -v -coverpkg=./internal/... -coverprofile="$scratch/coverage" ./... >"$scratch/go.log" 2>&1 || {
    grep -B5 -A6 'FAIL\|WARNING: DATA RACE\|^panic: test timed out' "$scratch/go.log" || tail -60 "$scratch/go.log"
    exit 1
}
if grep -- '--- SKIP' "$scratch/go.log"; then exit 1; fi
grep -E '^ok|compared .* (routes|live HTTP)|restored service' "$scratch/go.log"
printf "Top-level Go tests passed: "
grep -c '^--- PASS:' "$scratch/go.log"
awk -f scripts/go-coverage.awk "$scratch/coverage"
node scripts/check-go-cases.cjs "$scratch/cases" "$scratch/go.log"
node scripts/check-go-bindings.cjs "$scratch/bindings" "$scratch/go.log"
