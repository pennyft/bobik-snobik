#!/bin/sh
# Host scheduler. A missing external mount must never silently redirect backups to the system disk.
set -eu
cd "${BOBIK_ROOT:?}"
: "${BACKUP_DIR:?}"
mountpoint -q "$BACKUP_DIR" || { echo "External backup mount missing" >&2; exit 1; }
run() {
 docker compose -f compose.production.yaml run --rm --no-deps -T ops "$@"
}
lock() {
 # Lock the verified external mount, never a file in the bot-controlled queue.
 exec 9<"$BACKUP_DIR"
 flock -w "$1" 9 || { echo "Backup busy" >&2; exit 1; }
}
case "$1" in
 daily)
   lock 1800
   run daily
   ;;
 telegram)
   : "${BOT_QUEUE:?}"
   # An alarm must not prevent a requested backup.
   result=0
   run snapshot || result=$?
   if [ -f "$BOT_QUEUE/backup" ]; then
     lock 0
     docker compose -f compose.production.yaml run --rm --no-deps -T \
       --volume "$BOT_QUEUE:/requests:ro" ops requested
   fi
   exit "$result"
   ;;
 monitor)
   run monitor
   ;;
 *) exit 2 ;;
esac
