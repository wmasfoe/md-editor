package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

// mathCall records one RenderMathSVG invocation.
type mathCall struct {
	Expr     string
	Display  bool
	FontSize float32
	Theme    string
}

// mermaidCall records one RenderMermaidSVG invocation.
type mermaidCall struct {
	Source   string
	MaxWidth float32
	FontSize float32
	Theme    string
}

// mockExporter is a deterministic stand-in for Inkpoint's real renderers.
type mockExporter struct {
	mu sync.Mutex

	htmlCalls    []ExportRequest
	pdfCalls     []ExportRequest
	mathCalls    []mathCall
	mermaidCalls []mermaidCall

	htmlOut    []byte
	pdfOut     []byte
	pageCount  int
	fontUsed   string
	warnings   []string
	mathSVG    string
	mermaidSVG string
	mermaidTyp string

	htmlErr    error
	pdfErr     error
	mathErrMsg string
	mmdErrMsg  string
}

func newMockExporter() *mockExporter {
	return &mockExporter{
		htmlOut:    []byte("<!DOCTYPE html><html><head><title>doc</title></head><body><h1>Hello</h1></body></html>"),
		pdfOut:     []byte("%PDF-1.7\nmock pdf body\n%%EOF\n"),
		pageCount:  3,
		fontUsed:   "Inkpoint CJK Sans",
		warnings:   []string{"image not found: missing.png"},
		mathSVG:    `<svg xmlns="http://www.w3.org/2000/svg" width="120" height="30"><text>E=mc²</text></svg>`,
		mermaidSVG: `<svg xmlns="http://www.w3.org/2000/svg" width="760" height="200"><g class="flowchart"/></svg>`,
		mermaidTyp: "flowchart",
	}
}

func (m *mockExporter) ExportHTML(_ context.Context, req ExportRequest) (*ExportArtifact, error) {
	m.mu.Lock()
	m.htmlCalls = append(m.htmlCalls, req)
	m.mu.Unlock()
	if m.htmlErr != nil {
		return nil, m.htmlErr
	}
	return &ExportArtifact{Bytes: m.htmlOut, Title: req.Title, Warnings: m.warnings}, nil
}

func (m *mockExporter) ExportPDF(_ context.Context, req ExportRequest) (*ExportArtifact, error) {
	m.mu.Lock()
	m.pdfCalls = append(m.pdfCalls, req)
	m.mu.Unlock()
	if m.pdfErr != nil {
		return nil, m.pdfErr
	}
	return &ExportArtifact{
		Bytes:     m.pdfOut,
		PageCount: m.pageCount,
		Title:     req.Title,
		FontUsed:  m.fontUsed,
		Warnings:  m.warnings,
	}, nil
}

func (m *mockExporter) RenderMathSVG(expr string, display bool, fontSize float32, theme string) (string, string) {
	m.mu.Lock()
	m.mathCalls = append(m.mathCalls, mathCall{Expr: expr, Display: display, FontSize: fontSize, Theme: theme})
	m.mu.Unlock()
	if m.mathErrMsg != "" {
		return "", m.mathErrMsg
	}
	return m.mathSVG, ""
}

func (m *mockExporter) RenderMermaidSVG(source string, maxWidth, fontSize float32, theme string) (string, string, string) {
	m.mu.Lock()
	m.mermaidCalls = append(m.mermaidCalls, mermaidCall{Source: source, MaxWidth: maxWidth, FontSize: fontSize, Theme: theme})
	m.mu.Unlock()
	if m.mmdErrMsg != "" {
		return "", "", m.mmdErrMsg
	}
	return m.mermaidSVG, m.mermaidTyp, ""
}

func (m *mockExporter) lastHTML() (ExportRequest, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.htmlCalls) == 0 {
		return ExportRequest{}, false
	}
	return m.htmlCalls[len(m.htmlCalls)-1], true
}

func (m *mockExporter) lastPDF() (ExportRequest, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if len(m.pdfCalls) == 0 {
		return ExportRequest{}, false
	}
	return m.pdfCalls[len(m.pdfCalls)-1], true
}

func (m *mockExporter) callCounts() (html, pdf, math, mermaid int) {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.htmlCalls), len(m.pdfCalls), len(m.mathCalls), len(m.mermaidCalls)
}

// mockDocs is a live-GUI stand-in that is safe for concurrent use.
type mockDocs struct {
	mu      sync.Mutex
	tabs    []OpenTabInfo
	active  *ActiveDocument
	listErr error
	actErr  error
}

func (d *mockDocs) ListOpenTabs(context.Context) ([]OpenTabInfo, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.listErr != nil {
		return nil, d.listErr
	}
	out := make([]OpenTabInfo, len(d.tabs))
	copy(out, d.tabs)
	return out, nil
}

func (d *mockDocs) ActiveDocument(context.Context) (*ActiveDocument, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if d.actErr != nil {
		return nil, d.actErr
	}
	if d.active == nil {
		return nil, nil
	}
	doc := *d.active
	return &doc, nil
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// rpcEnvelope mirrors one JSON-RPC response.
type rpcEnvelope struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  json.RawMessage `json:"result"`
	Error   *rpcError       `json:"error"`
}

// rawRPC sends a raw body and returns the raw response (nil for notifications).
func rawRPC(t *testing.T, s *Server, body string) []byte {
	t.Helper()
	return s.HandleMessage(context.Background(), []byte(body))
}

// mustRPC sends a well-formed request and decodes the response envelope.
func mustRPC(t *testing.T, s *Server, method string, params any) rpcEnvelope {
	t.Helper()
	req := map[string]any{"jsonrpc": "2.0", "id": 1, "method": method}
	if params != nil {
		req["params"] = params
	}
	body, err := json.Marshal(req)
	if err != nil {
		t.Fatalf("marshal request: %v", err)
	}
	out := rawRPC(t, s, string(body))
	if out == nil {
		t.Fatalf("%s: no response written", method)
	}
	var env rpcEnvelope
	if err := json.Unmarshal(out, &env); err != nil {
		t.Fatalf("%s: decode response %q: %v", method, out, err)
	}
	if env.JSONRPC != "2.0" {
		t.Fatalf("%s: jsonrpc = %q, want 2.0", method, env.JSONRPC)
	}
	return env
}

// decodeResult decodes a successful result.
func decodeResult[T any](t *testing.T, env rpcEnvelope) T {
	t.Helper()
	if env.Error != nil {
		t.Fatalf("unexpected JSON-RPC error %d: %s", env.Error.Code, env.Error.Message)
	}
	var out T
	if err := json.Unmarshal(env.Result, &out); err != nil {
		t.Fatalf("decode result %s: %v", string(env.Result), err)
	}
	return out
}

// assertRPCError asserts an error response with the given code and message fragment.
func assertRPCError(t *testing.T, env rpcEnvelope, wantCode int, wantSubstring string) {
	t.Helper()
	if env.Error == nil {
		t.Fatalf("expected JSON-RPC error %d, got result %s", wantCode, string(env.Result))
	}
	if env.Error.Code != wantCode {
		t.Fatalf("error code = %d, want %d (message %q)", env.Error.Code, wantCode, env.Error.Message)
	}
	if wantSubstring != "" && !strings.Contains(env.Error.Message, wantSubstring) {
		t.Fatalf("error message %q does not contain %q", env.Error.Message, wantSubstring)
	}
}

// mustToolCall runs a tool and requires a non-error result.
func mustToolCall(t *testing.T, s *Server, name string, args any) callToolResult {
	t.Helper()
	env := mustRPC(t, s, "tools/call", map[string]any{"name": name, "arguments": args})
	if env.Error != nil {
		t.Fatalf("%s: unexpected JSON-RPC error %d: %s", name, env.Error.Code, env.Error.Message)
	}
	res := decodeResult[callToolResult](t, env)
	if res.IsError {
		t.Fatalf("%s: unexpected isError result: %s", name, strings.Join(textContents(res), " | "))
	}
	if len(res.Content) == 0 {
		t.Fatalf("%s: empty content array", name)
	}
	return res
}

// mustToolFailure runs a tool and requires an isError result, returning its text.
func mustToolFailure(t *testing.T, s *Server, name string, args any) string {
	t.Helper()
	env := mustRPC(t, s, "tools/call", map[string]any{"name": name, "arguments": args})
	if env.Error != nil {
		t.Fatalf("%s: expected isError result, got JSON-RPC error %d: %s", name, env.Error.Code, env.Error.Message)
	}
	res := decodeResult[callToolResult](t, env)
	if !res.IsError {
		t.Fatalf("%s: expected isError result, got %s", name, strings.Join(textContents(res), " | "))
	}
	return strings.Join(textContents(res), "\n")
}

// textContents returns every content item's text.
func textContents(res callToolResult) []string {
	out := make([]string, 0, len(res.Content))
	for _, item := range res.Content {
		out = append(out, item.Text)
	}
	return out
}

// firstContent returns the first content item's text.
func firstContent(t *testing.T, res callToolResult) string {
	t.Helper()
	if len(res.Content) == 0 {
		t.Fatal("content array is empty")
	}
	return res.Content[0].Text
}

// waitFor polls cond until it is true or the timeout expires.
func waitFor(t *testing.T, timeout time.Duration, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatal("condition not met before the timeout")
}

// readFileString reads a file or fails the test.
func readFileString(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("read %s: %v", path, err)
	}
	return string(data)
}

// assertNoTempResidue fails when an atomic write left a temp file behind.
func assertNoTempResidue(t *testing.T, dir string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read dir %s: %v", dir, err)
	}
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".inkpoint-") && strings.HasSuffix(name, ".tmp") {
			t.Fatalf("atomic write left temp residue %s in %s", name, dir)
		}
	}
}

// writeTempMarkdown creates a Markdown file inside dir.
func writeTempMarkdown(t *testing.T, dir, name, content string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
	return path
}

// ---------------------------------------------------------------------------
// Protocol handshake
// ---------------------------------------------------------------------------

func TestInitializeNegotiation(t *testing.T) {
	srv := NewServer(Config{})

	cases := []struct {
		requested string
		want      string
	}{
		{"2025-03-26", "2025-03-26"},
		{"2024-11-05", "2024-11-05"},
		{"2025-06-18", ProtocolVersion},
		{"", ProtocolVersion},
		{"nonsense", ProtocolVersion},
	}
	for _, tc := range cases {
		env := mustRPC(t, srv, "initialize", map[string]any{
			"protocolVersion": tc.requested,
			"capabilities":    map[string]any{},
			"clientInfo":      map[string]any{"name": "test-client", "version": "1.0.0"},
		})
		got := decodeResult[initializeResult](t, env)
		if got.ProtocolVersion != tc.want {
			t.Errorf("initialize(%q): protocolVersion = %q, want %q", tc.requested, got.ProtocolVersion, tc.want)
		}
		if _, ok := got.Capabilities["tools"]; !ok {
			t.Errorf("initialize(%q): missing tools capability", tc.requested)
		}
		if _, ok := got.Capabilities["resources"]; !ok {
			t.Errorf("initialize(%q): missing resources capability", tc.requested)
		}
		if got.ServerInfo.Name != "inkpoint" {
			t.Errorf("initialize(%q): serverInfo.name = %q, want inkpoint", tc.requested, got.ServerInfo.Name)
		}
		if got.ServerInfo.Version != "0.0.1" {
			t.Errorf("initialize(%q): serverInfo.version = %q, want 0.0.1", tc.requested, got.ServerInfo.Version)
		}
	}
}

func TestInitializeCustomServerInfo(t *testing.T) {
	srv := NewServer(Config{ServerName: "inkpoint-test", ServerVersion: "9.9.9"})
	env := mustRPC(t, srv, "initialize", map[string]any{"protocolVersion": ProtocolVersion})
	got := decodeResult[initializeResult](t, env)
	if got.ServerInfo.Name != "inkpoint-test" || got.ServerInfo.Version != "9.9.9" {
		t.Fatalf("serverInfo = %+v", got.ServerInfo)
	}
}

func TestNotificationProducesNoResponse(t *testing.T) {
	srv := NewServer(Config{Exporter: newMockExporter()})
	bodies := []string{
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","method":"notifications/initialized","params":{}}`,
		`{"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1}}`,
		`{"jsonrpc":"2.0","method":"notifications/progress","params":{"progressToken":"t","progress":1}}`,
		`{"jsonrpc":"2.0","id":null,"method":"ping"}`,
	}
	for _, body := range bodies {
		if out := rawRPC(t, srv, body); out != nil {
			t.Errorf("%s produced a response: %s", body, out)
		}
	}
}

func TestPing(t *testing.T) {
	srv := NewServer(Config{})
	env := mustRPC(t, srv, "ping", nil)
	if env.Error != nil {
		t.Fatalf("ping error: %s", env.Error.Message)
	}
	if string(env.Result) != "{}" {
		t.Fatalf("ping result = %s, want {}", string(env.Result))
	}
	if string(env.ID) != "1" {
		t.Fatalf("ping id = %s, want 1", string(env.ID))
	}
}

// ---------------------------------------------------------------------------
// tools/list
// ---------------------------------------------------------------------------

func TestToolsListSchemas(t *testing.T) {
	srv := NewServer(Config{})
	env := mustRPC(t, srv, "tools/list", nil)
	list := decodeResult[toolsListResult](t, env)

	want := []string{
		"inkpoint_export_html",
		"inkpoint_export_pdf",
		"inkpoint_get_outline",
		"inkpoint_render_diagram",
		"inkpoint_list_open_tabs",
		"inkpoint_get_active_document",
	}
	if len(list.Tools) != len(want) {
		t.Fatalf("tools/list returned %d tools, want %d", len(list.Tools), len(want))
	}
	seen := make(map[string]bool, len(list.Tools))
	for _, tool := range list.Tools {
		seen[tool.Name] = true
		if strings.TrimSpace(tool.Description) == "" {
			t.Errorf("%s: empty description", tool.Name)
		}
		var schema map[string]any
		if err := json.Unmarshal(tool.InputSchema, &schema); err != nil {
			t.Errorf("%s: inputSchema is not valid JSON: %v", tool.Name, err)
			continue
		}
		if got := schema["$schema"]; got != "https://json-schema.org/draft/2020-12/schema" {
			t.Errorf("%s: $schema = %v", tool.Name, got)
		}
		if got := schema["type"]; got != "object" {
			t.Errorf("%s: type = %v, want object", tool.Name, got)
		}
		if got := schema["additionalProperties"]; got != false {
			t.Errorf("%s: additionalProperties = %v, want false", tool.Name, got)
		}
		props, ok := schema["properties"].(map[string]any)
		if !ok {
			t.Errorf("%s: properties is not an object", tool.Name)
			continue
		}
		if required, ok := schema["required"].([]any); ok {
			for _, req := range required {
				name, _ := req.(string)
				if _, exists := props[name]; !exists {
					t.Errorf("%s: required %q is not a declared property", tool.Name, name)
				}
			}
		}
		for name, raw := range props {
			prop, ok := raw.(map[string]any)
			if !ok {
				t.Errorf("%s.%s: property is not an object", tool.Name, name)
				continue
			}
			typ, _ := prop["type"].(string)
			switch typ {
			case "string", "boolean", "number", "integer", "array", "object":
			default:
				t.Errorf("%s.%s: unexpected type %q", tool.Name, name, typ)
			}
			if values, ok := prop["enum"].([]any); ok {
				if len(values) == 0 {
					t.Errorf("%s.%s: empty enum", tool.Name, name)
				}
				for _, v := range values {
					if _, ok := v.(string); !ok {
						t.Errorf("%s.%s: non-string enum value %v", tool.Name, name, v)
					}
				}
				if def, ok := prop["default"].(string); ok {
					found := false
					for _, v := range values {
						if v == def {
							found = true
						}
					}
					if !found {
						t.Errorf("%s.%s: default %q is not in the enum", tool.Name, name, def)
					}
				}
			}
		}
	}
	for _, name := range want {
		if !seen[name] {
			t.Errorf("tools/list is missing %s", name)
		}
	}
}

// ---------------------------------------------------------------------------
// resources
// ---------------------------------------------------------------------------

func TestResourcesHeadless(t *testing.T) {
	srv := NewServer(Config{})
	env := mustRPC(t, srv, "resources/list", nil)
	list := decodeResult[resourcesListResult](t, env)
	if list.Resources == nil {
		t.Fatal("resources must be [] and not null")
	}
	if len(list.Resources) != 0 {
		t.Fatalf("headless resources/list = %d entries, want 0", len(list.Resources))
	}
	if !strings.Contains(string(env.Result), `"resources":[]`) {
		t.Fatalf("resources/list payload = %s, want an empty array", string(env.Result))
	}

	readEnv := mustRPC(t, srv, "resources/read", map[string]any{"uri": ResourceActiveDocument})
	assertRPCError(t, readEnv, -32602, "resource unavailable")
}

func TestResourcesWithDocs(t *testing.T) {
	docs := &mockDocs{
		tabs: []OpenTabInfo{
			{ID: "tab-1", Title: "笔记.md", Path: "/tmp/笔记.md", Dirty: true, Active: true},
			{ID: "tab-2", Title: "草稿.md", Path: "/tmp/草稿.md"},
		},
		active: &ActiveDocument{ID: "tab-1", Title: "笔记.md", Path: "/tmp/笔记.md", Dirty: true, Markdown: "# 笔记\n\n正文"},
	}
	srv := NewServer(Config{Docs: docs})

	env := mustRPC(t, srv, "resources/list", nil)
	list := decodeResult[resourcesListResult](t, env)
	if len(list.Resources) != 2 {
		t.Fatalf("resources/list = %d entries, want 2", len(list.Resources))
	}
	uris := map[string]resource{}
	for _, res := range list.Resources {
		uris[res.URI] = res
		if res.Name == "" {
			t.Errorf("%s: empty name", res.URI)
		}
	}
	if _, ok := uris[ResourceActiveDocument]; !ok {
		t.Errorf("missing %s", ResourceActiveDocument)
	}
	if _, ok := uris[ResourceOpenTabs]; !ok {
		t.Errorf("missing %s", ResourceOpenTabs)
	}

	docEnv := mustRPC(t, srv, "resources/read", map[string]any{"uri": ResourceActiveDocument})
	docRes := decodeResult[resourcesReadResult](t, docEnv)
	if len(docRes.Contents) != 1 {
		t.Fatalf("active-document contents = %d, want 1", len(docRes.Contents))
	}
	if docRes.Contents[0].Text != "# 笔记\n\n正文" {
		t.Errorf("active-document text = %q", docRes.Contents[0].Text)
	}
	if docRes.Contents[0].MimeType != "text/markdown" {
		t.Errorf("active-document mimeType = %q", docRes.Contents[0].MimeType)
	}

	tabsEnv := mustRPC(t, srv, "resources/read", map[string]any{"uri": ResourceOpenTabs})
	tabsRes := decodeResult[resourcesReadResult](t, tabsEnv)
	if len(tabsRes.Contents) != 1 {
		t.Fatalf("open-tabs contents = %d, want 1", len(tabsRes.Contents))
	}
	var tabs []OpenTabInfo
	if err := json.Unmarshal([]byte(tabsRes.Contents[0].Text), &tabs); err != nil {
		t.Fatalf("open-tabs text is not a JSON array: %v", err)
	}
	if len(tabs) != 2 || tabs[0].ID != "tab-1" || !tabs[0].Active {
		t.Fatalf("open-tabs = %+v", tabs)
	}

	unknown := mustRPC(t, srv, "resources/read", map[string]any{"uri": "inkpoint://nope"})
	assertRPCError(t, unknown, -32602, "resource not found")
	missing := mustRPC(t, srv, "resources/read", map[string]any{})
	assertRPCError(t, missing, -32602, "missing resource uri")
}

func TestResourcesReadWithoutActiveDocument(t *testing.T) {
	srv := NewServer(Config{Docs: &mockDocs{}})
	env := mustRPC(t, srv, "resources/read", map[string]any{"uri": ResourceActiveDocument})
	assertRPCError(t, env, -32602, "no active document")
}

// ---------------------------------------------------------------------------
// inkpoint_export_html
// ---------------------------------------------------------------------------

func TestExportHTMLInline(t *testing.T) {
	exp := newMockExporter()
	srv := NewServer(Config{Exporter: exp})

	res := mustToolCall(t, srv, ToolExportHTML, map[string]any{
		"markdown": "# Hello\n\n正文",
	})
	if len(res.Content) != 2 {
		t.Fatalf("content items = %d, want 2 (HTML + summary)", len(res.Content))
	}
	if firstContent(t, res) != string(exp.htmlOut) {
		t.Errorf("first content item is not the rendered HTML: %q", firstContent(t, res))
	}

	var summary exportHTMLSummary
	if err := json.Unmarshal([]byte(res.Content[1].Text), &summary); err != nil {
		t.Fatalf("summary is not JSON: %v (%q)", err, res.Content[1].Text)
	}
	if summary.OutputPath != "" {
		t.Errorf("summary.output_path = %q, want empty", summary.OutputPath)
	}
	if summary.Bytes != len(exp.htmlOut) {
		t.Errorf("summary.bytes = %d, want %d", summary.Bytes, len(exp.htmlOut))
	}
	if len(summary.Warnings) != 1 {
		t.Errorf("summary.warnings = %v", summary.Warnings)
	}

	req, ok := exp.lastHTML()
	if !ok {
		t.Fatal("exporter was not called")
	}
	if req.Markdown != "# Hello\n\n正文" {
		t.Errorf("exporter markdown = %q", req.Markdown)
	}
	if req.Theme != "auto" {
		t.Errorf("default theme = %q, want auto", req.Theme)
	}
	if req.Title != "Untitled" {
		t.Errorf("default title = %q, want Untitled", req.Title)
	}
}

func TestExportHTMLAtomicWriteAndReturnContent(t *testing.T) {
	dir := t.TempDir()
	exp := newMockExporter()
	srv := NewServer(Config{Exporter: exp})
	outPath := filepath.Join(dir, "out.html")

	res := mustToolCall(t, srv, ToolExportHTML, map[string]any{
		"markdown":    "# Hello",
		"output_path": outPath,
		"theme":       "dark",
		"title":       "我的文档",
	})
	if len(res.Content) != 1 {
		t.Fatalf("content items = %d, want 1 (summary only)", len(res.Content))
	}
	var summary exportHTMLSummary
	if err := json.Unmarshal([]byte(firstContent(t, res)), &summary); err != nil {
		t.Fatalf("summary is not JSON: %v", err)
	}
	if summary.OutputPath != outPath {
		t.Errorf("summary.output_path = %q, want %q", summary.OutputPath, outPath)
	}
	if got := readFileString(t, outPath); got != string(exp.htmlOut) {
		t.Errorf("written HTML = %q", got)
	}
	assertNoTempResidue(t, dir)

	req, _ := exp.lastHTML()
	if req.Theme != "dark" {
		t.Errorf("theme = %q, want dark", req.Theme)
	}
	if req.Title != "我的文档" {
		t.Errorf("title = %q, want 我的文档", req.Title)
	}

	// return_content=true keeps the HTML alongside the summary.
	res = mustToolCall(t, srv, ToolExportHTML, map[string]any{
		"markdown":       "# Hello",
		"output_path":    filepath.Join(dir, "second.html"),
		"return_content": true,
	})
	if len(res.Content) != 2 {
		t.Fatalf("content items = %d, want 2 with return_content", len(res.Content))
	}
	if firstContent(t, res) != string(exp.htmlOut) {
		t.Errorf("return_content did not include the HTML first")
	}
}

func TestExportHTMLInputPathDerivesBaseDir(t *testing.T) {
	dir := t.TempDir()
	src := writeTempMarkdown(t, dir, "note.md", "# 标题\n\n![](img/a.png)\n")
	exp := newMockExporter()
	srv := NewServer(Config{Exporter: exp})

	mustToolCall(t, srv, ToolExportHTML, map[string]any{"input_path": src})

	req, ok := exp.lastHTML()
	if !ok {
		t.Fatal("exporter was not called")
	}
	if req.Markdown != "# 标题\n\n![](img/a.png)\n" {
		t.Errorf("markdown = %q", req.Markdown)
	}
	if req.BaseDir != dir {
		t.Errorf("base_dir = %q, want %q", req.BaseDir, dir)
	}
	if req.Title != "note" {
		t.Errorf("title = %q, want note", req.Title)
	}

	// An explicit base_dir wins over the derived one.
	mustToolCall(t, srv, ToolExportHTML, map[string]any{"input_path": src, "base_dir": "/tmp/assets"})
	req, _ = exp.lastHTML()
	if req.BaseDir != "/tmp/assets" {
		t.Errorf("explicit base_dir = %q, want /tmp/assets", req.BaseDir)
	}
}

func TestExportHTMLFromActiveDocument(t *testing.T) {
	docs := &mockDocs{active: &ActiveDocument{ID: "tab-1", Title: "报告.md", Path: "/docs/报告.md", Markdown: "# 报告"}}
	srv := NewServer(Config{Exporter: newMockExporter(), Docs: docs})

	res := mustToolCall(t, srv, ToolExportHTML, map[string]any{"use_active_document": true})
	if len(res.Content) == 0 {
		t.Fatal("empty content")
	}
	req, _ := srv.cfg.Exporter.(*mockExporter).lastHTML()
	if req.Markdown != "# 报告" {
		t.Errorf("markdown = %q", req.Markdown)
	}
	if req.Title != "报告.md" {
		t.Errorf("title = %q, want 报告.md", req.Title)
	}
	if req.BaseDir != "/docs" {
		t.Errorf("base_dir = %q, want /docs", req.BaseDir)
	}
}

// ---------------------------------------------------------------------------
// inkpoint_export_pdf
// ---------------------------------------------------------------------------

func TestExportPDFRequiresOutputPath(t *testing.T) {
	exp := newMockExporter()
	srv := NewServer(Config{Exporter: exp})

	env := mustRPC(t, srv, "tools/call", map[string]any{
		"name":      ToolExportPDF,
		"arguments": map[string]any{"markdown": "# Hello"},
	})
	assertRPCError(t, env, -32602, "output_path is required")

	if html, pdf, _, _ := exp.callCounts(); html != 0 || pdf != 0 {
		t.Fatalf("exporter was called without output_path (html=%d pdf=%d)", html, pdf)
	}
}

func TestExportPDFAtomicWrite(t *testing.T) {
	dir := t.TempDir()
	exp := newMockExporter()
	srv := NewServer(Config{Exporter: exp})
	outPath := filepath.Join(dir, "doc.pdf")

	res := mustToolCall(t, srv, ToolExportPDF, map[string]any{
		"markdown":    "# Hello",
		"output_path": outPath,
		"title":       "报告",
	})
	if len(res.Content) != 1 {
		t.Fatalf("content items = %d, want 1", len(res.Content))
	}

	var summary exportPDFSummary
	if err := json.Unmarshal([]byte(firstContent(t, res)), &summary); err != nil {
		t.Fatalf("summary is not JSON: %v", err)
	}
	if summary.OutputPath != outPath {
		t.Errorf("output_path = %q, want %q", summary.OutputPath, outPath)
	}
	if summary.Bytes != len(exp.pdfOut) {
		t.Errorf("bytes = %d, want %d", summary.Bytes, len(exp.pdfOut))
	}
	if summary.PageCount != 3 {
		t.Errorf("page_count = %d, want 3", summary.PageCount)
	}
	if summary.Title != "报告" {
		t.Errorf("title = %q, want 报告", summary.Title)
	}
	if summary.FontUsed != "Inkpoint CJK Sans" {
		t.Errorf("font_used = %q", summary.FontUsed)
	}
	if len(summary.Warnings) != 1 {
		t.Errorf("warnings = %v", summary.Warnings)
	}
	if got := readFileString(t, outPath); got != string(exp.pdfOut) {
		t.Errorf("written PDF = %q", got)
	}
	assertNoTempResidue(t, dir)

	// The summary JSON must always carry all six documented fields.
	var raw map[string]any
	if err := json.Unmarshal([]byte(firstContent(t, res)), &raw); err != nil {
		t.Fatalf("summary: %v", err)
	}
	for _, key := range []string{"output_path", "bytes", "page_count", "title", "font_used", "warnings"} {
		if _, ok := raw[key]; !ok {
			t.Errorf("summary is missing %q: %s", key, firstContent(t, res))
		}
	}

	req, _ := exp.lastPDF()
	if !req.ShowPageNumbers {
		t.Error("show_page_numbers must default to true")
	}
	if req.Theme != "light" {
		t.Errorf("theme = %q, want light", req.Theme)
	}

	// An explicit false is honoured.
	mustToolCall(t, srv, ToolExportPDF, map[string]any{
		"markdown":          "# Hello",
		"output_path":       filepath.Join(dir, "no-numbers.pdf"),
		"show_page_numbers": false,
		"theme":             "dark",
	})
	req, _ = exp.lastPDF()
	if req.ShowPageNumbers {
		t.Error("show_page_numbers = true, want false")
	}
	if req.Theme != "dark" {
		t.Errorf("theme = %q, want dark", req.Theme)
	}
}

// ---------------------------------------------------------------------------
// Export permission gate
// ---------------------------------------------------------------------------

func TestExportDisabledGate(t *testing.T) {
	dir := t.TempDir()
	exp := newMockExporter()
	allowed := false
	srv := NewServer(Config{
		Exporter:    exp,
		AllowExport: func() bool { return allowed },
	})

	htmlPath := filepath.Join(dir, "blocked.html")
	pdfPath := filepath.Join(dir, "blocked.pdf")

	htmlErr := mustToolFailure(t, srv, ToolExportHTML, map[string]any{"markdown": "# Hi", "output_path": htmlPath})
	if !strings.Contains(htmlErr, "export is disabled in Inkpoint AI/MCP settings") {
		t.Fatalf("export_html message = %q", htmlErr)
	}
	pdfErr := mustToolFailure(t, srv, ToolExportPDF, map[string]any{"markdown": "# Hi", "output_path": pdfPath})
	if !strings.Contains(pdfErr, "export is disabled in Inkpoint AI/MCP settings") {
		t.Fatalf("export_pdf message = %q", pdfErr)
	}
	if html, pdf, _, _ := exp.callCounts(); html != 0 || pdf != 0 {
		t.Fatalf("exporter ran while disabled (html=%d pdf=%d)", html, pdf)
	}
	for _, path := range []string{htmlPath, pdfPath} {
		if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("%s exists although export is disabled", path)
		}
	}

	// The gate is dynamic: flipping the setting re-enables export.
	allowed = true
	mustToolCall(t, srv, ToolExportHTML, map[string]any{"markdown": "# Hi", "output_path": htmlPath})
	if got := readFileString(t, htmlPath); got != string(exp.htmlOut) {
		t.Fatalf("written HTML = %q", got)
	}
}

// ---------------------------------------------------------------------------
// inkpoint_get_outline
// ---------------------------------------------------------------------------

const outlineSample = "# 第一章 概述\n" +
	"\n" +
	"正文段落。\n" +
	"\n" +
	"## 重复标题\n" +
	"\n" +
	"## 重复标题\n" +
	"\n" +
	"### 重复标题\n" +
	"\n" +
	"| a | b |\n" +
	"|---|---|\n" +
	"| 1 | 2 |\n" +
	"\n" +
	"$$\n" +
	"E = mc^2\n" +
	"$$\n" +
	"\n" +
	"```mermaid\n" +
	"flowchart TD\n" +
	"  A --> B\n" +
	"```\n" +
	"\n" +
	"```go\n" +
	"fmt.Println(\"hi\")\n" +
	"```\n"

func TestGetOutline(t *testing.T) {
	srv := NewServer(Config{})
	res := mustToolCall(t, srv, ToolGetOutline, map[string]any{"markdown": outlineSample})
	if len(res.Content) != 1 {
		t.Fatalf("content items = %d, want 1", len(res.Content))
	}

	var out outlineResult
	if err := json.Unmarshal([]byte(firstContent(t, res)), &out); err != nil {
		t.Fatalf("outline result is not JSON: %v", err)
	}

	wantAnchors := []string{"第一章-概述", "重复标题", "重复标题-1", "重复标题-2"}
	wantLevels := []int{1, 2, 2, 3}
	if len(out.Headings) != len(wantAnchors) {
		t.Fatalf("headings = %d, want %d: %+v", len(out.Headings), len(wantAnchors), out.Headings)
	}
	for i, h := range out.Headings {
		if h.Anchor != wantAnchors[i] {
			t.Errorf("heading %d anchor = %q, want %q", i, h.Anchor, wantAnchors[i])
		}
		if h.Level != wantLevels[i] {
			t.Errorf("heading %d level = %d, want %d", i, h.Level, wantLevels[i])
		}
		if h.Text != "第一章 概述" && h.Text != "重复标题" {
			t.Errorf("heading %d text = %q", i, h.Text)
		}
		if i > 0 && h.Offset <= out.Headings[i-1].Offset {
			t.Errorf("heading %d offset %d is not increasing", i, h.Offset)
		}
	}
	if out.Headings[0].Offset != 0 {
		t.Errorf("first heading offset = %d, want 0", out.Headings[0].Offset)
	}
	if out.Headings[0].Line != 1 {
		t.Errorf("first heading line = %d, want 1", out.Headings[0].Line)
	}
	// 重复标题 sits on line 5 of the sample.
	if out.Headings[1].Line != 5 {
		t.Errorf("second heading line = %d, want 5", out.Headings[1].Line)
	}

	stats := out.Stats
	if stats.Bytes != len(outlineSample) {
		t.Errorf("stats.bytes = %d, want %d", stats.Bytes, len(outlineSample))
	}
	if stats.Lines != 26 {
		t.Errorf("stats.lines = %d, want 26", stats.Lines)
	}
	if stats.Headings != 4 {
		t.Errorf("stats.headings = %d, want 4", stats.Headings)
	}
	if stats.Tables != 1 {
		t.Errorf("stats.tables = %d, want 1", stats.Tables)
	}
	if stats.MathBlocks != 1 {
		t.Errorf("stats.math_blocks = %d, want 1", stats.MathBlocks)
	}
	if stats.MermaidBlocks != 1 {
		t.Errorf("stats.mermaid_blocks = %d, want 1", stats.MermaidBlocks)
	}
	if stats.CodeBlocks != 2 {
		t.Errorf("stats.code_blocks = %d, want 2 (mermaid + go)", stats.CodeBlocks)
	}
}

func TestGetOutlineFromFile(t *testing.T) {
	dir := t.TempDir()
	path := writeTempMarkdown(t, dir, "outline.md", "# 只有标题\n\n正文\n")
	srv := NewServer(Config{})

	res := mustToolCall(t, srv, ToolGetOutline, map[string]any{"input_path": path})
	var out outlineResult
	if err := json.Unmarshal([]byte(firstContent(t, res)), &out); err != nil {
		t.Fatalf("outline result is not JSON: %v", err)
	}
	if len(out.Headings) != 1 || out.Headings[0].Anchor != "只有标题" {
		t.Fatalf("headings = %+v", out.Headings)
	}
	if out.Stats.Lines != 3 {
		t.Fatalf("stats.lines = %d, want 3", out.Stats.Lines)
	}
}

// ---------------------------------------------------------------------------
// inkpoint_render_diagram
// ---------------------------------------------------------------------------

func TestRenderDiagramMath(t *testing.T) {
	exp := newMockExporter()
	srv := NewServer(Config{Exporter: exp})

	res := mustToolCall(t, srv, ToolRenderDiagram, map[string]any{
		"kind":   "math",
		"source": `E = mc^2`,
	})
	if len(res.Content) != 2 {
		t.Fatalf("content items = %d, want 2 (SVG + summary)", len(res.Content))
	}
	if firstContent(t, res) != exp.mathSVG {
		t.Errorf("first content is not the SVG: %q", firstContent(t, res))
	}
	var summary diagramSummary
	if err := json.Unmarshal([]byte(res.Content[1].Text), &summary); err != nil {
		t.Fatalf("summary is not JSON: %v", err)
	}
	if summary.Kind != "math" || summary.Theme != "light" || summary.Bytes != len(exp.mathSVG) {
		t.Fatalf("summary = %+v", summary)
	}

	exp.mu.Lock()
	call := exp.mathCalls[0]
	exp.mu.Unlock()
	if call.Expr != `E = mc^2` {
		t.Errorf("expr = %q", call.Expr)
	}
	if !call.Display {
		t.Error("display must default to true")
	}
	if call.FontSize != 15 {
		t.Errorf("font_size = %v, want 15", call.FontSize)
	}
	if call.Theme != "light" {
		t.Errorf("theme = %q, want light", call.Theme)
	}

	// Explicit display=false and a custom font size.
	mustToolCall(t, srv, ToolRenderDiagram, map[string]any{
		"kind": "math", "source": "x^2", "display": false, "font_size": 22, "theme": "dark",
	})
	exp.mu.Lock()
	call = exp.mathCalls[1]
	exp.mu.Unlock()
	if call.Display {
		t.Error("display = true, want false")
	}
	if call.FontSize != 22 {
		t.Errorf("font_size = %v, want 22", call.FontSize)
	}
	if call.Theme != "dark" {
		t.Errorf("theme = %q, want dark", call.Theme)
	}
}

func TestRenderDiagramMermaidWritesSVG(t *testing.T) {
	dir := t.TempDir()
	exp := newMockExporter()
	srv := NewServer(Config{Exporter: exp})
	outPath := filepath.Join(dir, "diagram.svg")

	res := mustToolCall(t, srv, ToolRenderDiagram, map[string]any{
		"kind":        "mermaid",
		"source":      "flowchart TD\n  A --> B",
		"output_path": outPath,
		"max_width":   900,
		"font_size":   18,
	})
	if len(res.Content) != 1 {
		t.Fatalf("content items = %d, want 1 (summary only)", len(res.Content))
	}
	var summary diagramSummary
	if err := json.Unmarshal([]byte(firstContent(t, res)), &summary); err != nil {
		t.Fatalf("summary is not JSON: %v", err)
	}
	if summary.OutputPath != outPath || summary.DiagramKind != "flowchart" {
		t.Fatalf("summary = %+v", summary)
	}
	if got := readFileString(t, outPath); got != exp.mermaidSVG {
		t.Errorf("written SVG = %q", got)
	}
	assertNoTempResidue(t, dir)

	exp.mu.Lock()
	call := exp.mermaidCalls[0]
	exp.mu.Unlock()
	if call.MaxWidth != 900 || call.FontSize != 18 {
		t.Errorf("max_width/font_size = %v/%v", call.MaxWidth, call.FontSize)
	}
	if call.Source != "flowchart TD\n  A --> B" {
		t.Errorf("source = %q", call.Source)
	}

	// The default max width is 760.
	mustToolCall(t, srv, ToolRenderDiagram, map[string]any{"kind": "mermaid", "source": "graph TD\n A-->B"})
	exp.mu.Lock()
	call = exp.mermaidCalls[1]
	exp.mu.Unlock()
	if call.MaxWidth != 760 {
		t.Errorf("default max_width = %v, want 760", call.MaxWidth)
	}
}

func TestRenderDiagramErrors(t *testing.T) {
	exp := newMockExporter()
	srv := NewServer(Config{Exporter: exp})

	badKind := mustRPC(t, srv, "tools/call", map[string]any{
		"name":      ToolRenderDiagram,
		"arguments": map[string]any{"kind": "graphviz", "source": "digraph {}"},
	})
	assertRPCError(t, badKind, -32602, "kind must be")

	missingKind := mustRPC(t, srv, "tools/call", map[string]any{
		"name":      ToolRenderDiagram,
		"arguments": map[string]any{"source": "x"},
	})
	assertRPCError(t, missingKind, -32602, "kind is required")

	emptySource := mustRPC(t, srv, "tools/call", map[string]any{
		"name":      ToolRenderDiagram,
		"arguments": map[string]any{"kind": "math", "source": "   "},
	})
	assertRPCError(t, emptySource, -32602, "source is required")

	badTheme := mustRPC(t, srv, "tools/call", map[string]any{
		"name":      ToolRenderDiagram,
		"arguments": map[string]any{"kind": "math", "source": "x", "theme": "neon"},
	})
	assertRPCError(t, badTheme, -32602, "theme must be one of")

	exp.mmdErrMsg = "unexpected token at line 2"
	renderErr := mustToolFailure(t, srv, ToolRenderDiagram, map[string]any{"kind": "mermaid", "source": "flowchart"})
	if !strings.Contains(renderErr, "unexpected token at line 2") {
		t.Fatalf("render error = %q", renderErr)
	}

	// Without an exporter the tool reports a clear error instead of panicking.
	headless := NewServer(Config{})
	noRenderer := mustToolFailure(t, headless, ToolRenderDiagram, map[string]any{"kind": "math", "source": "x"})
	if !strings.Contains(noRenderer, "no renderer") {
		t.Fatalf("missing-renderer message = %q", noRenderer)
	}
}

// ---------------------------------------------------------------------------
// Live document tools
// ---------------------------------------------------------------------------

func TestOpenTabsAndActiveDocumentHeadless(t *testing.T) {
	srv := NewServer(Config{})

	res := mustToolCall(t, srv, ToolListOpenTabs, map[string]any{})
	if got := firstContent(t, res); got != "[]" {
		t.Fatalf("headless open tabs = %q, want []", got)
	}

	msg := mustToolFailure(t, srv, ToolGetActiveDocument, map[string]any{})
	if !strings.Contains(msg, "headless") {
		t.Fatalf("headless active document message = %q", msg)
	}
}

func TestOpenTabsAndActiveDocumentWithDocs(t *testing.T) {
	docs := &mockDocs{
		tabs: []OpenTabInfo{
			{ID: "tab-1", Title: "笔记.md", Path: "/tmp/笔记.md", Dirty: true, Active: true},
			{ID: "tab-2", Title: "草稿.md", Dirty: false},
		},
		active: &ActiveDocument{ID: "tab-1", Title: "笔记.md", Path: "/tmp/笔记.md", Dirty: true, Markdown: "# 笔记\n\n正文"},
	}
	srv := NewServer(Config{Docs: docs})

	res := mustToolCall(t, srv, ToolListOpenTabs, map[string]any{})
	var tabs []OpenTabInfo
	if err := json.Unmarshal([]byte(firstContent(t, res)), &tabs); err != nil {
		t.Fatalf("open tabs is not JSON: %v", err)
	}
	if len(tabs) != 2 || tabs[1].Title != "草稿.md" {
		t.Fatalf("tabs = %+v", tabs)
	}

	activeRes := mustToolCall(t, srv, ToolGetActiveDocument, map[string]any{})
	var doc ActiveDocument
	if err := json.Unmarshal([]byte(firstContent(t, activeRes)), &doc); err != nil {
		t.Fatalf("active document is not JSON: %v", err)
	}
	if doc.ID != "tab-1" || doc.Markdown != "# 笔记\n\n正文" || !doc.Dirty {
		t.Fatalf("active document = %+v", doc)
	}

	// No focused tab is an error with a clear message.
	docs.mu.Lock()
	docs.active = nil
	docs.mu.Unlock()
	msg := mustToolFailure(t, srv, ToolGetActiveDocument, map[string]any{})
	if !strings.Contains(msg, "no active document") {
		t.Fatalf("no-active message = %q", msg)
	}

	// Provider failures surface as isError results.
	docs.mu.Lock()
	docs.listErr = errors.New("gui gone")
	docs.mu.Unlock()
	if msg := mustToolFailure(t, srv, ToolListOpenTabs, map[string]any{}); !strings.Contains(msg, "gui gone") {
		t.Fatalf("list error message = %q", msg)
	}
}

// ---------------------------------------------------------------------------
// Protocol errors
// ---------------------------------------------------------------------------

func TestProtocolErrors(t *testing.T) {
	srv := NewServer(Config{Exporter: newMockExporter()})

	t.Run("parse error", func(t *testing.T) {
		for _, body := range []string{`{"jsonrpc":"2.0","id":1,"method":`, `not json at all`, ``, `{`} {
			out := rawRPC(t, srv, body)
			if out == nil {
				t.Fatalf("%q: no response", body)
			}
			var env rpcEnvelope
			if err := json.Unmarshal(out, &env); err != nil {
				t.Fatalf("%q: response is not JSON: %v", body, err)
			}
			assertRPCError(t, env, -32700, "")
			if string(env.ID) != "null" {
				t.Errorf("%q: parse error id = %s, want null", body, string(env.ID))
			}
		}
	})

	t.Run("batch rejected", func(t *testing.T) {
		out := rawRPC(t, srv, `[{"jsonrpc":"2.0","id":1,"method":"ping"}]`)
		var env rpcEnvelope
		if err := json.Unmarshal(out, &env); err != nil {
			t.Fatalf("response is not JSON: %v", err)
		}
		assertRPCError(t, env, -32600, "batch")
	})

	t.Run("method not found", func(t *testing.T) {
		env := mustRPC(t, srv, "tools/does-not-exist", nil)
		assertRPCError(t, env, -32601, "Method not found")
		if string(env.ID) != "1" {
			t.Errorf("id = %s, want 1", string(env.ID))
		}
	})

	t.Run("missing method", func(t *testing.T) {
		out := rawRPC(t, srv, `{"jsonrpc":"2.0","id":7}`)
		var env rpcEnvelope
		if err := json.Unmarshal(out, &env); err != nil {
			t.Fatalf("response is not JSON: %v", err)
		}
		assertRPCError(t, env, -32600, "missing method")
	})

	t.Run("invalid params", func(t *testing.T) {
		cases := []struct {
			name string
			body string
		}{
			{"params not an object", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":"nope"}`},
			{"name wrong type", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":42}}`},
			{"missing name", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{}}`},
			{"unknown tool", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"inkpoint_nope"}}`},
			{"arguments wrong type", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"inkpoint_export_html","arguments":"# hi"}}`},
			{"markdown wrong type", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"inkpoint_export_html","arguments":{"markdown":7}}}`},
			{"bad theme", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"inkpoint_export_html","arguments":{"markdown":"# hi","theme":"neon"}}}`},
			{"ambiguous source", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"inkpoint_get_outline","arguments":{"markdown":"# a","input_path":"/tmp/a.md"}}}`},
			{"no source", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"inkpoint_get_outline","arguments":{}}}`},
			{"active document without app", `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"inkpoint_get_outline","arguments":{"use_active_document":true}}}`},
		}
		for _, tc := range cases {
			out := rawRPC(t, srv, tc.body)
			var env rpcEnvelope
			if err := json.Unmarshal(out, &env); err != nil {
				t.Fatalf("%s: response is not JSON: %v", tc.name, err)
			}
			if env.Error == nil || env.Error.Code != -32602 {
				t.Errorf("%s: expected -32602, got %s", tc.name, out)
			}
		}
	})
}

// ---------------------------------------------------------------------------
// Path guard
// ---------------------------------------------------------------------------

func TestPathGuardRejectsNULByte(t *testing.T) {
	srv := NewServer(Config{Exporter: newMockExporter()})
	msg := mustToolFailure(t, srv, ToolExportHTML, map[string]any{
		"input_path": "/tmp/a\x00b.md",
	})
	if !strings.Contains(msg, "NUL") {
		t.Fatalf("message = %q, want a NUL rejection", msg)
	}
}

func TestPathGuardAllowedRoots(t *testing.T) {
	allowedDir := t.TempDir()
	blockedDir := t.TempDir()
	exp := newMockExporter()
	srv := NewServer(Config{Exporter: exp, AllowedRoots: []string{allowedDir}})

	inside := writeTempMarkdown(t, allowedDir, "inside.md", "# 允许\n")
	mustToolCall(t, srv, ToolGetOutline, map[string]any{"input_path": inside})

	outside := writeTempMarkdown(t, blockedDir, "outside.md", "# 禁止\n")
	msg := mustToolFailure(t, srv, ToolGetOutline, map[string]any{"input_path": outside})
	if !strings.Contains(msg, "outside the allowed roots") {
		t.Fatalf("read outside roots message = %q", msg)
	}

	writeMsg := mustToolFailure(t, srv, ToolExportHTML, map[string]any{
		"markdown":    "# x",
		"output_path": filepath.Join(blockedDir, "out.html"),
	})
	if !strings.Contains(writeMsg, "outside the allowed roots") {
		t.Fatalf("write outside roots message = %q", writeMsg)
	}
	if _, err := os.Stat(filepath.Join(blockedDir, "out.html")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("a write outside the allowed roots still created a file")
	}

	// Writes inside the roots are atomic and land on disk.
	target := filepath.Join(allowedDir, "out.html")
	mustToolCall(t, srv, ToolExportHTML, map[string]any{"markdown": "# x", "output_path": target})
	if got := readFileString(t, target); got != string(exp.htmlOut) {
		t.Fatalf("written HTML = %q", got)
	}
	assertNoTempResidue(t, allowedDir)
}

func TestPathGuardRejectsSymlinkEscape(t *testing.T) {
	allowedDir := t.TempDir()
	blockedDir := t.TempDir()
	secret := writeTempMarkdown(t, blockedDir, "secret.md", "# 机密\n")

	link := filepath.Join(allowedDir, "link.md")
	if err := os.Symlink(secret, link); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}

	srv := NewServer(Config{AllowedRoots: []string{allowedDir}})
	msg := mustToolFailure(t, srv, ToolGetOutline, map[string]any{"input_path": link})
	if !strings.Contains(msg, "outside") {
		t.Fatalf("symlink escape message = %q", msg)
	}
}

func TestPathGuardEmptyPath(t *testing.T) {
	srv := NewServer(Config{Exporter: newMockExporter()})
	env := mustRPC(t, srv, "tools/call", map[string]any{
		"name":      ToolExportHTML,
		"arguments": map[string]any{"markdown": "# hi", "output_path": "   "},
	})
	// An all-blank output_path behaves like "not provided" and returns inline HTML.
	res := decodeResult[callToolResult](t, env)
	if res.IsError {
		t.Fatalf("blank output_path should fall back to inline output: %s", strings.Join(textContents(res), " | "))
	}
}

// ---------------------------------------------------------------------------
// Stdio transport
// ---------------------------------------------------------------------------

func TestServeStdio(t *testing.T) {
	exp := newMockExporter()
	srv := NewServer(Config{Exporter: exp})

	bigMarkdown := strings.Repeat("## 章节\n\n这是一个用于验证大报文传输的段落。\n\n", 6000)
	if len(bigMarkdown) < 200*1024 {
		t.Fatalf("test payload is only %d bytes", len(bigMarkdown))
	}
	toolCallLine, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      ToolExportHTML,
			"arguments": map[string]any{"markdown": bigMarkdown},
		},
	})
	if err != nil {
		t.Fatalf("marshal big request: %v", err)
	}

	lines := []string{
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"stdio-test","version":"1"}}}`,
		`{"jsonrpc":"2.0","method":"notifications/initialized"}`,
		`{"jsonrpc":"2.0","id":2,"method":"ping"}`,
		string(toolCallLine),
	}

	pr, pw := io.Pipe()
	var out bytes.Buffer
	done := make(chan error, 1)
	go func() { done <- srv.ServeStdio(context.Background(), pr, &out) }()

	go func() {
		for _, line := range lines {
			if _, writeErr := pw.Write([]byte(line + "\n")); writeErr != nil {
				return
			}
		}
		_ = pw.Close()
	}()

	select {
	case serveErr := <-done:
		if serveErr != nil {
			t.Fatalf("ServeStdio returned %v", serveErr)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("ServeStdio did not return on EOF")
	}

	raw := strings.Split(strings.TrimRight(out.String(), "\n"), "\n")
	if len(raw) != 3 {
		t.Fatalf("got %d response lines, want 3 (the notification must not answer):\n%s", len(raw), out.String())
	}
	var ids []string
	for _, line := range raw {
		var env rpcEnvelope
		if err := json.Unmarshal([]byte(line), &env); err != nil {
			t.Fatalf("response line is not JSON: %v (%q)", err, line)
		}
		if env.JSONRPC != "2.0" {
			t.Errorf("jsonrpc = %q", env.JSONRPC)
		}
		ids = append(ids, string(env.ID))
	}
	if strings.Join(ids, ",") != "1,2,3" {
		t.Fatalf("response ids = %v, want 1,2,3", ids)
	}

	var bigEnv rpcEnvelope
	if err := json.Unmarshal([]byte(raw[2]), &bigEnv); err != nil {
		t.Fatalf("decode big response: %v", err)
	}
	bigRes := decodeResult[callToolResult](t, bigEnv)
	if bigRes.IsError {
		t.Fatalf("big request failed: %s", strings.Join(textContents(bigRes), " | "))
	}
	if req, ok := exp.lastHTML(); !ok || req.Markdown != bigMarkdown {
		t.Fatalf("the 200 KB document did not reach the exporter intact")
	}
}

func TestServeStdioLargeResponse(t *testing.T) {
	exp := newMockExporter()
	exp.htmlOut = []byte(strings.Repeat("<p>响应内容</p>", 20000)) // ~300 KB
	srv := NewServer(Config{Exporter: exp})

	pr, pw := io.Pipe()
	var out bytes.Buffer
	done := make(chan error, 1)
	go func() { done <- srv.ServeStdio(context.Background(), pr, &out) }()

	req := `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"inkpoint_export_html","arguments":{"markdown":"# hi"}}}`
	go func() {
		_, _ = pw.Write([]byte(req + "\n"))
		_ = pw.Close()
	}()

	if serveErr := <-done; serveErr != nil {
		t.Fatalf("ServeStdio returned %v", serveErr)
	}
	if out.Len() < 64*1024 {
		t.Fatalf("response line is only %d bytes", out.Len())
	}
	var env rpcEnvelope
	if err := json.Unmarshal(bytes.TrimSpace(out.Bytes()), &env); err != nil {
		t.Fatalf("large response is not JSON: %v", err)
	}
	res := decodeResult[callToolResult](t, env)
	if firstContent(t, res) != string(exp.htmlOut) {
		t.Fatal("large HTML content was truncated")
	}
}

func TestServeStdioSkipsBlankLinesAndAnswersParseErrors(t *testing.T) {
	srv := NewServer(Config{})
	pr, pw := io.Pipe()
	var out bytes.Buffer
	done := make(chan error, 1)
	go func() { done <- srv.ServeStdio(context.Background(), pr, &out) }()

	go func() {
		_, _ = pw.Write([]byte("\n\n" + "{broken\n" + `{"jsonrpc":"2.0","id":9,"method":"ping"}` + "\n"))
		_ = pw.Close()
	}()

	if serveErr := <-done; serveErr != nil {
		t.Fatalf("ServeStdio returned %v", serveErr)
	}
	lines := strings.Split(strings.TrimRight(out.String(), "\n"), "\n")
	if len(lines) != 2 {
		t.Fatalf("got %d lines, want 2 (parse error + ping):\n%s", len(lines), out.String())
	}
	var parseEnv rpcEnvelope
	if err := json.Unmarshal([]byte(lines[0]), &parseEnv); err != nil {
		t.Fatalf("parse error line is not JSON: %v", err)
	}
	assertRPCError(t, parseEnv, -32700, "")
	var pingEnv rpcEnvelope
	if err := json.Unmarshal([]byte(lines[1]), &pingEnv); err != nil {
		t.Fatalf("ping line is not JSON: %v", err)
	}
	if string(pingEnv.ID) != "9" {
		t.Fatalf("ping id = %s, want 9", string(pingEnv.ID))
	}
}

func TestServeStdioContextCancel(t *testing.T) {
	srv := NewServer(Config{})
	pr, pw := io.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.ServeStdio(ctx, pr, io.Discard) }()

	go func() { _, _ = pw.Write([]byte(`{"jsonrpc":"2.0","id":1,"method":"ping"}` + "\n")) }()
	time.Sleep(20 * time.Millisecond)
	cancel()

	select {
	case serveErr := <-done:
		if serveErr != nil {
			t.Fatalf("ServeStdio returned %v after cancel, want nil", serveErr)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("ServeStdio did not return after context cancellation")
	}
	_ = pw.Close()
}

// ---------------------------------------------------------------------------
// HTTP transport: bind validation and lifecycle
// ---------------------------------------------------------------------------

func TestValidateLoopbackBindAddr(t *testing.T) {
	bad := []string{
		"",
		"0.0.0.0:8080",
		"[::]:8080",
		"::8080",
		"127.0.0.2:8080",
		"192.168.1.10:8080",
		"example.com:8080",
		":8080",
		"127.0.0.1",
		"localhost",
		"127.0.0.1:abc",
		"127.0.0.1:70000",
		"::1:0",
	}
	for _, addr := range bad {
		if err := ValidateLoopbackBindAddr(addr); err == nil {
			t.Errorf("ValidateLoopbackBindAddr(%q) = nil, want an error", addr)
		}
	}
	good := []string{
		"127.0.0.1:0",
		"127.0.0.1:8080",
		"localhost:0",
		"localhost:18734",
		"[::1]:0",
	}
	for _, addr := range good {
		if err := ValidateLoopbackBindAddr(addr); err != nil {
			t.Errorf("ValidateLoopbackBindAddr(%q) = %v, want nil", addr, err)
		}
	}
}

func TestHTTPLifecycleAndOriginGuard(t *testing.T) {
	srv := NewServer(Config{Exporter: newMockExporter()})

	if _, err := NewHTTPServer(srv, "0.0.0.0:8080", ""); err == nil {
		t.Fatal("NewHTTPServer accepted 0.0.0.0:8080")
	}
	if _, err := NewHTTPServer(nil, "127.0.0.1:0", ""); err == nil {
		t.Fatal("NewHTTPServer accepted a nil server")
	}

	h, err := NewHTTPServer(srv, "127.0.0.1:0", "")
	if err != nil {
		t.Fatalf("NewHTTPServer: %v", err)
	}
	if h.Addr() != "" || h.EndpointURL() != "" {
		t.Fatalf("Addr/EndpointURL before Start = %q/%q, want empty", h.Addr(), h.EndpointURL())
	}
	if err := h.Start(context.Background()); err != nil {
		t.Fatalf("Start: %v", err)
	}
	if h.Addr() == "" || !strings.HasPrefix(h.Addr(), "127.0.0.1:") {
		t.Fatalf("Addr = %q", h.Addr())
	}
	wantURL := "http://" + h.Addr() + "/mcp"
	if got := h.EndpointURL(); got != wantURL {
		t.Fatalf("EndpointURL = %q, want %q", got, wantURL)
	}
	if err := h.Start(context.Background()); err == nil {
		t.Fatal("Start succeeded twice")
	}

	client := &http.Client{Timeout: 10 * time.Second}

	// /health is unauthenticated.
	resp, err := client.Get("http://" + h.Addr() + HealthPath)
	if err != nil {
		t.Fatalf("GET /health: %v", err)
	}
	body, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET /health status = %d (%s)", resp.StatusCode, body)
	}
	var health map[string]any
	if err := json.Unmarshal(body, &health); err != nil {
		t.Fatalf("health body is not JSON: %v", err)
	}
	if health["status"] != "ok" || health["auth_required"] != false {
		t.Fatalf("health = %v", health)
	}

	// initialize over the real listener.
	initBody := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"http-test","version":"1"}}}`
	resp, err = client.Post(h.EndpointURL(), "application/json", strings.NewReader(initBody))
	if err != nil {
		t.Fatalf("POST /mcp: %v", err)
	}
	initRaw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("initialize status = %d (%s)", resp.StatusCode, initRaw)
	}
	var initEnv rpcEnvelope
	if err := json.Unmarshal(initRaw, &initEnv); err != nil {
		t.Fatalf("initialize response is not JSON: %v", err)
	}
	initRes := decodeResult[initializeResult](t, initEnv)
	if initRes.ProtocolVersion != ProtocolVersion {
		t.Fatalf("protocolVersion = %q", initRes.ProtocolVersion)
	}

	// A browser Origin from a hostile site is refused.
	req, _ := http.NewRequest(http.MethodPost, h.EndpointURL(), strings.NewReader(initBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "https://evil.example")
	resp, err = client.Do(req)
	if err != nil {
		t.Fatalf("evil-origin request: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("evil origin status = %d, want 403", resp.StatusCode)
	}

	// A loopback Origin (a local web UI) is accepted.
	req, _ = http.NewRequest(http.MethodPost, h.EndpointURL(), strings.NewReader(initBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Origin", "http://localhost:3000")
	resp, err = client.Do(req)
	if err != nil {
		t.Fatalf("loopback-origin request: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("loopback origin status = %d, want 200", resp.StatusCode)
	}

	// GET /mcp has no SSE stream: 405.
	resp, err = client.Get(h.EndpointURL())
	if err != nil {
		t.Fatalf("GET /mcp: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("GET /mcp status = %d, want 405", resp.StatusCode)
	}

	// Notifications are accepted with 202 and no body.
	notifyBody := `{"jsonrpc":"2.0","method":"notifications/initialized"}`
	resp, err = client.Post(h.EndpointURL(), "application/json", strings.NewReader(notifyBody))
	if err != nil {
		t.Fatalf("POST notification: %v", err)
	}
	notifyRaw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusAccepted {
		t.Fatalf("notification status = %d, want 202", resp.StatusCode)
	}
	if len(notifyRaw) != 0 {
		t.Fatalf("notification response body = %q, want empty", notifyRaw)
	}

	// Unknown paths 404.
	resp, err = client.Get("http://" + h.Addr() + "/nope")
	if err != nil {
		t.Fatalf("GET /nope: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("GET /nope status = %d, want 404", resp.StatusCode)
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := h.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}
	if err := h.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("second Shutdown: %v", err)
	}
	if _, err := client.Get("http://" + h.Addr() + HealthPath); err == nil {
		t.Fatal("the endpoint still answers after Shutdown")
	}
	if err := h.ServeError(); err != nil {
		t.Fatalf("ServeError = %v", err)
	}
	// Every accepted connection must be gone, so nothing can leak.
	waitFor(t, 5*time.Second, func() bool { return h.conns.len() == 0 })
}

func TestHTTPTokenAuth(t *testing.T) {
	srv := NewServer(Config{Exporter: newMockExporter()})
	token := GenerateToken()
	h, err := NewHTTPServer(srv, "127.0.0.1:0", token)
	if err != nil {
		t.Fatalf("NewHTTPServer: %v", err)
	}
	if err := h.Start(context.Background()); err != nil {
		t.Fatalf("Start: %v", err)
	}
	defer func() {
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = h.Shutdown(shutdownCtx)
	}()

	client := &http.Client{Timeout: 10 * time.Second}
	endpoint := h.EndpointURL()
	initBody := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}`

	// /health still answers and advertises the token requirement.
	resp, err := client.Get("http://" + h.Addr() + HealthPath)
	if err != nil {
		t.Fatalf("GET /health: %v", err)
	}
	var health map[string]any
	_ = json.NewDecoder(resp.Body).Decode(&health)
	resp.Body.Close()
	if health["auth_required"] != true {
		t.Fatalf("health.auth_required = %v, want true", health["auth_required"])
	}

	post := func(authorization, body string) *http.Response {
		t.Helper()
		req, reqErr := http.NewRequest(http.MethodPost, endpoint, strings.NewReader(body))
		if reqErr != nil {
			t.Fatalf("new request: %v", reqErr)
		}
		req.Header.Set("Content-Type", "application/json")
		if authorization != "" {
			req.Header.Set("Authorization", authorization)
		}
		resp, doErr := client.Do(req)
		if doErr != nil {
			t.Fatalf("POST: %v", doErr)
		}
		resp.Body.Close()
		return resp
	}

	if got := post("", initBody).StatusCode; got != http.StatusUnauthorized {
		t.Fatalf("no token status = %d, want 401", got)
	}
	if got := post("Bearer wrong-token", initBody).StatusCode; got != http.StatusUnauthorized {
		t.Fatalf("wrong token status = %d, want 401", got)
	}
	if got := post(token, initBody).StatusCode; got != http.StatusUnauthorized {
		t.Fatalf("bare token status = %d, want 401", got)
	}

	resp = post("Bearer "+token, initBody)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("valid token status = %d, want 200", resp.StatusCode)
	}

	// A full tools/call round trip with the token.
	callBody := `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"inkpoint_get_outline","arguments":{"markdown":"# 标题\n\n正文"}}}`
	req, _ := http.NewRequest(http.MethodPost, endpoint, strings.NewReader(callBody))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err = client.Do(req)
	if err != nil {
		t.Fatalf("tools/call: %v", err)
	}
	raw, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("tools/call status = %d (%s)", resp.StatusCode, raw)
	}
	var env rpcEnvelope
	if err := json.Unmarshal(raw, &env); err != nil {
		t.Fatalf("tools/call response is not JSON: %v", err)
	}
	res := decodeResult[callToolResult](t, env)
	var out outlineResult
	if err := json.Unmarshal([]byte(firstContent(t, res)), &out); err != nil {
		t.Fatalf("outline payload: %v", err)
	}
	if len(out.Headings) != 1 || out.Headings[0].Anchor != "标题" {
		t.Fatalf("outline = %+v", out)
	}
}

// zeroReader yields zero bytes forever; wrap it in io.LimitReader for big bodies.
type zeroReader struct{}

func (zeroReader) Read(p []byte) (int, error) {
	for i := range p {
		p[i] = 0
	}
	return len(p), nil
}

func TestHTTPBodyLimit(t *testing.T) {
	srv := NewServer(Config{})
	token := "body-limit-token"
	h, err := NewHTTPServer(srv, "127.0.0.1:0", token)
	if err != nil {
		t.Fatalf("NewHTTPServer: %v", err)
	}

	body := io.LimitReader(zeroReader{}, int64(MaxHTTPRequestBodyBytes)+1)
	req := httptest.NewRequest(http.MethodPost, HTTPPath, body)
	req.Header.Set("Authorization", "Bearer "+token)
	rec := httptest.NewRecorder()
	h.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusRequestEntityTooLarge {
		t.Fatalf("oversized body status = %d, want 413", rec.Code)
	}
}

func TestHTTPOriginGuardTable(t *testing.T) {
	srv := NewServer(Config{})
	h, err := NewHTTPServer(srv, "127.0.0.1:0", "")
	if err != nil {
		t.Fatalf("NewHTTPServer: %v", err)
	}

	cases := []struct {
		origin string
		want   int
	}{
		{"", http.StatusOK},
		{"http://localhost", http.StatusOK},
		{"http://localhost:5173", http.StatusOK},
		{"http://127.0.0.1:3000", http.StatusOK},
		{"http://[::1]:3000", http.StatusOK},
		{"https://localhost", http.StatusOK},
		{"https://evil.example", http.StatusForbidden},
		{"http://evil.example", http.StatusForbidden},
		{"http://127.0.0.1.evil.example", http.StatusForbidden},
		{"null", http.StatusForbidden},
		{"file://", http.StatusForbidden},
	}
	for _, tc := range cases {
		req := httptest.NewRequest(http.MethodPost, HTTPPath, strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"ping"}`))
		if tc.origin != "" {
			req.Header.Set("Origin", tc.origin)
		}
		rec := httptest.NewRecorder()
		h.Handler().ServeHTTP(rec, req)
		if rec.Code != tc.want {
			t.Errorf("Origin %q status = %d, want %d", tc.origin, rec.Code, tc.want)
		}
	}
}

func TestHTTPPreflightFromLoopbackOrigin(t *testing.T) {
	srv := NewServer(Config{})
	h, err := NewHTTPServer(srv, "127.0.0.1:0", "secret-token")
	if err != nil {
		t.Fatalf("NewHTTPServer: %v", err)
	}

	// An allowed loopback page gets a CORS preflight answer without a token.
	req := httptest.NewRequest(http.MethodOptions, HTTPPath, nil)
	req.Header.Set("Origin", "http://localhost:3000")
	req.Header.Set("Access-Control-Request-Method", "POST")
	req.Header.Set("Access-Control-Request-Headers", "authorization, content-type")
	rec := httptest.NewRecorder()
	h.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("preflight status = %d, want 204", rec.Code)
	}
	if got := rec.Header().Get("Access-Control-Allow-Origin"); got != "http://localhost:3000" {
		t.Errorf("Access-Control-Allow-Origin = %q", got)
	}
	if got := rec.Header().Get("Access-Control-Allow-Headers"); !strings.Contains(got, "Authorization") {
		t.Errorf("Access-Control-Allow-Headers = %q", got)
	}

	// A hostile page never gets past the origin guard.
	req = httptest.NewRequest(http.MethodOptions, HTTPPath, nil)
	req.Header.Set("Origin", "https://evil.example")
	rec = httptest.NewRecorder()
	h.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("evil preflight status = %d, want 403", rec.Code)
	}

	// A non-browser OPTIONS request is a plain 405.
	req = httptest.NewRequest(http.MethodOptions, HTTPPath, nil)
	rec = httptest.NewRecorder()
	h.Handler().ServeHTTP(rec, req)
	if rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("OPTIONS without Origin status = %d, want 405", rec.Code)
	}
}

func TestHTTPConcurrentClientsAndShutdown(t *testing.T) {
	exp := newMockExporter()
	srv := NewServer(Config{Exporter: exp, Docs: &mockDocs{}})
	token := GenerateToken()
	h, err := NewHTTPServer(srv, "127.0.0.1:0", token)
	if err != nil {
		t.Fatalf("NewHTTPServer: %v", err)
	}
	if err := h.Start(context.Background()); err != nil {
		t.Fatalf("Start: %v", err)
	}

	endpoint := h.EndpointURL()
	client := &http.Client{Timeout: 30 * time.Second}
	const clients = 16
	const callsPerClient = 8

	body := `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"inkpoint_get_outline","arguments":{"markdown":"# 并发\n\n## 并发\n\n正文"}}}`

	var wg sync.WaitGroup
	errs := make(chan error, clients*callsPerClient)
	for i := 0; i < clients; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < callsPerClient; j++ {
				req, reqErr := http.NewRequest(http.MethodPost, endpoint, strings.NewReader(body))
				if reqErr != nil {
					errs <- reqErr
					return
				}
				req.Header.Set("Content-Type", "application/json")
				req.Header.Set("Authorization", "Bearer "+token)
				resp, doErr := client.Do(req)
				if doErr != nil {
					errs <- doErr
					return
				}
				raw, _ := io.ReadAll(resp.Body)
				resp.Body.Close()
				if resp.StatusCode != http.StatusOK {
					errs <- fmt.Errorf("status %d: %s", resp.StatusCode, raw)
					return
				}
				var env rpcEnvelope
				if jsonErr := json.Unmarshal(raw, &env); jsonErr != nil {
					errs <- fmt.Errorf("bad JSON: %w", jsonErr)
					return
				}
				if env.Error != nil {
					errs <- fmt.Errorf("rpc error %d: %s", env.Error.Code, env.Error.Message)
					return
				}
				var res callToolResult
				if jsonErr := json.Unmarshal(env.Result, &res); jsonErr != nil {
					errs <- fmt.Errorf("bad result: %w", jsonErr)
					return
				}
				if res.IsError || len(res.Content) == 0 {
					errs <- fmt.Errorf("tool failed: %s", strings.Join(textContents(res), " | "))
					return
				}
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("concurrent client: %v", err)
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := h.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("Shutdown: %v", err)
	}
	if err := h.ServeError(); err != nil {
		t.Fatalf("ServeError = %v", err)
	}
	// Every accepted connection must be gone, so nothing can leak.
	waitFor(t, 5*time.Second, func() bool { return h.conns.len() == 0 })
}

func TestHTTPStartContextCancel(t *testing.T) {
	srv := NewServer(Config{})
	h, err := NewHTTPServer(srv, "127.0.0.1:0", "")
	if err != nil {
		t.Fatalf("NewHTTPServer: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	if err := h.Start(ctx); err != nil {
		t.Fatalf("Start: %v", err)
	}
	addr := h.Addr()
	cancel()

	deadline := time.Now().Add(5 * time.Second)
	client := &http.Client{Timeout: 500 * time.Millisecond}
	for time.Now().Before(deadline) {
		if _, err := client.Get("http://" + addr + HealthPath); err != nil {
			return // the listener is closed
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("the server kept listening after its context was cancelled")
}

// ---------------------------------------------------------------------------
// Token and client config helpers
// ---------------------------------------------------------------------------

func TestGenerateToken(t *testing.T) {
	seen := make(map[string]bool, 64)
	for i := 0; i < 64; i++ {
		token := GenerateToken()
		if len(token) != 32 {
			t.Fatalf("token %q has length %d, want 32 hex characters", token, len(token))
		}
		for _, r := range token {
			if !strings.ContainsRune("0123456789abcdef", r) {
				t.Fatalf("token %q is not lowercase hex", token)
			}
		}
		if seen[token] {
			t.Fatalf("GenerateToken repeated %q", token)
		}
		seen[token] = true
	}
}

func TestClientConfigJSON(t *testing.T) {
	endpoint := "http://127.0.0.1:54321/mcp"
	token := "abc123"

	raw := ClientConfigJSON(endpoint, token, "/Applications/Inkpoint.app/Contents/MacOS/inkpoint")
	var cfg map[string]any
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		t.Fatalf("config is not valid JSON: %v\n%s", err, raw)
	}
	servers, ok := cfg["mcpServers"].(map[string]any)
	if !ok {
		t.Fatalf("mcpServers missing: %s", raw)
	}
	httpEntry, ok := servers["inkpoint"].(map[string]any)
	if !ok {
		t.Fatalf("http entry missing: %s", raw)
	}
	if httpEntry["url"] != endpoint {
		t.Errorf("url = %v, want %s", httpEntry["url"], endpoint)
	}
	headers, ok := httpEntry["headers"].(map[string]any)
	if !ok {
		t.Fatalf("headers missing: %s", raw)
	}
	if headers["Authorization"] != "Bearer "+token {
		t.Errorf("Authorization = %v", headers["Authorization"])
	}
	stdioEntry, ok := servers["inkpoint-stdio"].(map[string]any)
	if !ok {
		t.Fatalf("stdio entry missing: %s", raw)
	}
	if stdioEntry["command"] != "/Applications/Inkpoint.app/Contents/MacOS/inkpoint" {
		t.Errorf("stdio command = %v", stdioEntry["command"])
	}
	args, _ := stdioEntry["args"].([]any)
	if len(args) != 1 || args[0] != "--mcp-stdio" {
		t.Errorf("stdio args = %v, want --mcp-stdio", stdioEntry["args"])
	}

	// Without a token the headers member is omitted and the command falls back.
	raw = ClientConfigJSON(endpoint, "", "")
	if err := json.Unmarshal([]byte(raw), &cfg); err != nil {
		t.Fatalf("config is not valid JSON: %v", err)
	}
	servers = cfg["mcpServers"].(map[string]any)
	httpEntry = servers["inkpoint"].(map[string]any)
	if _, exists := httpEntry["headers"]; exists {
		t.Errorf("headers must be omitted without a token: %s", raw)
	}
	stdioEntry = servers["inkpoint-stdio"].(map[string]any)
	if stdioEntry["command"] != "inkpoint" {
		t.Errorf("stdio command = %v, want inkpoint", stdioEntry["command"])
	}
}
