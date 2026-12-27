#!/bin/sh
# Isolated synthetic services only. See docs/GUI.md for prerequisites.
set -eu
umask 077
case "$#:${1:-}" in
  0:|1:--scheduled|1:--scopes|1:--go-numbers|1:--indexes|1:--revisions|1:--audit|1:--csv|1:--formulas|1:--backup|1:--comparison|1:--contracts|1:--readiness|1:--go-doc-iam|1:--sql-iam|1:--record-files|1:--tenant-iam|1:--tenants|1:--schema|1:--workspace-iam) ;;
  *) echo "Usage: scripts/verify-gui-live.sh [--scheduled|--scopes|--go-numbers|--indexes|--revisions|--audit|--csv|--formulas|--backup|--comparison|--contracts|--readiness|--go-doc-iam|--sql-iam|--record-files|--tenant-iam|--tenants|--schema|--workspace-iam]" >&2; exit 2 ;;
esac
R=$(cd "$(dirname "$0")/.." && pwd -P)
E=${KP_EVIDENCE:-$(mktemp -d "${TMPDIR:-/tmp}/kp-gui-evidence.XXXXXXXX")}
mkdir -p "$E"
E=$(cd "$E" && pwd -P)
for tool in docker mongod mongodump mongorestore node go; do
  command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 1; }
done
cd "$R"
export R E NODE_PATH="${NODE_PATH:+$NODE_PATH:}$R/node_modules"
if test "${KP_BACKUP_PROFILES:-}" = history; then
  test "${1:-}" = --backup || { echo "Use --backup for a history run." >&2; exit 2; }
  case "${KP_PRIOR_GO_CLI:-}" in /*) test -x "$KP_PRIOR_GO_CLI" ;; *) echo "Set KP_PRIOR_GO_CLI to a local executable." >&2; exit 2 ;; esac
  case "${KP_PRIOR_NODE_CLI:-}" in /*/bin/cli.js) test -f "$KP_PRIOR_NODE_CLI" ;; *) echo "Set KP_PRIOR_NODE_CLI to a local bin/cli.js." >&2; exit 2 ;; esac
fi
node -e 'for(const name of ["playwright","knex","better-sqlite3","mongoose","mysql2","pg"])require.resolve(name)'
scratch=$(mktemp -d "${TMPDIR:-/tmp}/kp-gui-live.XXXXXXXX")
scratch=$(cd "$scratch" && pwd -P)
export KIMEPOP_GO="$scratch/kimepop-go" KIMEPOP_GUI_HOME="$scratch/state" KP_LIVE_FIXTURE=1
cleanup(){
  cd "$scratch" || return
  if test -s mongo.pid; then
    pid=$(cat mongo.pid)
    case "$pid" in *[!0-9]*|'') return;; esac
    if ps -p "$pid" -o command= | grep -Fq -- "$scratch/mongodata"; then
      if test "${1:-}" = --readiness; then kill -CONT "$pid" 2>/dev/null || :; fi
      kill -TERM "$pid" || :
      for delay in 1 2 3 4 5 6 7 8 9 10; do
        kill -0 "$pid" 2>/dev/null || break
        sleep 1
      done
      if kill -0 "$pid" 2>/dev/null; then echo "Check local fixture $scratch" >&2; return; fi
    fi
  fi
  if test -s setup.json; then
    tag=$(node -p "require('./setup.json').tag")
    if printf '%s' "$tag" | grep -Eq '^kpguide[0-9a-f]{8}$'; then
      if test "${1:-}" = --readiness; then
        docker unpause "${tag}pg" "${tag}my" >/dev/null 2>&1 || :
      fi
      docker stop "${tag}pg" "${tag}my" >/dev/null 2>&1 || echo "Check local fixture containers for $tag" >&2
    fi
  fi
  cd "$R"
  rm -rf -- "$scratch"
}
trap 'cleanup "$@"' EXIT
trap 'exit 130' INT TERM
go build -o "$KIMEPOP_GO" ./cmd/kimepop-go
cp scripts/gui-live/*.cjs "$scratch/"
cd "$scratch"
mkdir mongodata
case "${1:-}" in --tenants|--tenant-iam|--sql-iam|--workspace-iam) export KP_TENANT_FIXTURE=1 ;; esac
if test "${1:-}" = "--go-doc-iam" && test "${KP_GO_DOC_MFA:-}" = 1; then export KP_TENANT_FIXTURE=1; fi
node env.cjs
failed=0
# Release evidence excludes tool errors, bodies, credentials and private fixture paths.
run_suite() {
  label=$1
  shift
  "$@" >"$scratch/$label.log" 2>&1 || failed=1
  grep -E '^(✔|✖|ℹ |# (tests|pass|fail)|ok |not ok )' "$scratch/$label.log" >"$E/$label.log" || :
  cat "$E/$label.log"
  if test "$failed" = 1; then
    grep -oE '([a-z-]+\.(cjs|test.js):[0-9]+:[0-9]+|ERR_ASSERTION|[0-9]{3} !== [0-9]{3}|Timeout [0-9]+ms exceeded)' "$scratch/$label.log" | head -24 || :
  fi
}
case "${1:-}" in
  --csv)
    run_suite csv node --test csv.cjs
    exit "$failed" ;;
  --formulas)
    run_suite formulas node --test formulas.cjs
    exit "$failed" ;;
  --readiness)
    run_suite readiness node --test --test-concurrency=1 readiness.cjs
    exit "$failed" ;;
  --contracts)
    node contracts.cjs || failed=1
    echo "Evidence saved in $E"
    exit "$failed" ;;
  --comparison)
    run_suite comparison node --test --test-concurrency=1 comparison.cjs
    exit "$failed" ;;
  --backup)
    for db in mysql postgres mongodb; do
      node backup-live.cjs "$db" || failed=1
      if test "${KP_BACKUP_PROFILES:-}" = both || test "${KP_BACKUP_PROFILES:-}" = history; then
        node backup-live.cjs "$db" go || failed=1
      fi
    done
    exit "$failed" ;;
  --go-doc-iam)
    if test "${KP_GO_DOC_MFA:-}" = 1; then
      for engine in postgres mysql mongodb; do
        run_suite "go-mfa-$engine" node go-doc-iam.cjs "$engine"
      done
    else
      for engine in mysql mongodb; do
        run_suite "go-iam-$engine" node go-doc-iam.cjs "$engine"
      done
    fi
    exit "$failed" ;;
  --sql-iam)
    run_suite sql-iam node --test sql-iam.cjs
    exit "$failed" ;;
  --workspace-iam)
    run_suite workspace-iam node --test workspace-iam.cjs
    exit "$failed" ;;
  --tenant-iam)
    export KP_IAM_MONGO_FIXTURE="$scratch/setup.json" KP_LINK_NODE=1
    run_suite tenant-iam node --test "$R/tests/browser/admin-tenant-issuer.cjs"
    for engine in mysql mongodb; do
      export KP_TEST_GO_TENANT="$engine"
      run_suite "tenant-iam-go-$engine" node --test "$R/tests/browser/admin-tenant-issuer.cjs"
    done
    exit "$failed" ;;
  --tenants)
    run_suite tenants node --test ${KP_TENANT_PATTERN:+--test-name-pattern="$KP_TENANT_PATTERN"} tenants.cjs
    exit "$failed" ;;
esac
if test -z "${1:-}" || test "$1" = "--scopes"; then
  run_suite scopes node --test scopes.cjs
fi
if test "${1:-}" = "--scopes"; then exit "$failed"; fi
if test -z "${1:-}" || test "$1" = "--scheduled"; then
  run_suite scheduled node --test scheduled.cjs
fi
if test "${1:-}" = "--scheduled"; then exit "$failed"; fi
if test -z "${1:-}" || test "$1" = "--record-files"; then
  for runtime in node go; do
    run_suite "files-$runtime" node record-files.cjs "$runtime"
  done
fi
if test "${1:-}" = "--record-files"; then exit "$failed"; fi
if test -z "${1:-}" || test "$1" = "--audit"; then
  node audit.cjs >"$scratch/audit.log" 2>&1 || failed=1
  grep -E '^Node (sqlite|postgres|mysql|mongodb) audit, rollback, concurrency, regeneration, scoped HTTP and redaction passed$' "$scratch/audit.log" >"$E/audit.log" || :
  cat "$E/audit.log"
  for runtime in node go; do
    run_suite "archive-$runtime" node audit.cjs "$runtime"
  done
fi
if test "${1:-}" = "--audit"; then
  echo "Evidence saved in $E"
  exit "$failed"
fi
if test -z "${1:-}" || test "$1" = "--revisions"; then
  node --test ${KP_REVISION_PATTERN:+--test-name-pattern="$KP_REVISION_PATTERN"} revisions.cjs >"$scratch/revisions.log" 2>&1 || failed=1
  if test "$failed" = 1; then
    grep -oE '(revisions.cjs:[0-9]+:[0-9]+|ERR_ASSERTION|[0-9]{3} !== [0-9]{3})' "$scratch/revisions.log" | head -12 || :
  fi
  grep -E '^(✔|✖|ℹ |# (tests|pass|fail)|ok |not ok )' "$scratch/revisions.log" >"$E/revisions.log" || :
  cat "$E/revisions.log"
fi
if test "${1:-}" = "--revisions"; then
  echo "Evidence saved in $E"
  exit "$failed"
fi
if test -z "${1:-}" || test "$1" = "--indexes"; then
  node indexes.cjs >"$E/indexes.log" || failed=1
  cat "$E/indexes.log"
fi
if test "${1:-}" = "--indexes"; then
  echo "Evidence saved in $E"
  exit "$failed"
fi
if test "${1:-}" != "--schema"; then
  for db in mysql postgres mongodb; do
    node go-numbers.cjs "$db" || failed=1
  done
fi
if test "${1:-}" = --go-numbers; then
  echo "Evidence saved in $E"
  exit "$failed"
fi
if test -z "${1:-}"; then node profile.cjs concurrency || failed=1; fi
for db in mysql postgres mongodb; do
  if test -z "${1:-}"; then node backup-live.cjs "$db" || failed=1; fi
  for runtime in go node; do
    echo "Testing $runtime on $db"
    node live.cjs "$runtime" "$db" || failed=1
  done
done
if test -z "${1:-}"; then node contracts.cjs || failed=1; fi
echo "Evidence saved in $E"
exit "$failed"
