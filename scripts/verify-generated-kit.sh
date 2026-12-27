#!/bin/sh
# Run from the root of a disposable generated SQLite project.
set -eu
umask 077
case ${DOCKER_HOST:-} in
    unix:///*) unset DOCKER_CONTEXT ;;
    *) echo 'Set DOCKER_HOST to a disposable local Docker socket.' >&2; exit 1 ;;
esac
export GOWORK=off
case $(docker info --format '{{.Architecture}}') in
    aarch64|arm64) arch=arm64 ;;
    x86_64|amd64) arch=amd64 ;;
    *) echo 'Unsupported Docker architecture' >&2; exit 1 ;;
esac
work=$(mktemp -d)
cid=
img=
cleanup() {
    if test -n "$cid"; then docker rm -f "$cid" >/dev/null || true; fi
    if test -n "$img"; then docker image rm "$img" >/dev/null || true; fi
    rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
KIMEPOP_TEST_REPORT="$work/tests.jsonl" sh testing/self-hosted.sh
test -s "$work/tests.jsonl"
go test -run '^$' -fuzz '^FuzzStrictJSON$' -fuzztime=3s -parallel=2 ./internal/application
(
    cd testing/containers
    go mod tidy -diff
    go mod verify
    go test -race -count=1 -v ./...
)
CGO_ENABLED=0 GOOS=linux GOARCH="$arch" GOFLAGS= go build -trimpath -o "$work/kitapi" .
chmod 0555 "$work/kitapi"
img=$(COPYFILE_DISABLE=1 tar -C "$work" -cf - kitapi | docker import -)
cid=$(docker run --cap-drop=ALL --network none --read-only --tmpfs /data:rw,noexec,nosuid,size=128m \
    -e AUTH_MODE=dev -e APP_ENV=development -e DATABASE_URL=/data/kit.sqlite -d "$img" /kitapi)
sleep 2
profile_run() {
    docker run --rm -i --network "container:$cid" --cap-drop=ALL \
        -e PROFILE="$1" -e SOAK_DURATION="$2" -e KIMEPOP_P95="$3" \
        grafana/k6:1.0.0@sha256:f21270290d702cbf0a7d6ba5d7ed100b63bcb233b558b885ed787547b3488279 run --no-usage-report --quiet - <testing/k6.js
}
for profile in load stress soak; do
    profile_run "$profile" 90s 500 >"$work/k6" 2>&1 || { tail -30 "$work/k6"; exit 1; }
    grep -E 'checks_succeeded|http_req_duration|iterations\.' "$work/k6"
    echo "PASS $profile"
done
status=0
profile_run soak 3s 0.000001 >"$work/regression" 2>&1 || status=$?
test "$status" -eq 99 && grep -q 'http_req_duration' "$work/regression" || {
    tail -20 "$work/regression"
    exit 1
}
echo "PASS regression threshold"
