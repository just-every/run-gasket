#!/bin/bash
set -euo pipefail
test "$GITHUB_REF" = refs/heads/sd/gasket-open-12230-1
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
seed=0948e8f4ee935bb4b23317477b54f9a76e5be471
git merge-base --is-ancestor "$seed" HEAD
git diff --quiet "$seed" HEAD -- . ':!.github/native-open' ':!.github/workflows/native-open.yml' ':!sources.lock.json'
echo "Diagnostic $GITHUB_SHA on Gasket $seed"
work=$(mktemp -d "$RUNNER_TEMP/gasket-open.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
mkdir "$work"/{home,tmp,gasket}
git archive "$seed" | tar -x -C "$work/gasket"
cp -R .github/native-open "$work/"
cd "$work/gasket"
clean=(env -i "PATH=$work/tools/bin:$(dirname "$(command -v node)"):/usr/local/bin:/usr/bin:/bin"
  HOME="$work/home" TMPDIR="$work/tmp" LANG=C.UTF-8 CI=true WRANGLER_SEND_METRICS=false
  PLAYWRIGHT_BROWSERS_PATH="$work/browsers" npm_config_store_dir="$work/store")
"${clean[@]}" bash ../native-open/prepare.sh "$1"

# The kernel tears down even detached descendants. Only loopback exists.
sudo unshare --net --pid --fork --mount-proc --kill-child bash -ec '
  ip link set lo up
  ip -brief address
  test -z "$(ip route show default)"
  test -z "$(ip -6 route show default)"
  uid=$1 gid=$2
  shift 2
  exec setpriv --reuid="$uid" --regid="$gid" --clear-groups --no-new-privs "$@"
' -- "$(id -u)" "$(id -g)" "${clean[@]}" python3 scripts/with-linux-subreaper.py node ../native-open/run.mjs "$1" 2>"$work/private-stderr"
