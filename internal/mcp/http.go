package mcp

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"
)

// HTTP transport paths.
const (
	// HTTPPath is the JSON-RPC endpoint of the loopback Streamable HTTP server.
	HTTPPath = "/mcp"
	// HealthPath is the unauthenticated liveness endpoint.
	HealthPath = "/health"
)

// MaxHTTPRequestBodyBytes caps one HTTP request body (16 MB) so a single call
// cannot exhaust memory.
const MaxHTTPRequestBodyBytes = 16 << 20

// httpShutdownTimeout bounds the graceful shutdown started by context cancellation.
const httpShutdownTimeout = 5 * time.Second

// ValidateLoopbackBindAddr rejects anything that is not a loopback host:port.
// Only 127.0.0.1, localhost and ::1 are accepted, with any port including :0.
// Wildcard addresses such as 0.0.0.0 or [::] are refused so an MCP endpoint can
// never be reachable from another machine.
func ValidateLoopbackBindAddr(bindAddr string) error {
	addr := strings.TrimSpace(bindAddr)
	if addr == "" {
		return errors.New("mcp http: bind address is empty")
	}
	host, port, err := net.SplitHostPort(addr)
	if err != nil {
		return fmt.Errorf("mcp http: bind address %q must be host:port (for example 127.0.0.1:0): %w", bindAddr, err)
	}
	if !isLoopbackHost(host) {
		return fmt.Errorf("mcp http: bind address %q is not loopback; only 127.0.0.1, localhost and ::1 are allowed", bindAddr)
	}
	if err := validatePort(port); err != nil {
		return fmt.Errorf("mcp http: bind address %q: %w", bindAddr, err)
	}
	return nil
}

// isLoopbackHost reports whether host is one of the three accepted loopback
// names. Brackets are stripped so "[::1]" and "::1" behave the same.
func isLoopbackHost(host string) bool {
	h := strings.ToLower(strings.TrimSpace(host))
	h = strings.TrimPrefix(h, "[")
	h = strings.TrimSuffix(h, "]")
	switch h {
	case "127.0.0.1", "localhost", "::1":
		return true
	default:
		return false
	}
}

// validatePort requires a numeric port in range.
func validatePort(port string) error {
	if port == "" {
		return errors.New("port is empty")
	}
	n, err := strconv.Atoi(port)
	if err != nil {
		return fmt.Errorf("port %q is not a number", port)
	}
	if n < 0 || n > 65535 {
		return fmt.Errorf("port %d is out of range", n)
	}
	return nil
}

// originAllowed implements the DNS-rebinding guard: no Origin header (native
// clients) is fine, and a browser Origin is only accepted when the page itself
// was served from loopback.
func originAllowed(origin string) bool {
	if strings.TrimSpace(origin) == "" {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return false
	}
	return isLoopbackHost(u.Hostname())
}

// HTTPServer serves the MCP core over a loopback-only Streamable HTTP endpoint.
type HTTPServer struct {
	srv      *Server
	bindAddr string
	token    string
	handler  http.Handler
	conns    *connSet

	mu       sync.Mutex
	httpSrv  *http.Server
	listener net.Listener
	addr     string
	starting bool
	started  bool
	stopped  bool
	serveErr error
	done     chan struct{}
}

// NewHTTPServer validates bindAddr and prepares an HTTP transport for srv.
// token may be empty, which disables bearer authentication (the endpoint is
// still loopback-only and origin-guarded).
func NewHTTPServer(srv *Server, bindAddr, token string) (*HTTPServer, error) {
	if srv == nil {
		return nil, errors.New("mcp http: nil server")
	}
	if err := ValidateLoopbackBindAddr(bindAddr); err != nil {
		return nil, err
	}
	h := &HTTPServer{srv: srv, bindAddr: strings.TrimSpace(bindAddr), token: token, conns: newConnSet()}
	h.handler = h.buildHandler()
	return h, nil
}

// connSet tracks accepted connections so Shutdown can close the ones that never
// sent a request. net/http keeps such connections in StateNew and only treats
// them as idle after five seconds, which would otherwise stall a graceful
// shutdown for the whole timeout.
type connSet struct {
	mu    sync.Mutex
	conns map[net.Conn]http.ConnState
}

// newConnSet returns an empty connection set.
func newConnSet() *connSet {
	return &connSet{conns: make(map[net.Conn]http.ConnState)}
}

// stateChange is the http.Server ConnState hook.
func (c *connSet) stateChange(conn net.Conn, state http.ConnState) {
	c.mu.Lock()
	defer c.mu.Unlock()
	switch state {
	case http.StateNew:
		c.conns[conn] = state
	case http.StateClosed, http.StateHijacked:
		delete(c.conns, conn)
	default:
		if _, ok := c.conns[conn]; ok {
			c.conns[conn] = state
		}
	}
}

// closeUnstarted closes connections that have not sent a request yet.
func (c *connSet) closeUnstarted() {
	c.mu.Lock()
	defer c.mu.Unlock()
	for conn, state := range c.conns {
		if state == http.StateNew {
			_ = conn.Close()
			delete(c.conns, conn)
		}
	}
}

// len reports how many connections are still tracked (used by tests).
func (c *connSet) len() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.conns)
}

// Handler returns the origin-guarded HTTP handler. It is exported so the
// endpoint can be mounted in an existing server or an httptest server.
func (h *HTTPServer) Handler() http.Handler { return h.handler }

// Addr returns the actual listening address (for example 127.0.0.1:54321), or
// an empty string before Start.
func (h *HTTPServer) Addr() string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.addr
}

// EndpointURL returns the full MCP endpoint URL clients must POST to, or an
// empty string before Start.
func (h *HTTPServer) EndpointURL() string {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.addr == "" {
		return ""
	}
	return "http://" + h.addr + HTTPPath
}

// ServeError reports a fatal accept-loop error, if any.
func (h *HTTPServer) ServeError() error {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.serveErr
}

// Start listens on the configured loopback address and serves in the
// background. It returns once the listener is open, so Addr and EndpointURL
// are valid immediately afterwards. Cancelling ctx shuts the server down.
func (h *HTTPServer) Start(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	h.mu.Lock()
	if h.started || h.starting {
		h.mu.Unlock()
		return errors.New("mcp http: server already started")
	}
	h.starting = true
	h.mu.Unlock()

	ln, err := net.Listen("tcp", h.bindAddr)
	if err != nil {
		h.mu.Lock()
		h.starting = false
		h.mu.Unlock()
		return fmt.Errorf("mcp http: listen %q: %w", h.bindAddr, err)
	}

	httpSrv := &http.Server{
		Handler:           h.handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
		ConnState:         h.conns.stateChange,
	}

	h.mu.Lock()
	h.listener = ln
	h.httpSrv = httpSrv
	h.addr = ln.Addr().String()
	h.done = make(chan struct{})
	h.starting = false
	h.started = true
	done := h.done
	h.mu.Unlock()

	go func() {
		defer close(done)
		if serveErr := httpSrv.Serve(ln); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) {
			h.mu.Lock()
			h.serveErr = serveErr
			h.mu.Unlock()
		}
	}()

	if stop := ctx.Done(); stop != nil {
		go func() {
			select {
			case <-stop:
				shutdownCtx, cancel := context.WithTimeout(context.Background(), httpShutdownTimeout)
				defer cancel()
				_ = h.Shutdown(shutdownCtx)
			case <-done:
			}
		}()
	}
	return nil
}

// Shutdown gracefully stops the server and waits for the serve goroutine to
// exit, so no goroutine is left behind. It is safe to call more than once.
func (h *HTTPServer) Shutdown(ctx context.Context) error {
	if ctx == nil {
		ctx = context.Background()
	}
	h.mu.Lock()
	if !h.started || h.stopped {
		h.mu.Unlock()
		return nil
	}
	h.stopped = true
	httpSrv, done := h.httpSrv, h.done
	h.mu.Unlock()

	var shutdownErr error
	if httpSrv != nil {
		// Close connections that never sent a request first: http.Server keeps
		// them in StateNew for five seconds, which would delay a graceful stop.
		h.conns.closeUnstarted()
		if err := httpSrv.Shutdown(ctx); err != nil {
			shutdownErr = err
			// A timed-out graceful shutdown must still release the port and the
			// accept loop, otherwise Shutdown itself would leak.
			_ = httpSrv.Close()
		}
	}
	if done != nil {
		<-done
	}
	return shutdownErr
}

// buildHandler wires the origin guard, the health endpoint and the JSON-RPC
// endpoint together.
func (h *HTTPServer) buildHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc(HealthPath, h.handleHealth)
	mux.HandleFunc(HTTPPath, h.handleMCP)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !originAllowed(r.Header.Get("Origin")) {
			writeJSON(w, http.StatusForbidden, map[string]any{"error": "origin not allowed"})
			return
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		// Echo an allowed loopback Origin so a local web UI can read the reply;
		// non-loopback origins never reach a handler.
		if origin := strings.TrimSpace(r.Header.Get("Origin")); origin != "" {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Add("Vary", "Origin")
		}
		mux.ServeHTTP(w, r)
	})
}

// handleHealth answers GET /health without authentication.
func (h *HTTPServer) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"status":        "ok",
		"auth_required": h.token != "",
	})
}

// handleMCP is the JSON-RPC endpoint: POST only, bearer-authenticated when a
// token is configured, body capped at MaxHTTPRequestBodyBytes.
func (h *HTTPServer) handleMCP(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodOptions {
		// Browser preflight from an allowed loopback page. Preflights never
		// carry the bearer token, so they are answered before the auth check.
		if strings.TrimSpace(r.Header.Get("Origin")) == "" {
			w.Header().Set("Allow", "POST, OPTIONS")
			writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "method not allowed"})
			return
		}
		w.Header().Set("Access-Control-Allow-Methods", "POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization")
		w.Header().Set("Access-Control-Max-Age", "600")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if r.Method != http.MethodPost {
		// No SSE stream and no session termination: GET/DELETE are 405.
		w.Header().Set("Allow", "POST, OPTIONS")
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{
			"error": "this Inkpoint MCP endpoint only accepts POST JSON-RPC requests",
		})
		return
	}
	if !h.authorized(r) {
		w.Header().Set("WWW-Authenticate", `Bearer realm="inkpoint"`)
		writeJSON(w, http.StatusUnauthorized, map[string]any{"error": "missing or invalid bearer token"})
		return
	}

	r.Body = http.MaxBytesReader(w, r.Body, MaxHTTPRequestBodyBytes)
	body, err := io.ReadAll(r.Body)
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			writeJSON(w, http.StatusRequestEntityTooLarge, map[string]any{
				"error": fmt.Sprintf("request body exceeds %d bytes", MaxHTTPRequestBodyBytes),
			})
			return
		}
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "failed to read request body"})
		return
	}

	resp := h.srv.HandleMessage(r.Context(), body)
	if resp == nil {
		// Notification accepted, nothing to return.
		w.WriteHeader(http.StatusAccepted)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(resp)
}

// authorized compares the presented bearer token in constant time.
func (h *HTTPServer) authorized(r *http.Request) bool {
	if h.token == "" {
		return true
	}
	const prefix = "bearer "
	header := r.Header.Get("Authorization")
	if len(header) <= len(prefix) || !strings.EqualFold(header[:len(prefix)], prefix) {
		return false
	}
	presented := strings.TrimSpace(header[len(prefix):])
	return subtle.ConstantTimeCompare([]byte(presented), []byte(h.token)) == 1
}

// writeJSON writes a JSON payload with a no-store cache header.
func writeJSON(w http.ResponseWriter, status int, payload any) {
	body, err := json.Marshal(payload)
	if err != nil {
		body = []byte(`{"error":"failed to encode response"}`)
		status = http.StatusInternalServerError
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

// GenerateToken returns a fresh 32-character hex bearer token (16 random bytes).
func GenerateToken() string {
	var buf [16]byte
	if _, err := rand.Read(buf[:]); err != nil {
		// crypto/rand never fails on supported platforms, and a silently zero
		// token would be far worse than crashing.
		panic("mcp: crypto/rand failed: " + err.Error())
	}
	return hex.EncodeToString(buf[:])
}

// ClientConfigJSON renders a ready-to-paste MCP client configuration that shows
// both supported connection shapes: the loopback Streamable HTTP endpoint and
// the headless --mcp-stdio command.
func ClientConfigJSON(endpointURL, token, binaryPath string) string {
	endpoint := strings.TrimSpace(endpointURL)
	if endpoint == "" {
		endpoint = "http://127.0.0.1:18734" + HTTPPath
	}
	httpEntry := map[string]any{
		"type": "http",
		"url":  endpoint,
	}
	if token = strings.TrimSpace(token); token != "" {
		httpEntry["headers"] = map[string]string{"Authorization": "Bearer " + token}
	}
	command := strings.TrimSpace(binaryPath)
	if command == "" {
		command = "inkpoint"
	}

	cfg := map[string]any{
		"mcpServers": map[string]any{
			"inkpoint": httpEntry,
			"inkpoint-stdio": map[string]any{
				"command": command,
				"args":    []string{"--mcp-stdio"},
			},
		},
		"_note": "Use the inkpoint entry (Streamable HTTP) while the Inkpoint app is running, " +
			"or inkpoint-stdio (--mcp-stdio) for headless use.",
	}
	body, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return "{}"
	}
	return string(body) + "\n"
}
