SHELL := /bin/bash

.PHONY: wasm web build dev test run

wasm:
	GOOS=js GOARCH=wasm go build -ldflags="-s -w" -o web/public/engine.wasm ./cmd/wasm
	cp "$$(go env GOROOT)/lib/wasm/wasm_exec.js" web/public/

web/node_modules/.package-lock.json: web/package.json web/package-lock.json
	cd web && npm ci

web: wasm web/node_modules/.package-lock.json
	cd web && npm run build && gzip -9 -kf dist/engine.wasm

build: web
	CGO_ENABLED=0 go build -o bin/server ./cmd/server

test: web/node_modules/.package-lock.json
	go test ./...
	cd web && npx tsc -b && npm test

# Start the API and frontend together.
dev: web/node_modules/.package-lock.json
	cd web && npm run dev

# Production-like: one server on :8080 serving the built app.
run: build
	./bin/server
