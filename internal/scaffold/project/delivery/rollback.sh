#!/bin/sh
set -eu
case "${1-}" in
blue) previous=green ;;
green) previous=blue ;;
*) exit 2 ;;
esac
case "${2-}" in
--dry-run) echo "Switch from $1 to $previous"; exit ;;
--apply) : "${NAMESPACE:?Set the target namespace}" ;;
*) exit 2 ;;
esac
kubectl -n "$NAMESPACE" rollout status "deployment/api-$previous" --timeout=90s
kubectl -n "$NAMESPACE" patch service api --type=json -p "[{\"op\":\"test\",\"path\":\"/spec/selector/track\",\"value\":\"$1\"},{\"op\":\"replace\",\"path\":\"/spec/selector/track\",\"value\":\"$previous\"}]"
