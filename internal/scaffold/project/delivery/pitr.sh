#!/bin/sh
# Emit recovery settings for a separate, trusted PostgreSQL base backup.
set -eu
test "$#" -eq 1
test "${#1}" = 20
printf '%s\n' "$1" | LC_ALL=C grep -Eq '^[0-9]{4}-(0[1-9]|1[012])-(0[1-9]|[12][0-9]|3[01])T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]Z$'
cat <<CONFIG
restore_command = 'cp /archive/%f "%p"'
recovery_target_time = '$1'
recovery_target_action = 'pause'
CONFIG
