#!/bin/sh
# Host scheduler. A missing external mount must never silently redirect backups to the system disk.
set -eu
cd "${BOBIK_ROOT:?}"
: "${BACKUP_DIR:?}"
mountpoint -q "$BACKUP_DIR" || { echo "External backup mount missing" >&2; exit 1; }
run() {
 docker compose -f compose.production.yaml run --rm --no-deps -T ops "$@"
}
case "$1" in
 daily)
   run backup
   run check
   run retain
   ;;
 monitor)
   run monitor
   ;;
 *) exit 2 ;;
esac
