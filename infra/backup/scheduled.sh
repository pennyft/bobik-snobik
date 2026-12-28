#!/bin/sh
# Host scheduler. A missing external mount must never silently redirect backups to the system disk.
set -eu
cd "${BOBIK_ROOT:?}"
: "${BACKUP_DIR:?}"
case "${BACKUP_STORAGE_MODE:-mount}" in
 mount) mountpoint -q "$BACKUP_DIR" || { echo "External backup mount missing" >&2; exit 1; } ;;
 local-telegram)
   [ -d "$BACKUP_DIR" ] && [ "$BACKUP_DIR" != / ] &&
     [ "$(realpath -e "$BACKUP_DIR")" = "$BACKUP_DIR" ] &&
     [ -f "$BACKUP_DIR/.bobik-local-backups" ] ||
     { echo "Dedicated local backup directory not confirmed" >&2; exit 1; }
   ;;
 *) echo "Invalid BACKUP_STORAGE_MODE" >&2; exit 2 ;;
esac
umask 022
record() {
 tmp=$(mktemp "$BACKUP_DIR/.job-XXXXXXXX") || return 1
 printf '%s\n' "$2" > "$tmp" && chmod 0644 "$tmp" && mv -T "$tmp" "$BACKUP_DIR/$1"
}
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
   if run daily; then rm -f "$BACKUP_DIR/.daily-failed.json"
   else record .daily-failed.json true; exit 1; fi
   ;;
 cloud)
   [ -n "${RCLONE_DEST:-}" ] || exit 0
   lock 1800
   upload() {
     for archive in "$BACKUP_DIR"/bobik-?????????????-??????????.backup; do
       [ -f "$archive" ] || continue
       latest=$archive
     done
     [ -n "${latest:-}" ] && [ ! -L "$latest" ] && [ ! -L "$latest.json" ] || return 1
     hash=$(jq -er '.sha256' "$latest.json") || return 1
     printf '%s  %s\n' "$hash" "$latest" | sha256sum -c - >/dev/null || return 1
     rclone copyto "$latest" "$RCLONE_DEST/${latest##*/}" &&
       rclone copyto "$latest.json" "$RCLONE_DEST/${latest##*/}.json"
   }
   if upload; then
     record .cloud-success.json "$(date +%s000)"
     rm -f "$BACKUP_DIR/.cloud-failed.json"
   else record .cloud-failed.json true; exit 1; fi
   ;;
 telegram)
   : "${BOT_QUEUE:?}"
   # An alarm must not prevent a requested backup.
   result=0
   if [ -f "$BOT_QUEUE/backup" ]; then
     lock 0
     docker compose -f compose.production.yaml run --rm --no-deps -T \
       --volume "$BOT_QUEUE:/requests:ro" ops requested
   fi
   exit "$result"
   ;;
 monitor)
   run snapshot
   ;;
 *) exit 2 ;;
esac
