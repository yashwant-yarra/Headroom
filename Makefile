# Loads ANTHROPIC_API_KEY from .env when present.
SHELL := /bin/bash
ENV := set -a; [ -f .env ] && . ./.env; set +a;

.PHONY: wasm web build dev test run

wasm:
	GOOS=js GOARCH=wasm go build -ldflags="-s -w" -o web/public/engine.wasm ./cmd/wasm
	cp "$$(go env GOROOT)/lib/wasm/wasm_exec.js" web/public/

web: wasm
	cd web && npm install && npm run build && gzip -9 -kf dist/engine.wasm

build: web
	CGO_ENABLED=0 go build -o bin/server ./cmd/server

test:
	go test ./...
	cd web && npx tsc -b

# API on :8080 and Vite on :5173 (proxies /api). Ctrl-C stops both.
dev: wasm
	$(ENV) trap 'kill 0' EXIT; go run ./cmd/server & (cd web && npm run dev)

# Production-like: one server on :8080 serving the built app.
run: build
	$(ENV) ./bin/server
