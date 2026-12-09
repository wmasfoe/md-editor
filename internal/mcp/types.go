// Package mcp implements Inkpoint's local Model Context Protocol (MCP) server.
//
// The package is [零 UI]: it only imports the Go standard library plus
// internal/storage and internal/syntax, and never touches the MyGo GUI
// packages. Rendering (HTML/PDF/SVG) is reached through the Exporter
// interface so that internal/mcp stays independent of internal/pdf.
//
// The JSON-RPC 2.0 core (Server) is transport agnostic; ServeStdio speaks
// newline-delimited JSON on a pipe and HTTPServer exposes the same core over a
// loopback-only Streamable HTTP endpoint.
package mcp

import "context"

// ProtocolVersion is the default MCP protocol version advertised by Inkpoint.
const ProtocolVersion = "2025-03-26"

// supportedProtocolVersions lists the MCP revisions this server can negotiate.
// A client asking for anything else is answered with ProtocolVersion.
var supportedProtocolVersions = [...]string{"2025-03-26", "2024-11-05"}

// OpenTabInfo describes one currently open tab in a live Inkpoint GUI instance.
type OpenTabInfo struct {
	ID     string `json:"id"`
	Title  string `json:"title"`
	Path   string `json:"path,omitempty"`
	Dirty  bool   `json:"dirty"`
	Active bool   `json:"active"`
}

// ActiveDocument describes the currently focused document in Inkpoint.
type ActiveDocument struct {
	ID       string `json:"id"`
	Title    string `json:"title"`
	Path     string `json:"path,omitempty"`
	Dirty    bool   `json:"dirty"`
	Markdown string `json:"markdown"`
}

// DocumentProvider exposes live open tabs from the Inkpoint GUI app to MCP.
// Nil in headless --mcp-stdio mode (where tools operate on explicit markdown/file paths).
//
// Implementations may be called from several HTTP clients at once and must be
// safe for concurrent use.
type DocumentProvider interface {
	ListOpenTabs(ctx context.Context) ([]OpenTabInfo, error)
	ActiveDocument(ctx context.Context) (*ActiveDocument, error)
}

// ExportRequest carries parameters for inkpoint_export_html / inkpoint_export_pdf.
type ExportRequest struct {
	Markdown        string
	Title           string
	Theme           string // "light", "dark", "auto"
	BaseDir         string
	EmbedImages     bool
	IncludeTOC      bool
	ShowPageNumbers bool
}

// ExportArtifact holds the rendered bytes and metadata returned by an Exporter.
type ExportArtifact struct {
	Bytes     []byte
	PageCount int
	Title     string
	FontUsed  string
	Warnings  []string
}

// Exporter abstracts Inkpoint's pure-Go HTML/PDF/SVG renderers (wired to internal/pdf in Wave 2).
type Exporter interface {
	ExportHTML(ctx context.Context, req ExportRequest) (*ExportArtifact, error)
	ExportPDF(ctx context.Context, req ExportRequest) (*ExportArtifact, error)
	RenderMathSVG(expr string, display bool, fontSize float32, theme string) (svg string, errMsg string)
	RenderMermaidSVG(source string, maxWidth, fontSize float32, theme string) (svg string, kind string, errMsg string)
}

// Config configures an Inkpoint MCP Server.
type Config struct {
	ServerName    string           // Default "inkpoint"
	ServerVersion string           // Default "0.0.1"
	AllowExport   func() bool      // Dynamic gate (reads live settings.AI.MCP.AllowExport); nil defaults to true
	Exporter      Exporter         // Required for export & SVG tools
	Docs          DocumentProvider // Optional live GUI tabs provider
	AllowedRoots  []string         // Optional root directories allowed for reading/writing files; empty permits normal user paths (still blocking NUL bytes & enforcing atomic writes)
}
