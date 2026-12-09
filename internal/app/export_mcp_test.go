package app

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/egoist/mygo"
	"github.com/egoist/mygo/ui"

	"github.com/wmasfoe/md-editor/internal/settings"
	"github.com/wmasfoe/md-editor/internal/workspace"
)

// exportDocMarkdown is the end-to-end fixture: CJK + Latin text, a GFM table, a
// display formula, a Mermaid diagram and a code fence, so one export exercises
// every renderer branch the menus can reach.
var exportDocMarkdown = strings.Join([]string{
	"# Inkpoint 导出测试 Export Test",
	"",
	"第一段中文与 English mixed text，包含 **加粗** 与 *斜体*，以及行内 `code`。",
	"",
	"## 表格",
	"",
	"| 名称 Name | 数量 Count |",
	"| --- | --- |",
	"| 苹果 Apple | 3 |",
	"| 香蕉 Banana | 5 |",
	"",
	"## 公式",
	"",
	"$$",
	"E = mc^2 + \\int_0^1 x^2 \\, dx",
	"$$",
	"",
	"## 图表",
	"",
	"```mermaid",
	"flowchart LR",
	"  A[开始] --> B[结束]",
	"```",
	"",
	"## 代码",
	"",
	"```go",
	`func main() { println("hi") }`,
	"```",
	"",
}, "\n")

// openExportFixture opens exportDocMarkdown as a real file in dir and returns
// its path.
func openExportFixture(t *testing.T, a *App, dir string) string {
	t.Helper()
	path := filepath.Join(dir, "导出测试.md")
	if err := os.WriteFile(path, []byte(exportDocMarkdown), 0o644); err != nil {
		t.Fatalf("write fixture: %v", err)
	}
	if _, err := a.OpenFile(path); err != nil {
		t.Fatalf("OpenFile(%s): %v", path, err)
	}
	return path
}

// assertNoTempResidue fails when an atomic write left a ".tmp" fragment behind.
func assertNoTempResidue(t *testing.T, dir string) {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read dir %s: %v", dir, err)
	}
	for _, e := range entries {
		if strings.HasSuffix(e.Name(), ".tmp") {
			t.Errorf("leftover temp file %q in %s", e.Name(), dir)
		}
	}
}

// TestAppExportHTMLAndPDF covers 文件 → 导出为 HTML/PDF...: native save panel,
// atomic write, banner, and the rendered bytes of Inkpoint's own renderers.
func TestAppExportHTMLAndPDF(t *testing.T) {
	a, host, dir := newTestApp(t)
	inputPath := openExportFixture(t, a, dir)

	htmlPath := filepath.Join(dir, "out.html")
	htmlRes, err := a.ExportActiveHTMLTo(htmlPath)
	if err != nil {
		t.Fatalf("ExportActiveHTMLTo: %v", err)
	}
	if htmlRes == nil || len(htmlRes.Bytes) == 0 {
		t.Fatal("ExportActiveHTMLTo returned an empty result")
	}
	if htmlRes.PageCount != 1 {
		t.Errorf("HTML PageCount = %d, want 1", htmlRes.PageCount)
	}
	if htmlRes.Title != "导出测试" {
		t.Errorf("HTML Title = %q, want 导出测试", htmlRes.Title)
	}
	html := string(htmlRes.Bytes)
	if !strings.Contains(html, "<svg") {
		t.Error("exported HTML has no inline <svg> (formula/mermaid renderer did not run)")
	}
	if strings.Contains(html, "<script") {
		t.Error("exported HTML contains <script>, but the export must be zero-script")
	}
	if !strings.Contains(html, "表格") || !strings.Contains(html, "苹果 Apple") {
		t.Error("exported HTML lost the table content")
	}
	onDisk, err := os.ReadFile(htmlPath)
	if err != nil {
		t.Fatalf("read exported HTML: %v", err)
	}
	if !bytes.Equal(onDisk, htmlRes.Bytes) {
		t.Error("on-disk HTML differs from the returned bytes")
	}
	assertNoTempResidue(t, dir)

	pdfPath := filepath.Join(dir, "out.pdf")
	pdfRes, err := a.ExportActivePDFTo(pdfPath)
	if err != nil {
		t.Fatalf("ExportActivePDFTo: %v", err)
	}
	pdfBytes, err := os.ReadFile(pdfPath)
	if err != nil {
		t.Fatalf("read exported PDF: %v", err)
	}
	if !bytes.HasPrefix(pdfBytes, []byte("%PDF-1.4")) {
		t.Errorf("exported PDF header = %q, want %%PDF-1.4", string(pdfBytes[:min(8, len(pdfBytes))]))
	}
	if pdfRes.PageCount < 1 {
		t.Errorf("PDF PageCount = %d, want >= 1", pdfRes.PageCount)
	}
	if pdfRes.Title != "导出测试" {
		t.Errorf("PDF Title = %q, want 导出测试", pdfRes.Title)
	}
	// /ToUnicode only exists when a system TrueType face was embedded; the
	// Type1 fallback (no TTF on this machine) is the documented degradation.
	if strings.Contains(pdfRes.FontUsed, "Helvetica") {
		t.Logf("PDF fell back to Type1 Helvetica, /ToUnicode check skipped (font=%q)", pdfRes.FontUsed)
	} else if !bytes.Contains(pdfBytes, []byte("/ToUnicode")) {
		t.Errorf("exported PDF has no /ToUnicode CMap although font %q was embedded", pdfRes.FontUsed)
	}
	assertNoTempResidue(t, dir)

	// The menu path asks the platform host for a destination and reports the
	// result in the top banner.
	host.mu.Lock()
	host.savePath = filepath.Join(dir, "菜单导出.html")
	host.mu.Unlock()
	if got, err := a.ExportActiveHTML(); err != nil || got != host.savePath {
		t.Fatalf("ExportActiveHTML() = (%q, %v), want %q", got, err, host.savePath)
	}
	if banner := a.bannerSig.Peek(); !banner.Visible || banner.Kind != "info" || !strings.Contains(banner.Text, "已导出 HTML") {
		t.Errorf("expected an info banner about the HTML export, got %+v", banner)
	}

	host.mu.Lock()
	host.savePath = filepath.Join(dir, "菜单导出.pdf")
	host.mu.Unlock()
	if got, err := a.ExportActivePDF(); err != nil || got != host.savePath {
		t.Fatalf("ExportActivePDF() = (%q, %v), want %q", got, err, host.savePath)
	}
	banner := a.bannerSig.Peek()
	if !banner.Visible || banner.Kind != "info" || !strings.Contains(banner.Text, "已导出 PDF") || !strings.Contains(banner.Text, "页") {
		t.Errorf("expected an info banner about the PDF export, got %+v", banner)
	}

	// Cancelling the native panel returns ("", nil) and writes nothing.
	host.mu.Lock()
	host.savePath = ""
	host.mu.Unlock()
	before, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := a.ExportActiveHTML(); got != "" || err != nil {
		t.Errorf("cancelled HTML export = (%q, %v), want (\"\", nil)", got, err)
	}
	if got, err := a.ExportActivePDF(); got != "" || err != nil {
		t.Errorf("cancelled PDF export = (%q, %v), want (\"\", nil)", got, err)
	}
	after, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(after) != len(before) {
		t.Errorf("cancelled export changed the directory: %d entries before, %d after", len(before), len(after))
	}

	// The default name proposed to the save panel mirrors the source file.
	if defPath := a.exportDefaultPath("pdf"); defPath != filepath.Join(dir, "导出测试.pdf") {
		t.Errorf("exportDefaultPath(pdf) = %q", defPath)
	}
	if !strings.HasSuffix(inputPath, "导出测试.md") {
		t.Errorf("fixture path = %q", inputPath)
	}
}

// tableInsertPane records InsertTable calls so 格式 → 插入表格 can be asserted.
type tableInsertPane struct {
	*mockPane
	insertCalls int
	rows        int
	cols        int
}

func (p *tableInsertPane) InsertTable(rows, cols int) bool {
	p.insertCalls++
	p.rows, p.cols = rows, cols
	return true
}

// TestAppInsertTableActive covers 格式 → 插入表格：it reaches the optional
// TableInsertPane extension and is a no-op for panes that do not implement it.
func TestAppInsertTableActive(t *testing.T) {
	var created *tableInsertPane
	a, _, _ := newTestApp(t, func(cfg *Config) {
		cfg.NewEditor = func(id workspace.TabID, initial []byte, eo EditorOptions, cb EditorCallbacks) EditorPane {
			created = &tableInsertPane{mockPane: newMockPane(id, initial, eo, cb)}
			return created
		}
	})
	if a.InsertTableActive() {
		t.Error("InsertTableActive must report false when no tab is open")
	}
	a.NewTab()
	if !a.InsertTableActive() {
		t.Fatal("InsertTableActive reported no insert for a TableInsertPane")
	}
	if created.insertCalls != 1 || created.rows != 3 || created.cols != 3 {
		t.Errorf("InsertTable calls=%d rows=%d cols=%d, want 1/3/3",
			created.insertCalls, created.rows, created.cols)
	}

	// A pane without the extension is a graceful no-op.
	a2, _, _ := newTestApp(t)
	a2.NewTab()
	if a2.InsertTableActive() {
		t.Error("InsertTableActive must report false for a pane without TableInsertPane")
	}
}

// ---------------------------------------------------------------------------
// Local MCP server: lifecycle + real loopback HTTP end-to-end
// ---------------------------------------------------------------------------

// mcpHTTPReply is one HTTP answer from the loopback endpoint.
type mcpHTTPReply struct {
	Status int
	Body   []byte
}

// rpcEnvelope mirrors one JSON-RPC response.
type rpcEnvelope struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  json.RawMessage `json:"result"`
	Error   *rpcFailure     `json:"error"`
}

// rpcFailure is the JSON-RPC error object.
type rpcFailure struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// toolCallResult is a decoded tools/call result.
type toolCallResult struct {
	Content []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"content"`
	IsError bool `json:"isError"`
}

// text joins every content item of a tool result.
func (r toolCallResult) text() string {
	parts := make([]string, 0, len(r.Content))
	for _, item := range r.Content {
		parts = append(parts, item.Text)
	}
	return strings.Join(parts, "\n")
}

// postMCP POSTs one JSON-RPC payload to endpoint with the given bearer token.
func postMCP(t *testing.T, endpoint, token string, payload any) mcpHTTPReply {
	t.Helper()
	body, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal request: %v", err)
	}
	req, err := http.NewRequest(http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		t.Fatalf("new request: %v", err)
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatalf("POST %s: %v", endpoint, err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("read response: %v", err)
	}
	return mcpHTTPReply{Status: resp.StatusCode, Body: raw}
}

// callMCP performs one authenticated JSON-RPC request and returns the envelope.
func callMCP(t *testing.T, endpoint, token string, id int, method string, params any) rpcEnvelope {
	t.Helper()
	payload := map[string]any{"jsonrpc": "2.0", "id": id, "method": method}
	if params != nil {
		payload["params"] = params
	}
	reply := postMCP(t, endpoint, token, payload)
	if reply.Status != http.StatusOK {
		t.Fatalf("%s: HTTP %d: %s", method, reply.Status, string(reply.Body))
	}
	var env rpcEnvelope
	if err := json.Unmarshal(reply.Body, &env); err != nil {
		t.Fatalf("%s: decode %q: %v", method, reply.Body, err)
	}
	if env.JSONRPC != "2.0" {
		t.Fatalf("%s: jsonrpc = %q, want 2.0", method, env.JSONRPC)
	}
	return env
}

// callMCPTool runs one tool through the live HTTP endpoint.
func callMCPTool(t *testing.T, endpoint, token string, id int, name string, args any) toolCallResult {
	t.Helper()
	env := callMCP(t, endpoint, token, id, "tools/call", map[string]any{"name": name, "arguments": args})
	if env.Error != nil {
		t.Fatalf("%s: JSON-RPC error %d: %s", name, env.Error.Code, env.Error.Message)
	}
	var res toolCallResult
	if err := json.Unmarshal(env.Result, &res); err != nil {
		t.Fatalf("%s: decode result %q: %v", name, env.Result, err)
	}
	return res
}

// TestAppMCPLifecycleAndEndToEndExport drives the whole Wave 2a MCP path for
// real: settings → generated token → loopback HTTP server → 401/200 auth →
// initialize → tools/list → live document tools → real HTML/PDF files → export
// gate → token reset → clipboard config → graceful shutdown.
func TestAppMCPLifecycleAndEndToEndExport(t *testing.T) {
	a, host, dir := newTestApp(t)
	openExportFixture(t, a, dir)

	if got := a.MCPStatusText(); got != mcpStatusStopped {
		t.Fatalf("initial MCP status = %q, want %q", got, mcpStatusStopped)
	}

	// Enabling the service generates a 32-hex token and starts the real server.
	a.UpdateSettings(func(st *settings.Settings) {
		st.AI.MCP.Enabled = true
		st.AI.MCP.BindAddr = "127.0.0.1:0"
		st.AI.MCP.AllowExport = true
		st.AI.MCP.Token = ""
	})
	token := a.MCPToken()
	if len(token) != 32 {
		t.Fatalf("generated token = %q (len %d), want 32 hex characters", token, len(token))
	}
	if _, err := hex.DecodeString(token); err != nil {
		t.Fatalf("generated token %q is not hex: %v", token, err)
	}
	if persisted := a.Settings().AI.MCP.Token; persisted != token {
		t.Errorf("settings token = %q, want the generated %q", persisted, token)
	}
	endpoint := a.MCPEndpointURL()
	if !strings.HasPrefix(endpoint, "http://127.0.0.1:") || !strings.HasSuffix(endpoint, "/mcp") {
		t.Fatalf("endpoint = %q, want a loopback /mcp URL", endpoint)
	}
	if got := a.MCPStatusText(); got != mcpStatusRunning {
		t.Fatalf("MCP status = %q, want %q", got, mcpStatusRunning)
	}

	// Auth: no token is 401, the real token is 200.
	if reply := postMCP(t, endpoint, "", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "initialize"}); reply.Status != http.StatusUnauthorized {
		t.Fatalf("unauthenticated POST returned %d, want 401", reply.Status)
	}
	if reply := postMCP(t, endpoint, "deadbeef", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "initialize"}); reply.Status != http.StatusUnauthorized {
		t.Fatalf("wrong-token POST returned %d, want 401", reply.Status)
	}

	// initialize / tools/list.
	initEnv := callMCP(t, endpoint, token, 1, "initialize", map[string]any{
		"protocolVersion": "2025-03-26",
		"clientInfo":      map[string]any{"name": "inkpoint-test"},
	})
	var initRes struct {
		ProtocolVersion string `json:"protocolVersion"`
		ServerInfo      struct {
			Name    string `json:"name"`
			Version string `json:"version"`
		} `json:"serverInfo"`
	}
	if err := json.Unmarshal(initEnv.Result, &initRes); err != nil {
		t.Fatalf("decode initialize: %v", err)
	}
	if initRes.ServerInfo.Name != "inkpoint" {
		t.Errorf("serverInfo.name = %q, want inkpoint", initRes.ServerInfo.Name)
	}

	listEnv := callMCP(t, endpoint, token, 2, "tools/list", nil)
	var listRes struct {
		Tools []struct {
			Name string `json:"name"`
		} `json:"tools"`
	}
	if err := json.Unmarshal(listEnv.Result, &listRes); err != nil {
		t.Fatalf("decode tools/list: %v", err)
	}
	names := make([]string, 0, len(listRes.Tools))
	for _, tool := range listRes.Tools {
		names = append(names, tool.Name)
	}
	for _, want := range []string{
		"inkpoint_list_open_tabs",
		"inkpoint_get_active_document",
		"inkpoint_export_html",
		"inkpoint_export_pdf",
		"inkpoint_render_diagram",
	} {
		if !containsString(names, want) {
			t.Errorf("tools/list missing %q (got %v)", want, names)
		}
	}

	// Live tabs come from the real App tab manager.
	tabs := callMCPTool(t, endpoint, token, 3, "inkpoint_list_open_tabs", map[string]any{})
	if tabs.IsError {
		t.Fatalf("inkpoint_list_open_tabs failed: %s", tabs.text())
	}
	var tabInfos []struct {
		ID     string `json:"id"`
		Title  string `json:"title"`
		Active bool   `json:"active"`
	}
	if err := json.Unmarshal([]byte(tabs.text()), &tabInfos); err != nil {
		t.Fatalf("decode tabs %q: %v", tabs.text(), err)
	}
	if len(tabInfos) != 1 || !tabInfos[0].Active {
		t.Fatalf("tabs = %+v, want exactly one active tab", tabInfos)
	}

	active := callMCPTool(t, endpoint, token, 4, "inkpoint_get_active_document", map[string]any{})
	if active.IsError {
		t.Fatalf("inkpoint_get_active_document failed: %s", active.text())
	}
	var activeDoc struct {
		Title    string `json:"title"`
		Path     string `json:"path"`
		Markdown string `json:"markdown"`
	}
	if err := json.Unmarshal([]byte(active.text()), &activeDoc); err != nil {
		t.Fatalf("decode active document %q: %v", active.text(), err)
	}
	if !strings.Contains(activeDoc.Markdown, "Inkpoint 导出测试") {
		t.Errorf("active document markdown = %q", activeDoc.Markdown)
	}

	// Real exports of the live document, addressed with use_active_document.
	htmlOut := filepath.Join(dir, "mcp-out.html")
	htmlRes := callMCPTool(t, endpoint, token, 5, "inkpoint_export_html", map[string]any{
		"use_active_document": true,
		"output_path":         htmlOut,
	})
	if htmlRes.IsError {
		t.Fatalf("inkpoint_export_html failed: %s", htmlRes.text())
	}
	htmlBytes, err := os.ReadFile(htmlOut)
	if err != nil {
		t.Fatalf("MCP HTML export wrote nothing: %v", err)
	}
	if !bytes.Contains(htmlBytes, []byte("<svg")) || bytes.Contains(htmlBytes, []byte("<script")) {
		t.Errorf("MCP HTML export invalid: svg=%v script=%v",
			bytes.Contains(htmlBytes, []byte("<svg")), bytes.Contains(htmlBytes, []byte("<script")))
	}

	pdfOut := filepath.Join(dir, "mcp-out.pdf")
	pdfRes := callMCPTool(t, endpoint, token, 6, "inkpoint_export_pdf", map[string]any{
		"use_active_document": true,
		"output_path":         pdfOut,
	})
	if pdfRes.IsError {
		t.Fatalf("inkpoint_export_pdf failed: %s", pdfRes.text())
	}
	pdfBytes, err := os.ReadFile(pdfOut)
	if err != nil {
		t.Fatalf("MCP PDF export wrote nothing: %v", err)
	}
	if !bytes.HasPrefix(pdfBytes, []byte("%PDF-1.4")) {
		t.Errorf("MCP PDF export is not a PDF 1.4 document: %q", string(pdfBytes[:min(8, len(pdfBytes))]))
	}

	// The export gate is read live: disabling it rejects the call and writes
	// nothing.
	blockedOut := filepath.Join(dir, "blocked.pdf")
	a.UpdateSettings(func(st *settings.Settings) { st.AI.MCP.AllowExport = false })
	blocked := callMCPTool(t, endpoint, token, 7, "inkpoint_export_pdf", map[string]any{
		"use_active_document": true,
		"output_path":         blockedOut,
	})
	if !blocked.IsError {
		t.Fatal("inkpoint_export_pdf succeeded while AllowExport=false")
	}
	if _, statErr := os.Stat(blockedOut); !os.IsNotExist(statErr) {
		t.Errorf("blocked export still wrote %s (err=%v)", blockedOut, statErr)
	}
	a.UpdateSettings(func(st *settings.Settings) { st.AI.MCP.AllowExport = true })

	// ResetMCPToken rotates the bearer token and restarts the server: the old
	// token must be rejected, the new one accepted.
	newToken := a.ResetMCPToken()
	if len(newToken) != 32 || newToken == token {
		t.Fatalf("ResetMCPToken returned %q, want a different 32-hex token", newToken)
	}
	newEndpoint := a.MCPEndpointURL()
	if newEndpoint == "" {
		t.Fatal("ResetMCPToken left the endpoint empty")
	}
	if reply := postMCP(t, newEndpoint, token, map[string]any{"jsonrpc": "2.0", "id": 8, "method": "ping"}); reply.Status != http.StatusUnauthorized {
		t.Errorf("old token after reset returned %d, want 401", reply.Status)
	}
	if env := callMCP(t, newEndpoint, newToken, 9, "ping", nil); env.Error != nil {
		t.Errorf("new token rejected after reset: %v", env.Error)
	}

	// 复制配置 JSON reaches the clipboard as valid JSON with the live endpoint.
	if _, err := a.CopyMCPClientConfig(); err != nil {
		t.Fatalf("CopyMCPClientConfig: %v", err)
	}
	host.mu.Lock()
	clip := host.clipboard
	host.mu.Unlock()
	var clientConf struct {
		MCPServers map[string]struct {
			Type    string            `json:"type"`
			URL     string            `json:"url"`
			Headers map[string]string `json:"headers"`
			Command string            `json:"command"`
			Args    []string          `json:"args"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal([]byte(clip), &clientConf); err != nil {
		t.Fatalf("copied MCP config is not valid JSON: %v (%q)", err, clip)
	}
	httpEntry, ok := clientConf.MCPServers["inkpoint"]
	if !ok {
		t.Fatalf("copied MCP config has no inkpoint server: %q", clip)
	}
	if httpEntry.URL != newEndpoint {
		t.Errorf("config url = %q, want %q", httpEntry.URL, newEndpoint)
	}
	if httpEntry.Headers["Authorization"] != "Bearer "+newToken {
		t.Errorf("config authorization header = %q", httpEntry.Headers["Authorization"])
	}
	stdioEntry, ok := clientConf.MCPServers["inkpoint-stdio"]
	if !ok || !containsString(stdioEntry.Args, "--mcp-stdio") {
		t.Errorf("copied MCP config has no --mcp-stdio entry: %q", clip)
	}
	if banner := a.bannerSig.Peek(); !banner.Visible || !strings.Contains(banner.Text, "MCP") {
		t.Errorf("expected an info banner after copying the MCP config, got %+v", banner)
	}

	// Disabling the service stops it and clears the endpoint.
	a.UpdateSettings(func(st *settings.Settings) { st.AI.MCP.Enabled = false })
	if got := a.MCPStatusText(); got != mcpStatusStopped {
		t.Errorf("status after disabling = %q, want %q", got, mcpStatusStopped)
	}
	if got := a.MCPEndpointURL(); got != "" {
		t.Errorf("endpoint after disabling = %q, want empty", got)
	}
	// The stopped listener must refuse connections instead of serving a stale
	// token on the old port.
	if reply, err := tryPostMCP(newEndpoint, newToken); err == nil && reply.Status == http.StatusOK {
		t.Error("disabled MCP server still answers 200 on its old endpoint")
	}

	// StopBackground must be idempotent and leave nothing running.
	a.StopBackground()
	a.StopBackground()
	if got := a.MCPStatusText(); got != mcpStatusStopped {
		t.Errorf("status after StopBackground = %q", got)
	}
	if got := a.MCPEndpointURL(); got != "" {
		t.Errorf("endpoint after StopBackground = %q, want empty", got)
	}

	// A late settings change must not resurrect the server of a closing window.
	a.UpdateSettings(func(st *settings.Settings) { st.AI.MCP.Enabled = true })
	if got := a.MCPStatusText(); got != mcpStatusStopped {
		t.Errorf("status after a post-shutdown enable = %q, want %q", got, mcpStatusStopped)
	}
	if got := a.MCPEndpointURL(); got != "" {
		t.Errorf("post-shutdown enable produced endpoint %q", got)
	}
}

// containsString reports whether list contains want.
func containsString(list []string, want string) bool {
	for _, v := range list {
		if v == want {
			return true
		}
	}
	return false
}

// tryPostMCP POSTs one ping to endpoint without failing the test on a transport
// error, so a stopped server can be asserted to be unreachable.
func tryPostMCP(endpoint, token string) (mcpHTTPReply, error) {
	body, err := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "ping"})
	if err != nil {
		return mcpHTTPReply{}, err
	}
	req, err := http.NewRequest(http.MethodPost, endpoint, bytes.NewReader(body))
	if err != nil {
		return mcpHTTPReply{}, err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	client := &http.Client{Timeout: 5 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return mcpHTTPReply{}, err
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(resp.Body)
	if readErr != nil {
		return mcpHTTPReply{}, readErr
	}
	return mcpHTTPReply{Status: resp.StatusCode, Body: raw}, nil
}

// TestAppExportMenuWiring covers the native menu entries added in Wave 2a:
// 文件 → 导出为 HTML/PDF... and 格式 → 插入表格，including their enable state.
func TestAppExportMenuWiring(t *testing.T) {
	var created *tableInsertPane
	a, _, _ := newTestApp(t, func(cfg *Config) {
		cfg.NewEditor = func(id workspace.TabID, initial []byte, eo EditorOptions, cb EditorCallbacks) EditorPane {
			created = &tableInsertPane{mockPane: newMockPane(id, initial, eo, cb)}
			return created
		}
	})

	template, handles := a.BuildMenuTemplate()
	if handles.ExportHTMLItem == nil || handles.ExportPDFItem == nil {
		t.Fatal("MenuHandles must expose ExportHTMLItem and ExportPDFItem")
	}

	var findItem func(items []*mygo.MenuItem, id string) *mygo.MenuItem
	findItem = func(items []*mygo.MenuItem, id string) *mygo.MenuItem {
		for _, item := range items {
			if item.ID == id {
				return item
			}
			if found := findItem(item.Submenu, id); found != nil {
				return found
			}
		}
		return nil
	}

	wantItems := []struct {
		id    string
		label string
		accel string
	}{
		{"file.export-html", "导出为 HTML...", "Shift+CmdOrCtrl+E"},
		{"file.export-pdf", "导出为 PDF...", "Alt+CmdOrCtrl+E"},
		{"format.insert-table", "插入表格", "Alt+CmdOrCtrl+T"},
	}
	for _, want := range wantItems {
		item := findItem(template, want.id)
		if item == nil {
			t.Fatalf("menu item %q is missing from the template", want.id)
		}
		if item.Label != want.label || item.Accelerator != want.accel {
			t.Errorf("%s = (%q, %q), want (%q, %q)", want.id, item.Label, item.Accelerator, want.label, want.accel)
		}
	}

	// No tab: the export entries are disabled, and a click is a graceful no-op.
	if !handles.ExportHTMLItem.Disabled || !handles.ExportPDFItem.Disabled {
		t.Error("export items must be disabled without an open tab")
	}
	a.syncMenuState()
	if !handles.ExportHTMLItem.Disabled {
		t.Error("syncMenuState must keep export items disabled without a tab")
	}

	a.NewTab()
	a.syncMenuState()
	if handles.ExportHTMLItem.Disabled || handles.ExportPDFItem.Disabled {
		t.Error("export items must be enabled once a tab is open")
	}

	// 插入表格 reaches the TableInsertPane extension through the menu item.
	tableItem := findItem(template, "format.insert-table")
	tableItem.Click(tableItem, nil)
	if created.insertCalls != 1 || created.rows != 3 || created.cols != 3 {
		t.Errorf("menu 插入表格 -> calls=%d rows=%d cols=%d, want 1/3/3",
			created.insertCalls, created.rows, created.cols)
	}

	// The main menu bar must never expose an AI/MCP entry.
	var walk func(items []*mygo.MenuItem)
	walk = func(items []*mygo.MenuItem) {
		for _, item := range items {
			upper := strings.ToUpper(item.Label)
			if strings.Contains(upper, "AI") || strings.Contains(upper, "MCP") || strings.Contains(upper, "COPILOT") {
				t.Errorf("main menu must not expose an AI/MCP entry: %q", item.Label)
			}
			walk(item.Submenu)
		}
	}
	walk(template)
}

// TestAppSettingsMCPUI covers 设置 → AI → MCP 本地连接: the live 服务状态 line,
// the two connection buttons, and the single "设置" title invariant.
func TestAppSettingsMCPUI(t *testing.T) {
	a, _, dir := newTestApp(t)
	openExportFixture(t, a, dir)
	a.UpdateSettings(func(st *settings.Settings) {
		st.AI.MCP.Enabled = true
		st.AI.MCP.BindAddr = "127.0.0.1:0"
		st.AI.MCP.AllowExport = true
		st.AI.MCP.Token = ""
	})
	endpoint := a.MCPEndpointURL()
	if endpoint == "" {
		t.Fatal("enabling MCP did not start the server")
	}

	a.OpenSettings()
	tt := ui.NewTester(a.BuildRootView(), 1000, 720)
	tt.Frame()
	defer tt.Close()

	texts := tt.Texts()
	titleCount := 0
	statusSeen := false
	for _, txt := range texts {
		if strings.Contains(txt, "设置") {
			titleCount++
		}
		if strings.Contains(txt, "运行中") && strings.Contains(txt, endpoint) {
			statusSeen = true
		}
	}
	if titleCount != 1 {
		t.Errorf("settings overlay must show exactly one 设置 title, got %d (texts=%v)", titleCount, texts)
	}
	if !statusSeen {
		t.Errorf("settings 服务状态 line does not show 运行中 · %s (texts=%v)", endpoint, texts)
	}
	for _, want := range []string{"服务状态", "客户端连接", "复制配置 JSON", "重置令牌"} {
		if !tt.HasText(want) {
			t.Errorf("settings panel is missing %q", want)
		}
	}

	// Disabling the switch stops the service and the status text follows.
	a.UpdateSettings(func(st *settings.Settings) { st.AI.MCP.Enabled = false })
	tt.Frame()
	stoppedSeen := false
	for _, txt := range tt.Texts() {
		if strings.Contains(txt, mcpStatusStopped) {
			stoppedSeen = true
		}
	}
	if !stoppedSeen {
		t.Errorf("settings status did not follow the stopped server: %v", tt.Texts())
	}
	if a.MCPEndpointURL() != "" {
		t.Error("disabled MCP server still reports an endpoint")
	}
	a.StopBackground()
}
