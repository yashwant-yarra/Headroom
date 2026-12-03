#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/../.."

if [[ -f .env ]]; then
  while IFS= read -r -d '' setting; do
    export "$setting"
  done < <(node --input-type=module -e '
    import { readFileSync } from "node:fs";
    import { parseEnv } from "node:util";

    const config = parseEnv(readFileSync(".env", "utf8"));
    for (const key of ["FIREBASE_API_KEY", "FIREBASE_AUTH_DOMAIN", "FIREBASE_PROJECT_ID", "FIREBASE_APP_ID"]) {
      if (process.env[key] === undefined && config[key] !== undefined) {
        process.stdout.write(key + "=" + config[key] + "\0");
      }
    }
  ')
fi

make wasm
go build -o bin/server ./cmd/server

./bin/server &
api_pid=$!
trap 'kill "$api_pid" 2>/dev/null || true' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

node web/scripts/wait-for-api.mjs "$api_pid"
cd web
node node_modules/vite/bin/vite.js "$@"
