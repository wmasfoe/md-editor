package main

import (
	"bytes"
	"image"
	"image/color"
	"image/png"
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
