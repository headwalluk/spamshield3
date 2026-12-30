#!/bin/bash
#
# update-blocklist.sh — cron wrapper for `ss3 blocklist update`.
#
# The pipeline itself (import → create → metrics → db clean) is in the CLI; this only does
# what has to run outside Node: put node on PATH under cron, let the web server
# read the exported file, and flush the website's RBL-timestamp cache.
# See docs/blocklist.md.
#
# Options, passed on to the CLI:
#   --daily         also import the once-a-day sources (bad networks, datacenter ASNs)
#   --import-only   import, but don't rebuild the exported blocklist
#
# Typical cron entries (every 2 hours, one of them the daily run):
#   0 4 * * *          /path/to/spamshield3/bin/update-blocklist.sh --daily >> /var/log/spamshield-blocklist.log 2>&1
#   0 0,2,6-22/2 * * * /path/to/spamshield3/bin/update-blocklist.sh >> /var/log/spamshield-blocklist.log 2>&1

set -euo pipefail

IS_IMPORT_ONLY=no
for ARGUMENT in "$@"; do
  case "${ARGUMENT}" in
    --daily) ;;
    --import-only) IS_IMPORT_ONLY=yes ;;
    *)
      echo "Usage: $(basename "$0") [--daily] [--import-only]" >&2
      echo "Runs the blocklist pipeline: import -> create -> metrics refresh -> db clean." >&2
      echo "For individual steps, use: ./bin/ss3 blocklist <import|create>, ./bin/ss3 db clean" >&2
      exit 2
      ;;
  esac
done

# --- Deployment settings ------------------------------------------------------

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# Must match SS3_BLOCKLIST_DIR in .env.
BLOCKLIST_DIR="${BLOCKLIST_DIR:-/var/local/spamshield}"
BLOCKLIST_FILE="${BLOCKLIST_DIR}/ip-block-list.txt"
WEB_GROUP="${WEB_GROUP:-www-data}"

# WordPress site whose RBL-timestamp transient is flushed after export. Set it in the cron entry; empty skips it.
WP_SITE_DIR="${WP_SITE_DIR:-}"
WP_TRANSIENT="sssrv_rbl_timestamp"

# --- Make node available under cron -------------------------------------------

if [ -s "${HOME}/.nvm/nvm.sh" ]; then
  # shellcheck disable=SC1091
  source "${HOME}/.nvm/nvm.sh"
fi

cd "${PROJECT_DIR}"

# --- Run the pipeline ---------------------------------------------------------

# A failed daily import exits non-zero after the blocklist is rebuilt, so finish the job first.
UPDATE_STATUS=0
./bin/ss3 blocklist update "$@" || UPDATE_STATUS=$?

if [ "${IS_IMPORT_ONLY}" = no ]; then
  if [ -f "${BLOCKLIST_FILE}" ]; then
    chown ":${WEB_GROUP}" "${BLOCKLIST_FILE}" || echo "WARNING: could not chown ${BLOCKLIST_FILE}"
  else
    echo "WARNING: ${BLOCKLIST_FILE} not found — does SS3_BLOCKLIST_DIR match .env?"
  fi

  # Bust the website's RBL-timestamp cache.
  if [ -n "${WP_SITE_DIR}" ] && [ -d "${WP_SITE_DIR}" ]; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] Flushing website RBL timestamp"
    (cd "${WP_SITE_DIR}" && wp transient delete "${WP_TRANSIENT}") || echo "WARNING: wp transient delete failed"
  fi
fi

exit "${UPDATE_STATUS}"
