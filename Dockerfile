# Go: engine as WASM for the browser, plus the API server.
FROM golang:1.26 AS go
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY engine engine
COPY cmd cmd
COPY internal internal
RUN GOOS=js GOARCH=wasm go build -ldflags="-s -w" -o /out/engine.wasm ./cmd/wasm \
 && cp "$(go env GOROOT)/lib/wasm/wasm_exec.js" /out/ \
 && CGO_ENABLED=0 go build -ldflags="-s -w" -o /out/server ./cmd/server

# Web: Vite build with the engine copied into public/.
FROM node:26-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci
COPY web .
COPY --from=go /out/engine.wasm /out/wasm_exec.js public/
RUN npm run build && gzip -9 -k dist/engine.wasm

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=go /out/server /server
COPY --from=web /web/dist /web
ENV STATIC_DIR=/web
EXPOSE 8080
ENTRYPOINT ["/server"]
