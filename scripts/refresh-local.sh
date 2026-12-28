#!/bin/bash
#
# The same refresh the hourly job on GitHub runs, but from this machine.
#
# Movieland and Jaffa Cinema answer a home connection and refuse a data centre, so the run on
# GitHub publishes a schedule without them. A run from here fills them in, and the runs on GitHub
# carry them forward until the next one (see src/scraper/carry.ts for how long). Nothing here works
# around anyone's protection: this is a home network asking a public page what a person would.
#
# It needs no paid service: Node, git, and the free TMDB key in .env.local.
#
# Enable it as a background job:
#   ./scripts/refresh-local.sh --install
# Stop it:
#   ./scripts/refresh-local.sh --uninstall
# Run it once, now:
#   ./scripts/refresh-local.sh
#
# The job wakes every hour (and when the Mac wakes) and has two reasons to run. One is that today's run
# has not succeeded yet, which means the sources only this machine can reach were actually read. The
# other is that what is published is more than MAX_AGE_HOURS old: GitHub starts its hourly job when it
# can, which has been anything up to a day apart, and this machine is the spare. Otherwise it does
# nothing. A day the Mac is off is simply a day without a run from here.
#
# The job runs only code that is on GitHub. With edits in the tree, or commits not pushed yet, it
# waits: somebody is in the middle of something, and the site is no place to try it.
#
# A run that changes what is listed on purpose (a venue taken out, lectures hidden) would be held back
# by the check in src/scraper/gate.ts, which cannot tell it from a fault:
#   ACCEPT_CHANGES=1 ./scripts/refresh-local.sh

set -euo pipefail
cd "$(dirname "$0")/.."
ROOT=$(pwd)
LABEL=il.seret-haerev.refresh
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG=/tmp/seret-haerev-refresh.log
# Kept inside .git: it belongs to this machine, not to the project.
STAMP="$(git rev-parse --absolute-git-dir)/refresh-local-ok"
TODAY=$(TZ=Asia/Jerusalem date +%F)
# The sources the run on GitHub cannot reach, by the label the scraper reports them under.
HOME_ONLY='["movieland","jaffa cinema"]'
MAX_AGE_HOURS=4

install_job() {
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>-lc</string><string>exec "$ROOT/scripts/refresh-local.sh" --daily</string></array>
  <key>StartInterval</key><integer>3600</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
PLIST
  launchctl unload "$PLIST" 2>/dev/null || true
  launchctl load "$PLIST"
  echo "refresh enabled (checked hourly). log: $LOG"
  exit 0
}

uninstall_job() {
  launchctl unload "$PLIST" 2>/dev/null || true
  rm -f "$PLIST"
  echo "refresh disabled."
  exit 0
}

# What the data branch holds. .github/workflows/scrape.yml lists the same files.
FILES="snapshot history enrich-cache poster-cache geocode-cache summary-cache page-cache"

DAILY=no
case "${1:-}" in
  --install) install_job ;;
  --uninstall) uninstall_job ;;
  --daily) DAILY=yes ;;
  "") ;;
  *) echo "usage: $0 [--install|--uninstall|--daily]" >&2; exit 2 ;;
esac

if [ "$DAILY" = yes ]; then
  git fetch -q origin main +data:data 2>/dev/null || exit 0 # offline: nothing to compare, nowhere to publish
  AGE=$(( ($(date +%s) - $(git log -1 --format=%ct refs/heads/data)) / 3600 ))
  if [ "$(cat "$STAMP" 2>/dev/null || true)" = "$TODAY" ] && [ "$AGE" -lt "$MAX_AGE_HOURS" ]; then exit 0; fi
  if [ -n "$(git status --porcelain -- src scripts package.json package-lock.json)" ] || ! git merge-base --is-ancestor HEAD origin/main; then
    echo "--- $(date -u +%Y-%m-%dT%H:%M:%SZ) the tree has work that is not on GitHub; not running it"
    exit 0
  fi
fi

# A snapshot this machine has edited by hand is not ours to overwrite or to publish.
SNAPSHOT_WAS_CLEAN=yes
git diff --quiet -- data/snapshot.json || SNAPSHOT_WAS_CLEAN=no
GEOCODE_WAS_CLEAN=yes
git diff --quiet -- data/geocode-cache.json || GEOCODE_WAS_CLEAN=no

echo "--- $(date -u +%Y-%m-%dT%H:%M:%SZ) refreshing from $(hostname -s)"

# Start from what is published, not from what happens to be in the tree: a source that fails is
# carried forward from the previous snapshot, and the published one is the fresher of the two.
# The branch is force-pushed as a single commit every time, so the local copy can never be
# fast-forwarded: without the "+" the fetch is refused. If it cannot be fetched at all (offline),
# stop: publishing from whatever this machine fetched last would put an old schedule back.
if ! git fetch -q origin +data:data; then
  echo "--- could not fetch the published data; not publishing" >&2
  exit 1
fi
PUBLISHED=$(git rev-parse refs/heads/data)
for f in $FILES; do
  # a file the branch does not have yet is left as it is here, not emptied
  if git cat-file -e "data:$f.json" 2>/dev/null; then git show "data:$f.json" > "data/$f.json"; fi
done

npm run --silent scrape
HOME_ONLY_READ=$(node -e '
  const s = require("./data/snapshot.json");
  const need = JSON.parse(process.argv[1]);
  process.stdout.write(need.every((n) => s.sources.some((r) => r.chain === n && r.ok)) ? "yes" : "no");
' "$HOME_ONLY")

STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
for f in $FILES; do if [ -f "data/$f.json" ]; then cp "data/$f.json" "$STAGE/"; fi; done
# this branch holds data, not an app: tell Vercel not to try to build it
cp vercel.json "$STAGE/"
# Only over what this run started from. If the other machine has published in the meantime, its
# schedule is as fresh as this one, and overwriting it would lose what only it had read.
if ! (
  cd "$STAGE" &&
  git init -q -b data &&
  git config user.name "seret-haerev bot" &&
  git config user.email "bot@users.noreply.github.com" &&
  git add -A &&
  git commit -q -m "data: $(date -u +%Y-%m-%dT%H:%MZ) (local)" &&
  git push -q --force-with-lease="data:$PUBLISHED" "$(git -C "$ROOT" remote get-url origin)" data
); then PUBLISHED=""; fi

# Leave the working tree as it was found.
[ "$SNAPSHOT_WAS_CLEAN" = yes ] && git checkout -q -- data/snapshot.json
[ "$GEOCODE_WAS_CLEAN" = yes ] && git checkout -q -- data/geocode-cache.json

if [ -z "$PUBLISHED" ]; then
  echo "--- not published: another run published first, or GitHub refused; trying again in an hour" >&2
  exit 1
elif [ "$HOME_ONLY_READ" = yes ]; then
  echo "$TODAY" > "$STAMP"
  echo "--- published"
else
  echo "--- published, but a home-only source was not read; trying again in an hour"
fi
