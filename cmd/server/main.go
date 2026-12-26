// Command server serves the web app, runs load tests, and proxies AI analysis.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strconv"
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
		loadtests: newLimiter(rate.Every(2*time.Second), 10), // ~30/min per visitor
		mcpCalls:  newLimiter(rate.Every(time.Second), 30),   // tool calls from Claude or ChatGPT
		analyze:   ai.Analyze,
		accounts:  readAccountConfig(),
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
	loadtests *limiter
	mcpCalls  *limiter
	analyze   func(context.Context, string, ai.Input) (ai.Advice, error)
	accounts  *accountConfig
}

func (s *server) routes(staticDir string) *http.ServeMux {
	mux := http.NewServeMux()
	mux.HandleFunc("POST /api/loadtest", s.handleLoadTest)
	mux.HandleFunc("POST /api/fit", s.handleFit)
	mux.HandleFunc("POST /api/cheapest", s.handleCheapest)
	mux.HandleFunc("POST /api/analyze", s.handleAnalyze)
	mux.HandleFunc("GET /api/account-config", s.handleAccountConfig)
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
	})
	// Claude and ChatGPT call this from their servers, so the limit is per calling address.
	mcpH := connector.Handler()
	limited := http.MaxBytesHandler(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !s.mcpCalls.allowRequest(r) {
			writeErr(w, http.StatusTooManyRequests, "Too many requests. Try again in a few seconds.")
			return
		}
		mcpH.ServeHTTP(w, r)
	}), maxBody)
	for _, m := range []string{"POST", "GET", "DELETE"} { // stateless: GET and DELETE answer 405
		mux.Handle(m+" /mcp", limited)
	}
	serveWorkspace := func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-cache")
		http.ServeFile(w, r, filepath.Join(staticDir, "index.html"))
	}
	mux.HandleFunc("GET /system-design", serveWorkspace)
	mux.HandleFunc("GET /application-design", serveWorkspace)
	mux.Handle("GET /", serveStatic(staticDir))
	return mux
}

func (s *server) handleLoadTest(w http.ResponseWriter, r *http.Request) {
	if !s.loadtests.allowRequest(r) {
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

// handleFit works out component settings from the results of a real load test.
func (s *server) handleFit(w http.ResponseWriter, r *http.Request) {
	if !s.loadtests.allowRequest(r) {
		writeErr(w, http.StatusTooManyRequests, "Too many requests at once. Wait a few seconds and try again.")
		return
	}
	var req struct {
		Graph        engine.Graph         `json:"graph"`
		Node         string               `json:"node"`
		Alone        bool                 `json:"alone"` // measured on that component itself, not on the whole design
		Measurements []engine.Measurement `json:"measurements"`
	}
	if !decode(w, r, &req) {
		return
	}
	fit, err := engine.FitTo(req.Graph, req.Node, req.Alone, req.Measurements)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, fit)
}

// handleCheapest finds the cheapest of several designs, and sizes for its components, that
// achieves the goals under a load test.
func (s *server) handleCheapest(w http.ResponseWriter, r *http.Request) {
	if !s.loadtests.allowRequest(r) {
		writeErr(w, http.StatusTooManyRequests, "Too many requests at once. Wait a few seconds and try again.")
		return
	}
	var req struct {
		Options []engine.Option `json:"options"`
		Profile engine.Profile  `json:"profile"`
		Goals   engine.Goals    `json:"goals"`
	}
	if !decode(w, r, &req) {
		return
	}
	plan, err := engine.Cheapest(req.Options, req.Profile, req.Goals)
	if err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, plan)
}

func (s *server) handleAnalyze(w http.ResponseWriter, r *http.Request) {
	// The AI runs only on the visitor's own key, used for this request only: never logged or stored.
	key := strings.TrimSpace(r.Header.Get("X-Anthropic-Key"))
	if key == "" {
		writeErr(w, http.StatusUnauthorized, "Add your Anthropic API key to ask here.")
		return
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
		status, msg := aiError(err)
		log.Printf("analyze failed: status=%d error_type=%T", status, err)
		writeErr(w, status, msg)
		return
	}
	writeJSON(w, http.StatusOK, advice)
}

func aiError(err error) (int, string) {
	if errors.Is(err, ai.ErrRefused) {
		return http.StatusUnprocessableEntity, "The AI declined to analyze this design. Try changing it and asking again."
	}
	var apiErr *anthropic.Error
	if errors.As(err, &apiErr) {
		switch {
		case apiErr.StatusCode == http.StatusUnauthorized:
			return http.StatusBadRequest, "Anthropic rejected that API key. Check it and try again."
		case apiErr.StatusCode == http.StatusTooManyRequests:
			return http.StatusTooManyRequests, "Anthropic is rate-limiting your key. Try again in a minute."
		}
	}
	return http.StatusBadGateway, "The AI couldn't be reached. Try again in a moment."
}

// serveStatic serves the built app. Cloud Run doesn't compress responses, so web/scripts/compress.mjs
// leaves a .br and a .gz copy beside each file that is worth compressing. Names under /assets/ change with
// their contents, so browsers and the CDN can keep those files; everything else is checked on each visit.
func serveStatic(dir string) http.Handler {
	files := http.FileServer(http.Dir(dir))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		urlPath := path.Clean("/" + r.URL.Path)
		name := filepath.Join(dir, filepath.FromSlash(urlPath))
		info, err := os.Stat(name)
		if err != nil { // not found, which nothing should remember
			files.ServeHTTP(w, r)
			return
		}
		if strings.HasPrefix(urlPath, "/assets/") && !info.IsDir() {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		if _, err := os.Stat(name + ".gz"); err == nil {
			w.Header().Add("Vary", "Accept-Encoding")
			accepted := strings.Join(r.Header.Values("Accept-Encoding"), ",")
			for _, c := range []struct{ encoding, suffix string }{{"br", ".br"}, {"gzip", ".gz"}} {
				if !accepts(accepted, c.encoding) {
					continue
				}
				if _, err := os.Stat(name + c.suffix); err == nil {
					w.Header().Set("Content-Encoding", c.encoding)
					w.Header().Set("Content-Type", mime.TypeByExtension(filepath.Ext(name)))
					http.ServeFile(w, r, name+c.suffix)
					return
				}
			}
		}
		files.ServeHTTP(w, r)
	})
}

// accepts reports whether an Accept-Encoding header allows an encoding.
func accepts(header, want string) bool {
	for token := range strings.SplitSeq(header, ",") {
		encoding, params, _ := strings.Cut(token, ";")
		if !strings.EqualFold(strings.TrimSpace(encoding), want) {
			continue
		}
		if params == "" {
			return true
		}
		name, value, _ := strings.Cut(strings.TrimSpace(params), "=")
		q, err := strconv.ParseFloat(strings.TrimSpace(value), 64)
		return strings.EqualFold(strings.TrimSpace(name), "q") && err == nil && q > 0 && q <= 1
	}
	return false
}

func decode(w http.ResponseWriter, r *http.Request, v any) bool {
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxBody))
	dec.DisallowUnknownFields()
	if err := dec.Decode(v); err != nil {
		writeErr(w, http.StatusBadRequest, "Couldn't read the request: "+err.Error())
		return false
	}
	if err := dec.Decode(new(json.RawMessage)); err != io.EOF {
		writeErr(w, http.StatusBadRequest, "The request must contain one JSON value.")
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

// clientIPs returns the address that connected to Cloud Run and the visitor it says it speaks for.
// Cloud Run's front end appends the connecting address to X-Forwarded-For. On a custom domain that
// is the proxy in front, and the first entry is the visitor, but anyone can make up that entry.
func clientIPs(r *http.Request) (conn, visitor string) {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		parts := strings.Split(xff, ",")
		return strings.TrimSpace(parts[len(parts)-1]), strings.TrimSpace(parts[0])
	}
	host, _, _ := net.SplitHostPort(r.RemoteAddr)
	return host, host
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

// sharedFactor is how many visitors' worth of requests one proxy address may pass on.
const sharedFactor = 10

// allowRequest limits each visitor. Visitors behind one proxy also share a wider limit, so making
// up visitor addresses gains little.
func (l *limiter) allowRequest(r *http.Request) bool {
	conn, visitor := clientIPs(r)
	l.mu.Lock()
	defer l.mu.Unlock()
	if len(l.by) > 50000 {
		l.by = map[string]*rate.Limiter{} // bound memory; resetting only loosens limits briefly
	}
	if visitor == conn {
		return l.get(conn, 1).Allow()
	}
	shared := l.get("shared "+conn, sharedFactor)
	if shared.Tokens() < 1 { // before adding an entry for a visitor who may be made up
		return false
	}
	// Not tied to conn: Firebase Hosting passes on one visitor's requests from many addresses.
	return l.get("for "+visitor, 1).Allow() && shared.Allow()
}

func (l *limiter) get(key string, factor int) *rate.Limiter {
	lim, ok := l.by[key]
	if !ok {
		lim = rate.NewLimiter(l.every*rate.Limit(factor), l.burst*factor)
		l.by[key] = lim
	}
	return lim
}
