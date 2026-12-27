#!/bin/sh
# Exercise every credited behavior, including those in incomplete phases.
# Keep milestone completion strict and separate from the evidence inventory.
set -eu
cd "$(dirname "$0")/.."
: "${KIMEPOP_TEST_POSTGRES:?Set a disposable primary PostgreSQL DSN}"
: "${KIMEPOP_TEST_STANDBY:?Set its streaming standby DSN}"
: "${KIMEPOP_TEST_POSTGIS:?Set a disposable database with PostGIS enabled}"
: "${KIMEPOP_POSTGRES_BIN:?Set the directory containing initdb and pg_ctl}"
: "${DOCKER_HOST:?Set a disposable local Docker socket for generated tests}"
umask 077
log=$(mktemp)
echo "Roadmap verification log $log" >&2
native=false
case "${1:-}" in
    --native)
        native=true
        : "${KIMEPOP_TEST_SQLSERVER:?Set a disposable SQL Server database DSN}"
        : "${KIMEPOP_TEST_ORACLE:?Set a disposable Oracle schema DSN}"
        go test -tags sqlprofiles -race -timeout=10m -count=1 -v ./internal/addons/adapters \
            -run '^TestLive(SQLServer|Oracle)$' >"$log" 2>&1 || { tail -40 "$log"; exit 1; }
        go test -tags sqlprofiles -race -timeout=20m -count=1 -v ./internal/scaffold \
            -run '^TestLiveDocumentHTTP$' >>"$log" 2>&1 || { tail -40 "$log"; exit 1; }
        unset KIMEPOP_TEST_SQLSERVER KIMEPOP_TEST_ORACLE
        export KIMEPOP_NODE_PARITY=1
        ;;
    "") ;;
    *) echo "usage: $0 [--native]" >&2; exit 2 ;;
esac
targets=$(awk -F '\t' 'NR>1 && $5!="open"{print $6}' docs/GO-ROADMAP.tsv |
    tr ' ' '\n' | grep '^Test' | sort -u | paste -sd '|' -)
test -n "$targets"
if "$native"; then targets="$targets|TestLiveNodeHTTP"; fi
go test -race -tags standby,assurance -timeout=60m -count=1 -v ./internal/... -run "^($targets)$" >>"$log" 2>&1 || {
    grep -B4 -A4 'FAIL\|WARNING: DATA RACE' "$log" || tail -40 "$log"
    exit 1
}
python3 deploy/verify.py >>"$log"
node scripts/check-go-roadmap.cjs --inventory "$log"
for phase in 0.5.0 0.6.0 0.7.0 0.8.0 0.9.0 1.0.0 1.1.0 1.2.0 1.3.0 1.4.0 1.5.0 1.6.0 1.7.0 2.0.0; do
    node scripts/check-go-roadmap.cjs "$phase" "$log"
done
if "$native"; then node scripts/check-go-roadmap.cjs --native "$log"; fi
