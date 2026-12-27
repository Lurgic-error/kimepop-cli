#!/bin/sh
set -eu
umask 077
: "${KIMEPOP_BACKUP_KEY:?Set a base64 encoded 32 byte key}"
: "${BACKUP_DIR:?Set a private backup directory}"
export KIMEPOP_BACKUP_PATH="$BACKUP_DIR/$(date -u +%Y%m%dT%H%M%SZ).snapshot"
set -C
kimepop-go backup >"$KIMEPOP_BACKUP_PATH.manifest"
