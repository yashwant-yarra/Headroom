// Command server serves the web app, runs load tests, and proxies AI analysis.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/anthropics/anthropic-sdk-go/v2"
	"golang.org/x/time/rate"

	"github.com/yashwant-yarra/Headroom/engine"
	"github.com/yashwant-yarra/Headroom/internal/ai"
	"github.com/yashwant-yarra/Headroom/internal/connector"
)

const maxBody = 256 << 10

func main() {
	port := envOr("PORT", "8080")
	srv := &server{
		ownerKey:  os.Getenv("ANTHROPIC_API_KEY"),
		loadtests: newLimiter(rate.Every(2*time.Second), 10), // ~30/min per visitor
		analyses:  newLimiter(rate.Every(6*time.Minute), 5),  // ~10/hour per visitor on the owner's key
		mcpCalls:  newLimiter(rate.Every(time.Second), 30),   // tool calls from Claude or ChatGPT
		analyze:   ai.Analyze,
	}
	if srv.ownerKey == "" {
		log.Print("ANTHROPIC_API_KEY not set: AI works only with a visitor's own key")
	}
	mux := srv.routes(envOr("STATIC_DIR", "web/dist"))
	log.Printf("listening on :%s", port)
	log.Fatal(http.ListenAndServe(":"+port, mux))
}

func envOr(k, d string) string {
	if v := os.Getenv(k); v != "" {
		return v
	}
	return d
}

type server struct {
	ownerKey  string
	loadtests *limiter
	analyses  *limiter
	mcpCalls  *limiter
	analyze   func(context.Context, string, ai.Input) (ai.Advice, error)
}

func (s *server) routes(staticDir string) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/loadtest", s.handleLoadTest)
	mux.HandleFunc("POST /api/analyze", s.handleAnalyze)
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]bool{"ownerKey": s.ownerKey != ""})
	})
	// Claude and ChatGPT call this from their servers, so the limit is per calling address.
	mcpH := connector.Handler()
	limited := http.MaxBytesHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !s.mcpCalls.allow(clientIP(r)) {
			writeErr(w, http.StatusTooManyRequests, "Too many requests. Try again in a few seconds.")
			return
		}
		mcpH.ServeHTTP(w, r)
	}), maxBody)
	for _, m := range []string{"POST", "GET", "DELETE"} { // stateless: GET and DELETE answer 405
		mux.Handle(m+" /mcp", limited)
	}
	mux.Handle("GET /", gzipWasm(staticDir, http.FileServer(http.Dir(staticDir))))
	return mux
}

func (s *server) handleLoadTest(w http.ResponseWriter, r *http.Request) {
	if !s.loadtests.allow(clientIP(r)) {
		writeErr(w, http.StatusTooManyRequests, "Too many load tests at once. Wait a few seconds and run it again.")
		return
	}
	var req struct {
		Graph   engine.Graph   `json:"graph"`
		Profile engine.Profile `json:"profile"`
	}
	if !decode(w, r, &req) {
		return
	}
	rep, err := engine.Run(req.Graph, req.Profile) // validates graph and profile
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, rep)
}

func (s *server) handleAnalyze(w http.ResponseWriter, r *http.Request) {
	// A visitor's own key is used for this request only: never logged or stored.
	key := strings.TrimSpace(r.Header.Get("X-Anthropic-Key"))
	if key == "" {
		if s.ownerKey == "" {
			writeErr(w, http.StatusServiceUnavailable, "The shared AI isn't set up on this server. Add your own Anthropic API key to use it.")
			return
		}
		if !s.analyses.allow(clientIP(r)) {
			writeErr(w, http.StatusTooManyRequests, "You've used the shared AI allowance for now. Add your own Anthropic API key to keep going, or try again later.")
			return
		}
		key = s.ownerKey
	}
	var in ai.Input
	if !decode(w, r, &in) {
		return
	}
	if err := in.Graph.Validate(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 2*time.Minute)
	defer cancel()
	advice, err := s.analyze(ctx, key, in)
	if err != nil {
		status, msg := aiError(err, key != s.ownerKey)
		log.Printf("analyze: %d: %v", status, err) // errors never contain the key
		writeErr(w, status, msg)
		return
	}
	writeJSON(w, http.StatusOK, advice)
}

func aiError(err error, visitorKey bool) (int, string) {
	if errors.Is(err, ai.ErrRefused) {
		return http.StatusUnprocessableEntity, "The AI declined to analyze this design. Try changing it and asking again."
	}
	var apiErr *anthropic.Error
	if errors.As(err, &apiErr) {
		switch {
		case apiErr.StatusCode == http.StatusUnauthorized && visitorKey:
			return http.StatusBadRequest, "Anthropic rejected that API key. Check it and try again."
		case apiErr.StatusCode == http.StatusTooManyRequests:
			return http.StatusTooManyRequests, "The AI is busy right now. Try again in a minute, or add your own Anthropic API key."
		}
	}
	return http.StatusBadGateway, "The AI couldn't be reached. Try again in a moment."
}

// gzipWasm serves engine.wasm.gz (built in the Dockerfile) to browsers that accept gzip:
// the engine is ~3 MB raw and ~1 MB gzipped, and Cloud Run doesn't compress responses.
func gzipWasm(dir string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasSuffix(r.URL.Path, ".wasm") && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			gz := filepath.Join(dir, filepath.Clean("/"+r.URL.Path)+".gz")
			if _, err := os.Stat(gz); err == nil {
				w.Header().Set("Content-Encoding", "gzip")
				w.Header().Set("Content-Type", "application/wasm")
				w.Header().Set("Vary", "Accept-Encoding")
				http.ServeFile(w, r, gz)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		writeErr(w, http.StatusBadRequest, "Couldn't read the request: "+err.Error())
		return false
	}
	return true
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}

// clientIP takes the last X-Forwarded-For entry: Cloud Run's front end appends the
// real client address there, while earlier entries can be spoofed by the client.
func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		parts := strings.Split(xff, ",")
		return strings.TrimSpace(parts[len(parts)-1])
	}
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	return host
}

// shortcut: per-instance memory, so limits multiply with Cloud Run instances; move to Memorystore if abused.
type limiter struct {
	mu    sync.Mutex
	every rate.Limit
	burst int
	by    map[string]*rate.Limiter
}

func newLimiter(every rate.Limit, burst int) *limiter {
	return &limiter{every: every, burst: burst, by: map[string]*rate.Limiter{}}
}

func (l *limiter) allow(key string) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.by) > 50000 {
		l.by = map[string]*rate.Limiter{} // bound memory; resetting only loosens limits briefly
	}
	lim, ok := l.by[key]
	if !ok {
		lim = rate.NewLimiter(l.every, l.burst)
		l.by[key] = lim
	}
	return lim.Allow()
}
