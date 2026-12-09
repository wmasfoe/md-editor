package main

import (
	"bytes"
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/markdown/parser"
	mygosyntax "github.com/egoist/mygo/ui/syntax"

	"github.com/wmasfoe/md-editor/internal/app"
	"github.com/wmasfoe/md-editor/internal/doc"
	"github.com/wmasfoe/md-editor/internal/settings"
	"github.com/wmasfoe/md-editor/internal/storage"
	"github.com/wmasfoe/md-editor/internal/workspace"
)

type testHost struct {
	mu           sync.Mutex
	systemDark   bool
	clipText     string
	clipHTML     string
	openedURLs   []string
	confirmReply int
	confirmCalls []app.ConfirmOptions
}

func (h *testHost) OpenFileDialog(app.OpenFileDialogOptions) ([]string, error) { return nil, nil }
func (h *testHost) SaveFileDialog(app.SaveFileDialogOptions) (string, error)   { return "", nil }
func (h *testHost) Confirm(opts app.ConfirmOptions) (int, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.confirmCalls = append(h.confirmCalls, opts)
	return h.confirmReply, nil
}
func (h *testHost) OpenExternalURL(rawURL string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.openedURLs = append(h.openedURLs, rawURL)
	return nil
}
func (h *testHost) ReadClipboardText() (string, error) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.clipText, nil
}
func (h *testHost) WriteClipboardText(text string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.clipText = text
	return nil
}
func (h *testHost) WriteClipboardHTML(plain, htmlStr string) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.clipText = plain
	h.clipHTML = htmlStr
	return nil
}
func (h *testHost) CheckForUpdate(v string) (app.UpdateInfo, error) {
	return app.UpdateInfo{LatestVersion: v, Summary: "up to date"}, nil
}
func (h *testHost) IsSystemDark() bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.systemDark
}

func TestThemeBridgeCompleteness(t *testing.T) {
	for _, dark := range []bool{false, true} {
		ct := chromeThemeForDark(dark)
		if ct.Dark != dark || ct.MacTrafficLightInsetLeft <= 0 || ct.TopBarHeight <= 0 {
			t.Fatalf("chromeThemeForDark(%v) invalid chrome metrics: %+v", dark, ct)
		}
		if !ct.WindowBg.IsSet() || !ct.Text.IsSet() || !ct.Accent.IsSet() || !ct.GuideLine.IsSet() {
			t.Fatalf("chromeThemeForDark(%v) missing core colors", dark)
		}

		ep := editorPaletteForDark(dark)
		if ep.Dark != dark {
			t.Fatalf("editorPaletteForDark(%v).Dark = %v", dark, ep.Dark)
		}
		for kind := parser.AlertNote; kind <= parser.AlertCaution; kind++ {
			ap := ep.Alerts[kind]
			if !ap.Accent.IsSet() || !ap.Background.IsSet() {
				t.Fatalf("editorPaletteForDark(%v) missing alert %d colors", dark, kind)
			}
		}
		for k := mygosyntax.TokenKind(0); int(k) < mygosyntax.TokenKinds; k++ {
			if !ep.SyntaxTokens[k].IsSet() {
				t.Fatalf("editorPaletteForDark(%v) missing SyntaxTokens[%d]", dark, k)
			}
		}
	}
}

func TestBuildAppConfigFlagsAndEnv(t *testing.T) {
	t.Setenv("INKPOINT_CONFIG_DIR", "/tmp/ink-env-cfg")
	cfg, err := buildAppConfig([]string{"-psn_0_12345", "--workspace", "/tmp/ws", "notes.md"}, &testHost{})
	if err != nil {
		t.Fatalf("buildAppConfig: %v", err)
	}
	if cfg.ConfigDir != "/tmp/ink-env-cfg" {
		t.Fatalf("ConfigDir = %q, want /tmp/ink-env-cfg", cfg.ConfigDir)
	}
	if cfg.WorkspaceRoot != "/tmp/ws" {
		t.Fatalf("WorkspaceRoot = %q, want /tmp/ws", cfg.WorkspaceRoot)
	}
	if len(cfg.InitialFiles) != 1 || cfg.InitialFiles[0] != "notes.md" {
		t.Fatalf("InitialFiles = %v, want [notes.md]", cfg.InitialFiles)
	}

	cfg2, err := buildAppConfig([]string{"--config-dir=/tmp/ink-flag-cfg", "a.md"}, &testHost{})
	if err != nil {
		t.Fatalf("buildAppConfig override: %v", err)
	}
	if cfg2.ConfigDir != "/tmp/ink-flag-cfg" {
		t.Fatalf("ConfigDir = %q, want /tmp/ink-flag-cfg", cfg2.ConfigDir)
	}
}

// TestAppendCrashLogWritesStackFile pins the diagnostic added for finder
// launches: an uncaught panic must reach configDir/crash.log with its stack, and
// appending must keep the earlier panic, since the second crash is often the
// one that matters.
func TestAppendCrashLogWritesStackFile(t *testing.T) {
	dir := t.TempDir()
	cfg, err := buildAppConfig([]string{"--config-dir", dir}, &testHost{})
	if err != nil {
		t.Fatalf("buildAppConfig: %v", err)
	}
	if cfg.ConfigDir != dir {
		t.Fatalf("ConfigDir = %q, want %q", cfg.ConfigDir, dir)
	}

	appendCrashLog(cfg.ConfigDir, "first panic: slice bounds out of range", []byte("goroutine 1 [running]:\nmain.main()"))
	appendCrashLog(cfg.ConfigDir, "second panic", []byte("goroutine 7 [running]:\nfoo.bar()"))

	raw, err := os.ReadFile(filepath.Join(dir, crashLogFileName))
	if err != nil {
		t.Fatalf("read crash.log: %v", err)
	}
	log := string(raw)
	for _, want := range []string{
		"panic ====",
		"first panic: slice bounds out of range",
		"main.main()",
		"second panic",
		"foo.bar()",
	} {
		if !strings.Contains(log, want) {
			t.Fatalf("crash.log missing %q:\n%s", want, log)
		}
	}

	// An empty config dir must not make the logger itself panic.
	appendCrashLog("", "no config dir", []byte("stack"))
}

func TestHeadlessAppAndEditorIntegration(t *testing.T) {
	cfgDir := t.TempDir()
	wsDir := t.TempDir()
	outsideDir := t.TempDir()

	// Create a valid PNG inside wsDir and a symlink pointing outside wsDir.
	imgBytes := makeMinimalPNG(t)
	validImgPath := filepath.Join(wsDir, "ok.png")
	if err := os.WriteFile(validImgPath, imgBytes, 0o644); err != nil {
		t.Fatalf("write ok.png: %v", err)
	}
	outsideImg := filepath.Join(outsideDir, "secret.png")
	if err := os.WriteFile(outsideImg, imgBytes, 0o644); err != nil {
		t.Fatalf("write secret.png: %v", err)
	}
	escapeLink := filepath.Join(wsDir, "escape.png")
	if err := os.Symlink(outsideImg, escapeLink); err != nil {
		t.Fatalf("symlink: %v", err)
	}

	docPath := filepath.Join(wsDir, "doc.md")
	initialMD := "# Title One\n\nhello world\n\n## Section Two\n\n![ok](ok.png)\n"
	if err := os.WriteFile(docPath, []byte(initialMD), 0o644); err != nil {
		t.Fatalf("write doc.md: %v", err)
	}

	host := &testHost{confirmReply: 2} // Cancel on dirty close check
	cfg, err := buildAppConfig([]string{"--config-dir", cfgDir, "--workspace", wsDir, docPath}, host)
	if err != nil {
		t.Fatalf("buildAppConfig: %v", err)
	}
	cfg.AutoSaveInterval = 0
	cfg.ExternalPollInterval = 0
	cfg.Host = host
	cfg.NewEditor = newEditorFactory(host, func() string { return wsDir })

	application, err := app.NewApp(cfg)
	if err != nil {
		t.Fatalf("NewApp: %v", err)
	}
	if err := application.Startup(); err != nil {
		t.Fatalf("Startup: %v", err)
	}

	tt := ui.NewTester(application.BuildRootView(), 1180, 760)
	defer tt.Close()
	tt.Frame()

	pane := application.ActivePane().(*editorPaneAdapter)
	ctrl := pane.ctrl

	// 1. Input + formatting + HTML copy via adapter.
	off := strings.Index(ctrl.Text(), "hello")
	pane.JumpToOffset(off)
	ctrl.Session().SetSelection(doc.Selection{Anchor: off, Head: off + len("hello")})
	if !application.ApplyFormatCommand("bold") {
		t.Fatal("ApplyFormatCommand(bold) failed")
	}
	if !strings.Contains(ctrl.Text(), "**hello**") {
		t.Fatalf("expected **hello** in text, got %q", ctrl.Text())
	}
	if !application.CopyActiveAsHTML() {
		t.Fatal("CopyActiveAsHTML failed")
	}
	if !strings.Contains(host.clipHTML, "<strong>hello</strong>") {
		t.Fatalf("clipHTML = %q, want <strong>hello</strong>", host.clipHTML)
	}
	tt.Frame()

	// 2. Dark/Light toggle MUST trigger zero redundant shaping.
	shapesBefore, _, _ := ctrl.LayoutStats()
	application.UpdateSettings(func(st *settings.Settings) { st.Theme = settings.ThemeDark })
	tt.Frame()
	if !ctrl.Palette().Dark {
		t.Fatal("expected dark palette after ThemeDark")
	}
	application.UpdateSettings(func(st *settings.Settings) { st.Theme = settings.ThemeLight })
	tt.Frame()
	shapesAfter, _, _ := ctrl.LayoutStats()
	if shapesAfter != shapesBefore {
		t.Fatalf("dark/light toggle caused redundant shaping: before=%d after=%d", shapesBefore, shapesAfter)
	}

	// 3. Cmd+/ dual-mode switch + shared undo stack.
	gen0 := ctrl.ModeGen()
	application.ToggleSourceMode()
	tt.Frame()
	if !pane.SourceMode() || ctrl.ModeGen() != gen0+1 {
		t.Fatalf("ToggleSourceMode failed: source=%v gen=%d", pane.SourceMode(), ctrl.ModeGen())
	}
	if !application.UndoActive() {
		t.Fatal("UndoActive in source mode failed")
	}
	if strings.Contains(ctrl.Text(), "**hello**") {
		t.Fatalf("expected bold undone across mode switch, got %q", ctrl.Text())
	}
	if !application.RedoActive() {
		t.Fatal("RedoActive in source mode failed")
	}
	application.ToggleSourceMode()
	tt.Frame()

	// 4. Outline jump to Section Two.
	outline := ctrl.Outline()
	if len(outline) < 2 {
		t.Fatalf("expected >= 2 headings in outline, got %+v", outline)
	}
	pane.JumpToOffset(outline[1].SrcStart)
	if ctrl.Session().Selection().Head != outline[1].SrcStart {
		t.Fatalf("caret after outline jump = %d, want %d", ctrl.Session().Selection().Head, outline[1].SrcStart)
	}

	// 5. Find & Replace + Escape stack.
	application.OpenReplace()
	application.SetFindQuery("Section Two")
	application.SetReplaceText("Section Updated")
	if n, err := application.ReplaceAll(); err != nil || n != 1 {
		t.Fatalf("ReplaceAll = (%d, %v), want (1, nil)", n, err)
	}
	if !strings.Contains(ctrl.Text(), "Section Updated") {
		t.Fatalf("expected Section Updated in text, got %q", ctrl.Text())
	}
	if closed, handled := application.HandleEscape(true); handled && closed != "" {
		t.Fatalf("HandleEscape(true) should not close overlay, got %q", closed)
	}
	if closed, _ := application.HandleEscape(false); closed != workspace.OverlayReplace {
		t.Fatalf("1st Escape closed %q, want %q", closed, workspace.OverlayReplace)
	}
	if closed, _ := application.HandleEscape(false); closed != workspace.OverlayFind {
		t.Fatalf("2nd Escape closed %q, want %q", closed, workspace.OverlayFind)
	}

	// 6. Shared 1px font size stepper syncs both WYSIWYG and Source mode.
	beforeFS := application.Settings().FontSize
	afterFS := application.StepFontSize(1)
	if afterFS != beforeFS+1 {
		t.Fatalf("StepFontSize(1) = %d, want %d", afterFS, beforeFS+1)
	}
	if int(ctrl.SourceView().State().Font.Size) != afterFS {
		t.Fatalf("SourceView Font.Size = %v, want %d", ctrl.SourceView().State().Font.Size, afterFS)
	}

	// 7. Close dirty background tab strictly by TabID.
	bgTab := application.ActiveTabID()
	cleanTab := application.NewTab()
	if application.ActiveTabID() != cleanTab.ID {
		t.Fatalf("expected cleanTab active")
	}
	if closed := application.CloseTab(bgTab); closed {
		t.Fatalf("CloseTab(dirty bgTab) should cancel when host replies Cancel")
	}
	if len(host.confirmCalls) != 1 || !strings.Contains(host.confirmCalls[0].Message, "doc.md") {
		t.Fatalf("confirm prompt should reference bgTab doc.md, got %+v", host.confirmCalls)
	}

	// 8. Local image symlink escape is rejected while valid local image decodes.
	if src, err := resolveLocalImage(wsDir, "ok.png"); err != nil || src == nil {
		t.Fatalf("resolveLocalImage(ok.png) failed: src=%v err=%v", src, err)
	}
	if _, err := resolveLocalImage(wsDir, "escape.png"); err == nil {
		t.Fatal("resolveLocalImage(escape.png) unexpectedly succeeded for symlink escape")
	} else if !strings.Contains(err.Error(), storage.ErrSymlinkEscape.Error()) {
		t.Fatalf("resolveLocalImage(escape.png) err = %v, want symlink escape", err)
	}
}

func makeMinimalPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	img.Set(0, 0, color.RGBA{R: 255, A: 255})
	var buf bytes.Buffer
	if err := png.Encode(&buf, img); err != nil {
		t.Fatalf("png.Encode: %v", err)
	}
	return buf.Bytes()
}

// ---------------------------------------------------------------------------
// Headless CLI: --export-html / --export-pdf / --mcp-stdio
// ---------------------------------------------------------------------------

// headlessFixtureMarkdown exercises every renderer the headless exports reach.
var headlessFixtureMarkdown = strings.Join([]string{
	"# 无头导出 Headless Export",
	"",
	"中文与 English，**加粗** 与 `code`。",
	"",
	"| 名称 | 数量 |",
	"| --- | --- |",
	"| 苹果 Apple | 3 |",
	"",
	"$$",
	"E = mc^2",
	"$$",
	"",
	"```mermaid",
	"flowchart LR",
	"  A[开始] --> B[结束]",
	"```",
	"",
}, "\n")

// runHeadlessArgs runs one headless command line and returns its output.
func runHeadlessArgs(t *testing.T, args []string, stdin io.Reader) (stdout, stderr string, code int) {
	t.Helper()
	var outBuf, errBuf bytes.Buffer
	handled, code := runHeadless(args, stdin, &outBuf, &errBuf)
	if !handled {
		t.Fatalf("runHeadless(%v) did not handle the arguments", args)
	}
	return outBuf.String(), errBuf.String(), code
}

// TestParseHeadlessArgs pins the argument grammar and the GUI fallthrough: a
// command line without a headless flag must stay 100% compatible with the GUI
// parser.
func TestParseHeadlessArgs(t *testing.T) {
	// GUI command lines are not intercepted.
	if _, requested, err := parseHeadlessArgs([]string{"--config-dir", "/tmp/cfg", "--workspace", "/tmp/ws", "notes.md"}); requested || err != nil {
		t.Fatalf("GUI args: requested=%v err=%v, want false/nil", requested, err)
	}
	if _, requested, err := parseHeadlessArgs(nil); requested || err != nil {
		t.Fatalf("empty args: requested=%v err=%v, want false/nil", requested, err)
	}

	opts, requested, err := parseHeadlessArgs([]string{
		"--export-pdf", "in.md", "-o", "out.pdf", "--theme=dark", "--title", "标题", "--no-page-numbers",
	})
	if err != nil || !requested {
		t.Fatalf("export-pdf args: requested=%v err=%v", requested, err)
	}
	if opts.mode != headlessModeExportPDF || opts.input != "in.md" || opts.output != "out.pdf" {
		t.Errorf("export-pdf parsed %+v", opts)
	}
	if opts.theme != "dark" || opts.title != "标题" || opts.showPageNumbers {
		t.Errorf("export-pdf flags parsed %+v", opts)
	}

	opts, _, err = parseHeadlessArgs([]string{"--mcp-stdio", "--allow-export=false", "--config-dir=/tmp/cfg"})
	if err != nil {
		t.Fatalf("mcp-stdio args: %v", err)
	}
	if opts.mode != headlessModeMCPStdio || opts.allowExport || !opts.allowExportSet || opts.configDir != "/tmp/cfg" {
		t.Errorf("mcp-stdio parsed %+v", opts)
	}

	if _, _, err := parseHeadlessArgs([]string{"--mcp-stdio", "--export-html", "x.md"}); err == nil {
		t.Error("combining two headless modes must fail")
	}
	if _, _, err := parseHeadlessArgs([]string{"--export-html"}); err == nil {
		t.Error("--export-html without a value must fail")
	}
	if _, _, err := parseHeadlessArgs([]string{"--mcp-stdio", "--allow-export=maybe"}); err == nil {
		t.Error("--allow-export=maybe must fail")
	}
	if _, _, err := parseHeadlessArgs([]string{"--export-html", "a.md", "--bogus"}); err == nil {
		t.Error("unknown flags must fail")
	}
}

// TestHeadlessExportHTMLAndPDF runs both export sub-modes end to end.
func TestHeadlessExportHTMLAndPDF(t *testing.T) {
	dir := t.TempDir()
	input := filepath.Join(dir, "doc.md")
	if err := os.WriteFile(input, []byte(headlessFixtureMarkdown), 0o644); err != nil {
		t.Fatalf("write fixture: %v", err)
	}

	htmlOut := filepath.Join(dir, "doc.html")
	_, stderr, code := runHeadlessArgs(t, []string{"--export-html", input, "-o", htmlOut}, nil)
	if code != 0 {
		t.Fatalf("--export-html exit %d: %s", code, stderr)
	}
	htmlBytes, err := os.ReadFile(htmlOut)
	if err != nil {
		t.Fatalf("read exported HTML: %v", err)
	}
	if !bytes.Contains(htmlBytes, []byte("<svg")) {
		t.Error("headless HTML export has no inline <svg>")
	}
	if bytes.Contains(htmlBytes, []byte("<script")) {
		t.Error("headless HTML export contains <script>")
	}
	if !strings.Contains(stderr, "exported HTML") {
		t.Errorf("stderr summary = %q, want an 'exported HTML' line", stderr)
	}
	for _, leftover := range mustReadDir(t, dir) {
		if strings.HasSuffix(leftover, ".tmp") {
			t.Errorf("leftover temp file %q after HTML export", leftover)
		}
	}

	// Without -o the HTML goes to stdout, and --theme dark reaches the page.
	stdout, stderr, code := runHeadlessArgs(t, []string{"--export-html=" + input, "--theme", "dark", "--toc", "--embed-images"}, nil)
	if code != 0 {
		t.Fatalf("--export-html (stdout) exit %d: %s", code, stderr)
	}
	if !strings.Contains(stdout, `data-theme="dark"`) {
		t.Error("stdout HTML did not honour --theme dark")
	}
	if !strings.Contains(stdout, `class="ink-toc"`) {
		t.Error("stdout HTML did not include the requested table of contents")
	}

	pdfOut := filepath.Join(dir, "doc.pdf")
	_, stderr, code = runHeadlessArgs(t, []string{"--export-pdf", input, "--output", pdfOut, "--title", "无头标题"}, nil)
	if code != 0 {
		t.Fatalf("--export-pdf exit %d: %s", code, stderr)
	}
	pdfBytes, err := os.ReadFile(pdfOut)
	if err != nil {
		t.Fatalf("read exported PDF: %v", err)
	}
	if !bytes.HasPrefix(pdfBytes, []byte("%PDF-1.4")) {
		t.Errorf("headless PDF header = %q", string(pdfBytes[:min(8, len(pdfBytes))]))
	}
	for _, want := range []string{"exported PDF", "pages", "font"} {
		if !strings.Contains(stderr, want) {
			t.Errorf("stderr summary %q missing %q", stderr, want)
		}
	}

	// Errors are reported with a non-zero exit instead of starting a GUI.
	if _, stderr, code := runHeadlessArgs(t, []string{"--export-pdf", input}, nil); code == 0 {
		t.Error("--export-pdf without -o must fail")
	} else if !strings.Contains(stderr, "output") {
		t.Errorf("missing-output error = %q", stderr)
	}
	if _, _, code := runHeadlessArgs(t, []string{"--export-html", filepath.Join(dir, "missing.md"), "-o", filepath.Join(dir, "x.html")}, nil); code == 0 {
		t.Error("--export-html with a missing input must fail")
	}
	if _, stderr, code := runHeadlessArgs(t, []string{"--export-pdf", input, "-o", filepath.Join(dir, "bad.pdf"), "--theme", "auto"}, nil); code == 0 {
		t.Error("--export-pdf --theme auto must be rejected")
	} else if !strings.Contains(stderr, "light or dark") {
		t.Errorf("theme error = %q", stderr)
	}
}

// mustReadDir returns the file names of dir.
func mustReadDir(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("read dir %s: %v", dir, err)
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

// stdioRPCResponse is one decoded stdio JSON-RPC response line.
type stdioRPCResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  json.RawMessage `json:"result"`
	Error   *struct {
		Code    int    `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

// decodeStdioLines splits and decodes newline-delimited JSON-RPC responses.
func decodeStdioLines(t *testing.T, out string) map[string]stdioRPCResponse {
	t.Helper()
	byID := make(map[string]stdioRPCResponse)
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var resp stdioRPCResponse
		if err := json.Unmarshal([]byte(line), &resp); err != nil {
			t.Fatalf("decode stdio line %q: %v", line, err)
		}
		var id string
		if err := json.Unmarshal(resp.ID, &id); err == nil {
			byID[id] = resp
		} else {
			var num json.Number
			if err := json.Unmarshal(resp.ID, &num); err == nil {
				byID[num.String()] = resp
			}
		}
	}
	return byID
}

// toolResultText joins the content items of a tools/call result.
func toolResultText(t *testing.T, raw json.RawMessage) (string, bool) {
	t.Helper()
	var res struct {
		Content []struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
		IsError bool `json:"isError"`
	}
	if err := json.Unmarshal(raw, &res); err != nil {
		t.Fatalf("decode tool result %q: %v", raw, err)
	}
	parts := make([]string, 0, len(res.Content))
	for _, item := range res.Content {
		parts = append(parts, item.Text)
	}
	return strings.Join(parts, "\n"), res.IsError
}

// TestHeadlessMCPStdio drives the real stdio transport through an in-memory
// pipe: initialize, tools/list, a Mermaid diagram render, and a PDF export.
func TestHeadlessMCPStdio(t *testing.T) {
	dir := t.TempDir()
	svgOut := filepath.Join(dir, "diagram.svg")
	pdfOut := filepath.Join(dir, "stdio.pdf")

	requests := []any{
		map[string]any{
			"jsonrpc": "2.0", "id": 1, "method": "initialize",
			"params": map[string]any{"protocolVersion": "2025-03-26", "clientInfo": map[string]any{"name": "cli-test"}},
		},
		map[string]any{"jsonrpc": "2.0", "method": "notifications/initialized"},
		map[string]any{"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
		map[string]any{
			"jsonrpc": "2.0", "id": 3, "method": "tools/call",
			"params": map[string]any{
				"name": "inkpoint_render_diagram",
				"arguments": map[string]any{
					"kind":        "mermaid",
					"source":      "flowchart LR\n  A[开始] --> B[结束]",
					"output_path": svgOut,
				},
			},
		},
		map[string]any{
			"jsonrpc": "2.0", "id": 4, "method": "tools/call",
			"params": map[string]any{
				"name": "inkpoint_export_pdf",
				"arguments": map[string]any{
					"markdown":    headlessFixtureMarkdown,
					"output_path": pdfOut,
					"title":       "无头 PDF",
				},
			},
		},
	}
	var stdin bytes.Buffer
	for _, req := range requests {
		line, err := json.Marshal(req)
		if err != nil {
			t.Fatalf("marshal request: %v", err)
		}
		stdin.Write(line)
		stdin.WriteByte('\n')
	}

	stdout, stderr, code := runHeadlessArgs(t, []string{"--mcp-stdio", "--allow-export=true"}, bytes.NewReader(stdin.Bytes()))
	if code != 0 {
		t.Fatalf("--mcp-stdio exit %d: %s", code, stderr)
	}
	responses := decodeStdioLines(t, stdout)
	// One response per request id; the notification produces none.
	for _, id := range []string{"1", "2", "3", "4"} {
		if _, ok := responses[id]; !ok {
			t.Fatalf("no stdio response for id %s (got %d responses)", id, len(responses))
		}
		if responses[id].Error != nil {
			t.Fatalf("id %s: JSON-RPC error %d: %s", id, responses[id].Error.Code, responses[id].Error.Message)
		}
	}

	var initRes struct {
		ProtocolVersion string `json:"protocolVersion"`
		ServerInfo      struct {
			Name    string `json:"name"`
			Version string `json:"version"`
		} `json:"serverInfo"`
	}
	if err := json.Unmarshal(responses["1"].Result, &initRes); err != nil {
		t.Fatalf("decode initialize: %v", err)
	}
	if initRes.ServerInfo.Name != "inkpoint" {
		t.Errorf("serverInfo.name = %q, want inkpoint", initRes.ServerInfo.Name)
	}

	var listRes struct {
		Tools []struct {
			Name string `json:"name"`
		} `json:"tools"`
	}
	if err := json.Unmarshal(responses["2"].Result, &listRes); err != nil {
		t.Fatalf("decode tools/list: %v", err)
	}
	if len(listRes.Tools) < 6 {
		t.Errorf("tools/list returned %d tools, want 6", len(listRes.Tools))
	}

	if text, isErr := toolResultText(t, responses["3"].Result); isErr {
		t.Fatalf("inkpoint_render_diagram failed: %s", text)
	}
	svgBytes, err := os.ReadFile(svgOut)
	if err != nil {
		t.Fatalf("diagram SVG not written: %v", err)
	}
	if !bytes.Contains(svgBytes, []byte("<svg")) {
		t.Error("rendered diagram is not SVG")
	}

	if text, isErr := toolResultText(t, responses["4"].Result); isErr {
		t.Fatalf("inkpoint_export_pdf failed: %s", text)
	}
	pdfBytes, err := os.ReadFile(pdfOut)
	if err != nil {
		t.Fatalf("stdio PDF not written: %v", err)
	}
	if !bytes.HasPrefix(pdfBytes, []byte("%PDF-1.4")) {
		t.Errorf("stdio PDF header = %q", string(pdfBytes[:min(8, len(pdfBytes))]))
	}

	// --allow-export=false must gate the very same call.
	blockedOut := filepath.Join(dir, "blocked.pdf")
	blockedReq, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{
			"name":      "inkpoint_export_pdf",
			"arguments": map[string]any{"markdown": "# blocked", "output_path": blockedOut},
		},
	})
	if err != nil {
		t.Fatalf("marshal blocked request: %v", err)
	}
	blockedOut2, stderr2, code := runHeadlessArgs(t, []string{"--mcp-stdio", "--allow-export=false"}, bytes.NewReader(append(blockedReq, '\n')))
	if code != 0 {
		t.Fatalf("--mcp-stdio --allow-export=false exit %d: %s", code, stderr2)
	}
	blockedResp := decodeStdioLines(t, blockedOut2)["1"]
	if text, isErr := toolResultText(t, blockedResp.Result); !isErr {
		t.Errorf("export succeeded with --allow-export=false: %s", text)
	}
	if _, err := os.Stat(blockedOut); !os.IsNotExist(err) {
		t.Errorf("blocked stdio export still wrote %s", blockedOut)
	}
}
