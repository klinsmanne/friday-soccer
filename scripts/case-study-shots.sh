#!/usr/bin/env bash
# Takes the app pictures for the owner's public case-study page, with made-up players on a local copy.
#   bash scripts/case-study-shots.sh <folder>
set -euo pipefail
OUT=$(realpath -m "${1:?Say which folder to save the pictures in}")
cd "$(dirname "$0")/.."
mkdir -p "$OUT"
bash scripts/local-db.sh
source tests/lib/testdb.sh
make_test_db fs_shots
node scripts/case-study-shots.mjs "$DB" "$(free_port)" "$OUT"
