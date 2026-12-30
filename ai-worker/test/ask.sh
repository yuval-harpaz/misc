#!/bin/bash
# Runs ask.mjs with the OpenRouter key taken from ORout in ~/.profile. The key is not printed.
line=$(grep -E '^[[:space:]]*(export[[:space:]]+)?ORout=' "$HOME/.profile" | tail -1)
value=${line#*=}
value=${value#[\"\']}
value=${value%[\"\']}
export OPENROUTER_KEY="$value"
script=ask.mjs
if [ "$1" = browser ] || [ "$1" = bilingual ]; then script=$1.mjs; shift; fi
exec node "$(dirname "$0")/$script" "$@"
