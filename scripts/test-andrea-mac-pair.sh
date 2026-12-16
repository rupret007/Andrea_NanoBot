#!/bin/bash
# Run on a Mac as an ordinary user. All artifacts stay in a new private folder.
set -euo pipefail
umask 077
[[ $(uname -s) == Darwin && $EUID -ne 0 ]] || exit 2
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
dir=$(mktemp -d "${TMPDIR:-/tmp}/pair-check.XXXXXXXX")
cp "$(dirname "$0")/andrea-mac-pair.c" "$dir/pair.c"
cd "$dir"
export TMPDIR="$dir"
flags=(-std=c11 -Wall -Wextra -Werror)
clang "${flags[@]}" pair.c -o pair
clang "${flags[@]}" -DPAIR_FIXTURE pair.c -o pair-test
if ./pair probe 501; then exit 1; else [[ $? == 70 ]]; fi
if ./pair-test run 501; then exit 1; else [[ $? == 70 ]]; fi
for i in 1 2 3; do
  PAIR_SENTINEL=synthetic ./pair-test probe 501 99</dev/null
done
# A failed worker leaves a sibling that ignores TERM. Confirm the supervisor
# waits for its bounded retirement instead of leaving it running.
start=$SECONDS
if ./pair-test crash 501; then exit 1; else [[ $? == 1 ]]; fi
(( SECONDS-start >= 2 && SECONDS-start < 5 ))
# Stall both workers before their normal probe timeout. Both ignore TERM.
# The parent watchdog must retire them on one shared deadline.
start=$SECONDS
if ./pair-test stall 501; then exit 1; else [[ $? == 1 ]]; fi
(( SECONDS-start >= 3 && SECONDS-start < 5 ))
cat > paths.c <<'TEST'
#define main supervisor_main
#include "pair.c"
#undef main
int main(void){
  require(plain("/Library",0,true));
  require(plain(".",getuid(),true));
  require(plain("pair",getuid(),false));
  require(!plain("pair",0,false));
  require(!plain("writable",getuid(),false));
  require(!plain("link",getuid(),false));
  require(!plain("alias",getuid(),false));
  require(!plain("has-acl",getuid(),false));
  return 0;
}
TEST
touch writable target has-acl
chmod 666 writable
ln -s pair link
ln target alias
chmod +a "everyone allow read" has-acl
clang "${flags[@]}" paths.c -o paths
./paths
echo 'Unprivileged pair fixtures passed.'
