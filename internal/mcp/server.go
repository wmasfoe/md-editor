package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"strings"
)

// Server is a transport-agnostic MCP JSON-RPC 2.0 core. A Server is immutable
// after construction and safe for concurrent use by several transports at
// once (the HTTP endpoint serves many clients in parallel).
type Server struct {
	cfg       Config
	name      string
	version   string
	tools     []tool
	toolIndex map[string]int
	resources []resource
}

// NewServer builds a server from cfg, filling in the defaults for an empty
// server name/version and an unspecified export gate.
func NewServer(cfg Config) *Server {
	if strings.TrimSpace(cfg.ServerName) == "" {
		cfg.ServerName = "inkpoint"
	}
	if strings.TrimSpace(cfg.ServerVersion) == "" {
		cfg.ServerVersion = "0.0.1"
	}
	// Copy the roots so a caller mutating its slice cannot change policy later.
	if len(cfg.AllowedRoots) > 0 {
		roots := make([]string, len(cfg.AllowedRoots))
		copy(roots, cfg.AllowedRoots)
		cfg.AllowedRoots = roots
	}

	s := &Server{
		cfg:       cfg,
		name:      cfg.ServerName,
		version:   cfg.ServerVersion,
		toolIndex: make(map[string]int),
	}
	s.tools = s.buildTools()
	for i := range s.tools {
		s.toolIndex[s.tools[i].Name] = i
	}
	s.resources = s.buildResources()
	return s
}

// Name returns the advertised server name.
func (s *Server) Name() string { return s.name }

// Version returns the advertised server version.
func (s *Server) Version() string { return s.version }

// Config returns a copy of the configuration the server was built from.
func (s *Server) Config() Config {
	cfg := s.cfg
	if len(cfg.AllowedRoots) > 0 {
		roots := make([]string, len(cfg.AllowedRoots))
		copy(roots, cfg.AllowedRoots)
		cfg.AllowedRoots = roots
	}
	return cfg
}

// exportAllowed reports whether export tools may run. A nil gate means allowed.
func (s *Server) exportAllowed() bool {
	if s.cfg.AllowExport == nil {
		return true
	}
	return s.cfg.AllowExport()
}

// HandleMessage processes one JSON-RPC message and returns the encoded
// response, or nil when nothing must be written (notifications, including
// notifications/initialized). Invalid JSON yields a -32700 Parse error.
func (s *Server) HandleMessage(ctx context.Context, raw []byte) []byte {
	if ctx == nil {
		ctx = context.Background()
	}
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return errorResponse(nullID, newRPCError(codeParseError, "Parse error: empty request"))
	}
	if trimmed[0] == '[' {
		// JSON-RPC batching was removed from MCP; answer as a single invalid request.
		return errorResponse(nullID, newRPCError(codeInvalidRequest, "Invalid Request: batch requests are not supported"))
	}

	var req request
	if err := json.Unmarshal(trimmed, &req); err != nil {
		return errorResponse(nullID, newRPCError(codeParseError, "Parse error: %v", err))
	}
	if strings.TrimSpace(req.Method) == "" {
		return errorResponse(nullID, newRPCError(codeInvalidRequest, "Invalid Request: missing method"))
	}
	// Notifications never get a response, whether or not an id slipped in.
	if req.isNotification() || strings.HasPrefix(req.Method, "notifications/") {
		s.dispatch(ctx, &req)
		return nil
	}

	result, rpcErr := s.dispatch(ctx, &req)
	if rpcErr != nil {
		return errorResponse(req.ID, rpcErr)
	}
	return resultResponse(req.ID, result)
}

// dispatch runs one method and returns either a result value or a protocol error.
func (s *Server) dispatch(ctx context.Context, req *request) (any, *rpcError) {
	switch req.Method {
	case "initialize":
		return s.handleInitialize(req.Params)
	case "ping":
		return struct{}{}, nil
	case "tools/list":
		return s.handleToolsList(), nil
	case "tools/call":
		return s.handleToolsCall(ctx, req.Params)
	case "resources/list":
		return s.handleResourcesList(), nil
	case "resources/read":
		return s.handleResourcesRead(ctx, req.Params)
	case "notifications/initialized", "notifications/cancelled", "notifications/progress":
		return nil, nil
	default:
		return nil, newRPCError(codeMethodNotFound, "Method not found: %s", req.Method)
	}
}

// initializeParams is the subset of the client initialize request we read.
type initializeParams struct {
	ProtocolVersion string         `json:"protocolVersion"`
	ClientInfo      map[string]any `json:"clientInfo"`
}

// serverInfo is the serverInfo member of the initialize result.
type serverInfo struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

// initializeResult is the initialize response payload.
type initializeResult struct {
	ProtocolVersion string         `json:"protocolVersion"`
	Capabilities    map[string]any `json:"capabilities"`
	ServerInfo      serverInfo     `json:"serverInfo"`
	Instructions    string         `json:"instructions,omitempty"`
}

// handleInitialize negotiates the protocol revision and advertises the tools
// and resources capabilities.
func (s *Server) handleInitialize(raw json.RawMessage) (any, *rpcError) {
	var params initializeParams
	if err := decodeParams(raw, &params); err != nil {
		return nil, rpcErrorFor(err)
	}
	version := ProtocolVersion
	for _, supported := range supportedProtocolVersions {
		if params.ProtocolVersion == supported {
			version = supported
			break
		}
	}
	return initializeResult{
		ProtocolVersion: version,
		Capabilities: map[string]any{
			"tools":     map[string]any{},
			"resources": map[string]any{},
		},
		ServerInfo:   serverInfo{Name: s.name, Version: s.version},
		Instructions: s.instructions(),
	}, nil
}

// instructions is a short usage hint sent with initialize.
func (s *Server) instructions() string {
	if s.cfg.Docs != nil {
		return "Inkpoint local MCP server. Tools operate on inline markdown, a markdown file path, " +
			"or the document active in the running Inkpoint app. Resources expose the active document and open tabs."
	}
	return "Inkpoint local MCP server (headless). Tools operate on inline markdown or an explicit markdown file path; " +
		"pass one of markdown, input_path, or use_active_document."
}
