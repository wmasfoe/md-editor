package app

// Wave 2a: HTML/PDF export entry points plus the local MCP server lifecycle.
//
// Everything here is [MyGo UI] by definition (internal/app owns the shell), but
// the rendering itself lives in the [零 UI] internal/pdf package and the
// protocol core in the [零 UI] internal/mcp package. The two are joined by the
// thin pdf-exporter adapter below so `internal/app` and `cmd/inkpoint` share
// exactly one bridging implementation.

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/egoist/mygo"

	"github.com/wmasfoe/md-editor/internal/mcp"
	"github.com/wmasfoe/md-editor/internal/pdf"
	"github.com/wmasfoe/md-editor/internal/settings"
	"github.com/wmasfoe/md-editor/internal/storage"
	"github.com/wmasfoe/md-editor/internal/workspace"
)

// mcpShutdownTimeout bounds the graceful shutdown of the loopback MCP server.
const mcpShutdownTimeout = 5 * time.Second

// MCP status strings shown in 设置 → AI → MCP 本地连接.
const (
	mcpStatusStopped      = "已停止"
	mcpStatusRunning      = "运行中"
	mcpStatusStartFailed  = "启动失败: "
	mcpStatusTokenReset   = "已重置本地 MCP 访问令牌"
	mcpStatusCopiedConfig = "已复制 MCP 客户端配置（含访问令牌）"
)

// errNoActiveDocument is returned by the export entry points when no tab is open.
var errNoActiveDocument = errors.New("当前没有打开的文档")

// ---------------------------------------------------------------------------
// PDF/HTML exporter bridge (shared by internal/app and cmd/inkpoint)
// ---------------------------------------------------------------------------

// pdfExporter adapts internal/pdf to the mcp.Exporter contract.
type pdfExporter struct{}

// NewPDFExporter returns the bridge that renders Inkpoint's own pure-Go HTML
// and vector PDF engines through the MCP Exporter interface. internal/app (live
// GUI server) and cmd/inkpoint (headless --mcp-stdio / --export-*) share it.
func NewPDFExporter() mcp.Exporter { return pdfExporter{} }

// contextErr reports a cancelled or expired context before doing any work.
func contextErr(ctx context.Context) error {
	if ctx == nil {
		return nil
	}
	return ctx.Err()
}

// ExportHTML renders Markdown to a self-contained offline HTML5 document.
func (pdfExporter) ExportHTML(ctx context.Context, req mcp.ExportRequest) (*mcp.ExportArtifact, error) {
	if err := contextErr(ctx); err != nil {
		return nil, err
	}
	res, err := pdf.ExportHTML(req.Markdown, pdf.HTMLOptions{
		Title:       req.Title,
		Theme:       pdf.ThemeMode(req.Theme),
		BaseDir:     req.BaseDir,
		EmbedImages: req.EmbedImages,
		IncludeTOC:  req.IncludeTOC,
	})
	if err != nil {
		return nil, err
	}
	return &mcp.ExportArtifact{
		Bytes:     res.Bytes,
		PageCount: res.PageCount,
		Title:     res.Title,
		FontUsed:  res.FontUsed,
		Warnings:  res.Warnings,
	}, nil
}

// ExportPDF renders Markdown to a pure-Go vector PDF 1.4 document.
func (pdfExporter) ExportPDF(ctx context.Context, req mcp.ExportRequest) (*mcp.ExportArtifact, error) {
	if err := contextErr(ctx); err != nil {
		return nil, err
	}
	opts := pdf.DefaultPDFOptions()
	opts.Title = req.Title
	opts.Theme = pdf.ThemeMode(req.Theme)
	opts.BaseDir = req.BaseDir
	opts.ShowPageNumbers = req.ShowPageNumbers

	res, err := pdf.ExportPDF(req.Markdown, opts)
	if err != nil {
		return nil, err
	}
	return &mcp.ExportArtifact{
		Bytes:     res.Bytes,
		PageCount: res.PageCount,
		Title:     res.Title,
		FontUsed:  res.FontUsed,
		Warnings:  res.Warnings,
	}, nil
}

// RenderMathSVG renders one TeX expression to standalone SVG.
func (pdfExporter) RenderMathSVG(expr string, display bool, fontSize float32, theme string) (string, string) {
	return pdf.RenderMathSVG(expr, display, fontSize, pdf.ThemeMode(theme))
}

// RenderMermaidSVG renders one Mermaid diagram to standalone SVG.
func (pdfExporter) RenderMermaidSVG(source string, maxWidth, fontSize float32, theme string) (string, string, string) {
	return pdf.RenderMermaidSVG(source, maxWidth, fontSize, pdf.ThemeMode(theme))
}

// ---------------------------------------------------------------------------
// Active-document export (menu: 文件 → 导出为 HTML/PDF...)
// ---------------------------------------------------------------------------

// exportSource is the snapshot of the active tab used for one export.
type exportSource struct {
	tabID    workspace.TabID
	markdown string
	title    string
	baseDir  string
}

// exportTitle turns a tab title into a document title: the file extension is
// dropped (the export title lands in <title> and the PDF metadata, where
// "notes.md" would look like a filename leak) and an empty result falls back to
// a stable placeholder.
func exportTitle(tabTitle string) string {
	title := strings.TrimSpace(tabTitle)
	if ext := filepath.Ext(title); ext != "" {
		if stem := strings.TrimSpace(strings.TrimSuffix(title, ext)); stem != "" {
			title = stem
		}
	}
	if title == "" {
		return "inkpoint"
	}
	return title
}

// exportThemeMode follows the current UI appearance for HTML exports.
func (a *App) exportThemeMode() pdf.ThemeMode {
	if a.darkSig.Peek() {
		return pdf.ThemeDark
	}
	return pdf.ThemeLight
}

// activeExportSnapshot flushes the active tab's IME composition and captures
// its Markdown, title and source directory. Reading happens on the caller's
// goroutine, so callers that run off the main thread must first marshal here
// with appDocProvider (see readActiveDocumentSnapshot).
func (a *App) activeExportSnapshot() (exportSource, error) {
	id := a.tabs.ActiveID()
	if id == "" {
		return exportSource{}, errNoActiveDocument
	}
	meta, ok := a.tabs.Get(id)
	if !ok {
		return exportSource{}, errNoActiveDocument
	}
	pane := a.Pane(id)
	if pane == nil {
		return exportSource{}, errNoActiveDocument
	}
	if err := pane.FlushIME(); err != nil {
		return exportSource{}, fmt.Errorf("提交输入法组字失败：%w", err)
	}

	title := meta.Title
	if strings.TrimSpace(title) == "" {
		title = workspace.DefaultNewTabTitle
	}
	baseDir := ""
	if strings.TrimSpace(meta.FilePath) != "" {
		baseDir = filepath.Dir(meta.FilePath)
	} else if a.workspaceRoot != "" {
		baseDir = a.workspaceRoot
	}
	return exportSource{
		tabID:    id,
		markdown: pane.Session().Text(),
		title:    exportTitle(title),
		baseDir:  baseDir,
	}, nil
}

// exportDefaultPath proposes <dir>/<stem>.<ext> for the native save panel.
func (a *App) exportDefaultPath(ext string) string {
	id := a.tabs.ActiveID()
	title := workspace.DefaultNewTabTitle
	dir := a.workspaceRoot
	if meta, ok := a.tabs.Get(id); ok {
		if strings.TrimSpace(meta.Title) != "" {
			title = meta.Title
		}
		if strings.TrimSpace(meta.FilePath) != "" {
			dir = filepath.Dir(meta.FilePath)
		}
	}
	name := exportTitle(title) + "." + ext
	if strings.TrimSpace(dir) == "" {
		return name
	}
	return filepath.Join(dir, name)
}

// formatByteSize renders a byte count for the export confirmation banner.
func formatByteSize(n int) string {
	switch {
	case n < 1024:
		return fmt.Sprintf("%d B", n)
	case n < 1<<20:
		kb := n / 1024
		if kb == 0 {
			kb = 1
		}
		return fmt.Sprintf("%d KB", kb)
	default:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	}
}

// ExportActiveHTMLTo renders the active document to standalone HTML at outPath.
//
// The bytes are committed with storage.WriteAtomicForce so a failed export can
// never leave a half-written .html behind, and the on-disk file keeps its
// permission bits when it already exists.
func (a *App) ExportActiveHTMLTo(outPath string) (*pdf.ExportResult, error) {
	out := strings.TrimSpace(outPath)
	if out == "" {
		return nil, errors.New("导出 HTML 需要输出路径")
	}
	src, err := a.activeExportSnapshot()
	if err != nil {
		return nil, err
	}
	res, err := pdf.ExportHTML(src.markdown, pdf.HTMLOptions{
		Title:       src.title,
		Theme:       a.exportThemeMode(),
		BaseDir:     src.baseDir,
		EmbedImages: true,
	})
	if err != nil {
		return nil, err
	}
	if _, err := storage.WriteAtomicForce(out, res.Bytes); err != nil {
		return nil, err
	}
	return res, nil
}

// ExportActivePDFTo renders the active document to a vector PDF at outPath.
//
// PDF keeps the light palette even when the app runs dark: printed pages and
// most PDF readers sit on white paper, and a dark background would burn ink
// and invert diagrams meant for reading.
func (a *App) ExportActivePDFTo(outPath string) (*pdf.ExportResult, error) {
	out := strings.TrimSpace(outPath)
	if out == "" {
		return nil, errors.New("导出 PDF 需要输出路径")
	}
	src, err := a.activeExportSnapshot()
	if err != nil {
		return nil, err
	}
	opts := pdf.DefaultPDFOptions()
	opts.Title = src.title
	opts.Theme = pdf.ThemeLight
	opts.BaseDir = src.baseDir
	opts.ShowPageNumbers = true

	res, err := pdf.ExportPDF(src.markdown, opts)
	if err != nil {
		return nil, err
	}
	if _, err := storage.WriteAtomicForce(out, res.Bytes); err != nil {
		return nil, err
	}
	return res, nil
}

// ExportActiveHTML asks for a destination with the native save panel and writes
// the active document as standalone HTML. A cancelled panel returns ("", nil).
func (a *App) ExportActiveHTML() (string, error) {
	if a.ActivePane() == nil {
		a.showBanner("warning", errNoActiveDocument.Error())
		return "", nil
	}
	path, err := a.cfg.Host.SaveFileDialog(SaveFileDialogOptions{
		Title:       "导出为 HTML",
		DefaultPath: a.exportDefaultPath("html"),
		Filters: []mygo.FileFilter{
			{Name: "HTML", Extensions: []string{"html", "htm"}},
		},
	})
	if err != nil {
		a.showBanner("error", fmt.Sprintf("选择导出位置失败：%v", err))
		return "", err
	}
	if strings.TrimSpace(path) == "" {
		return "", nil
	}
	res, err := a.ExportActiveHTMLTo(path)
	if err != nil {
		a.showBanner("error", fmt.Sprintf("导出 HTML 失败：%v", err))
		return "", err
	}
	a.showBanner("info", fmt.Sprintf("已导出 HTML：%s（%s）", filepath.Base(path), formatByteSize(len(res.Bytes))))
	return path, nil
}

// ExportActivePDF asks for a destination with the native save panel and writes
// the active document as a vector PDF. A cancelled panel returns ("", nil).
func (a *App) ExportActivePDF() (string, error) {
	if a.ActivePane() == nil {
		a.showBanner("warning", errNoActiveDocument.Error())
		return "", nil
	}
	path, err := a.cfg.Host.SaveFileDialog(SaveFileDialogOptions{
		Title:       "导出为 PDF",
		DefaultPath: a.exportDefaultPath("pdf"),
		Filters: []mygo.FileFilter{
			{Name: "PDF", Extensions: []string{"pdf"}},
		},
	})
	if err != nil {
		a.showBanner("error", fmt.Sprintf("选择导出位置失败：%v", err))
		return "", err
	}
	if strings.TrimSpace(path) == "" {
		return "", nil
	}
	res, err := a.ExportActivePDFTo(path)
	if err != nil {
		a.showBanner("error", fmt.Sprintf("导出 PDF 失败：%v", err))
		return "", err
	}
	a.showBanner("info", fmt.Sprintf("已导出 PDF：%s（%d 页，%s）",
		filepath.Base(path), res.PageCount, formatByteSize(len(res.Bytes))))
	return path, nil
}

// InsertTableActive inserts a 3x3 GFM table into the active pane when that
// pane supports table insertion (internal/editorview does).
func (a *App) InsertTableActive() bool {
	pane := a.ActivePane()
	if pane == nil {
		return false
	}
	inserter, ok := pane.(TableInsertPane)
	if !ok {
		return false
	}
	return inserter.InsertTable(3, 3)
}

// ---------------------------------------------------------------------------
// Live document provider for MCP (inkpoint_list_open_tabs / _get_active_document)
// ---------------------------------------------------------------------------

// appDocProvider exposes the live Inkpoint tabs to the MCP server. The HTTP
// endpoint serves requests on its own goroutines, so every read here is either
// mutex-protected or marshalled onto the main thread.
type appDocProvider struct {
	app *App
}

var _ mcp.DocumentProvider = appDocProvider{}

// ListOpenTabs returns a snapshot of the open tabs in display order.
func (p appDocProvider) ListOpenTabs(ctx context.Context) ([]mcp.OpenTabInfo, error) {
	if err := contextErr(ctx); err != nil {
		return nil, err
	}
	a := p.app
	if a == nil {
		return []mcp.OpenTabInfo{}, nil
	}
	// a.mu keeps the snapshot consistent with the entry map the GUI mutates on
	// the main thread; TabManager locks its own tab slice underneath.
	a.mu.Lock()
	metas := a.tabs.List()
	activeID := a.tabs.ActiveID()
	a.mu.Unlock()
	tabs := make([]mcp.OpenTabInfo, 0, len(metas))
	for _, m := range metas {
		title := m.Title
		if strings.TrimSpace(title) == "" {
			title = workspace.DefaultNewTabTitle
		}
		tabs = append(tabs, mcp.OpenTabInfo{
			ID:     string(m.ID),
			Title:  title,
			Path:   m.FilePath,
			Dirty:  m.Dirty,
			Active: m.ID == activeID,
		})
	}
	return tabs, nil
}

// ActiveDocument returns the focused tab and its Markdown.
//
// doc.Session is single-threaded main-loop state, so when the native event loop
// is running the snapshot is produced on the main thread with mygo.RunOnMain;
// headless (tests, ui.NewTester) the caller already is the only reader and the
// snapshot is taken directly. Both paths hold a.mu only for the entry map, never
// across a channel wait, so an HTTP request can never deadlock the UI.
func (p appDocProvider) ActiveDocument(ctx context.Context) (*mcp.ActiveDocument, error) {
	if err := contextErr(ctx); err != nil {
		return nil, err
	}
	a := p.app
	if a == nil {
		return nil, nil
	}
	var snapshot *mcp.ActiveDocument
	read := func() { snapshot = a.readActiveDocumentSnapshot() }
	if mygo.App.IsReady() {
		mygo.RunOnMain(read)
	} else {
		read()
	}
	return snapshot, nil
}

// readActiveDocumentSnapshot copies the focused document. It returns nil when
// no tab is open so the MCP layer can answer with its "no active document" error.
func (a *App) readActiveDocumentSnapshot() *mcp.ActiveDocument {
	activeID := a.tabs.ActiveID()
	if activeID == "" {
		return nil
	}
	a.mu.Lock()
	pane := EditorPane(nil)
	if e := a.entries[activeID]; e != nil {
		pane = e.pane
	}
	a.mu.Unlock()
	if pane == nil {
		return nil
	}
	meta, ok := a.tabs.Get(activeID)
	if !ok {
		return nil
	}
	title := meta.Title
	if strings.TrimSpace(title) == "" {
		title = workspace.DefaultNewTabTitle
	}
	return &mcp.ActiveDocument{
		ID:       string(activeID),
		Title:    title,
		Path:     meta.FilePath,
		Dirty:    meta.Dirty,
		Markdown: pane.Session().Text(),
	}
}

// ---------------------------------------------------------------------------
// Local MCP server lifecycle
// ---------------------------------------------------------------------------

// syncMCPServer reconciles the running loopback MCP server with the persisted
// settings. It is called from NewApp, UpdateSettings and StopBackground, so it
// may be reached with the service stopped, running, or stale.
//
// Failure is never fatal: a bind error becomes the 服务状态 text so the user
// sees why nothing works instead of the window vanishing.
func (a *App) syncMCPServer() {
	st := a.Settings()
	conf := st.AI.MCP

	if !conf.Enabled {
		a.stopMCPLockedServer()
		a.mcpStatusSig.Set(mcpStatusStopped)
		a.mcpEndpointSig.Set("")
		a.mcpTokenSig.Set(strings.TrimSpace(conf.Token))
		return
	}

	bind := strings.TrimSpace(conf.BindAddr)
	if bind == "" {
		bind = settings.Default().AI.MCP.BindAddr
	}
	token := strings.TrimSpace(conf.Token)
	if token == "" {
		token = mcp.GenerateToken()
		// Persist without re-entering UpdateSettings (which calls back here).
		a.mutateSettings(func(next *settings.Settings) {
			next.AI.MCP.Token = token
		})
	}
	a.mcpTokenSig.Set(token)

	// After StopBackground (window close) nothing may resurrect the service.
	if a.backgroundStopped() {
		a.stopMCPLockedServer()
		a.mcpStatusSig.Set(mcpStatusStopped)
		a.mcpEndpointSig.Set("")
		return
	}

	a.mcpMu.Lock()
	if a.mcpHTTP != nil && a.mcpRunningBind == bind && a.mcpRunningToken == token {
		endpoint := "http://" + a.mcpRunningAddr + mcp.HTTPPath
		a.mcpMu.Unlock()
		a.mcpStatusSig.Set(mcpStatusRunning)
		a.mcpEndpointSig.Set(endpoint)
		return
	}
	oldHTTP, oldCancel := a.mcpHTTP, a.mcpCancel
	a.mcpHTTP, a.mcpCancel = nil, nil
	a.mcpRunningAddr, a.mcpRunningBind, a.mcpRunningToken = "", "", ""
	a.mcpMu.Unlock()

	shutdownHTTPServer(oldHTTP, oldCancel)

	srv := mcp.NewServer(mcp.Config{
		ServerName:    "inkpoint",
		ServerVersion: a.cfg.AppVersion,
		AllowExport:   func() bool { return a.Settings().AI.MCP.AllowExport },
		Exporter:      NewPDFExporter(),
		Docs:          appDocProvider{app: a},
	})
	httpSrv, err := mcp.NewHTTPServer(srv, bind, token)
	if err != nil {
		a.mcpStatusSig.Set(mcpStatusStartFailed + err.Error())
		a.mcpEndpointSig.Set("")
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	if err := httpSrv.Start(ctx); err != nil {
		cancel()
		a.mcpStatusSig.Set(mcpStatusStartFailed + err.Error())
		a.mcpEndpointSig.Set("")
		return
	}

	a.mcpMu.Lock()
	a.mcpHTTP = httpSrv
	a.mcpCancel = cancel
	a.mcpRunningAddr = httpSrv.Addr()
	a.mcpRunningBind = bind
	a.mcpRunningToken = token
	endpoint := httpSrv.EndpointURL()
	a.mcpMu.Unlock()

	a.mcpStatusSig.Set(mcpStatusRunning)
	a.mcpEndpointSig.Set(endpoint)
}

// shutdownHTTPServer cancels the serve context and waits for a graceful stop so
// no goroutine and no listening port survive a restart or a window close.
func shutdownHTTPServer(httpSrv *mcp.HTTPServer, cancel context.CancelFunc) {
	if cancel != nil {
		cancel()
	}
	if httpSrv == nil {
		return
	}
	ctx, done := context.WithTimeout(context.Background(), mcpShutdownTimeout)
	defer done()
	_ = httpSrv.Shutdown(ctx)
}

// stopMCPLockedServer detaches the running server under mcpMu and shuts it down
// outside the lock (Shutdown waits for the accept loop to exit).
func (a *App) stopMCPLockedServer() {
	a.mcpMu.Lock()
	httpSrv, cancel := a.mcpHTTP, a.mcpCancel
	a.mcpHTTP, a.mcpCancel = nil, nil
	a.mcpRunningAddr, a.mcpRunningBind, a.mcpRunningToken = "", "", ""
	a.mcpMu.Unlock()
	shutdownHTTPServer(httpSrv, cancel)
}

// StopMCP stops the local MCP server and clears its endpoint. It is idempotent
// and is called from StopBackground so closing the window releases the port.
func (a *App) StopMCP() {
	a.stopMCPLockedServer()
	a.mcpStatusSig.Set(mcpStatusStopped)
	a.mcpEndpointSig.Set("")
}

// MCPEndpointURL returns the live endpoint (http://127.0.0.1:PORT/mcp) or "".
func (a *App) MCPEndpointURL() string { return a.mcpEndpointSig.Peek() }

// MCPToken returns the bearer token external clients must present.
func (a *App) MCPToken() string {
	a.mcpMu.Lock()
	running := a.mcpRunningToken
	a.mcpMu.Unlock()
	if running != "" {
		return running
	}
	return strings.TrimSpace(a.Settings().AI.MCP.Token)
}

// MCPStatusText returns the current 服务状态 text ("已停止", "运行中", or why not).
func (a *App) MCPStatusText() string { return a.mcpStatusSig.Peek() }

// ResetMCPToken generates a fresh 32-hex token, persists it, and smoothly
// restarts the running server so the old token stops working immediately.
func (a *App) ResetMCPToken() string {
	token := mcp.GenerateToken()
	a.mutateSettings(func(st *settings.Settings) { st.AI.MCP.Token = token })
	a.syncMCPServer()
	a.mcpTokenSig.Set(token)
	a.showBanner("info", mcpStatusTokenReset)
	if running := a.MCPToken(); running != "" {
		return running
	}
	return token
}

// CopyMCPClientConfig writes a ready-to-paste MCP client configuration (HTTP
// endpoint plus headless --mcp-stdio command) to the clipboard.
func (a *App) CopyMCPClientConfig() (string, error) {
	// When the service is not running there is no live port to advertise; an
	// empty endpoint makes mcp.ClientConfigJSON fall back to the documented
	// default instead of emitting a meaningless 127.0.0.1:0 URL.
	endpoint := a.MCPEndpointURL()
	exePath, _ := os.Executable()
	conf := mcp.ClientConfigJSON(endpoint, a.MCPToken(), exePath)
	if err := a.cfg.Host.WriteClipboardText(conf); err != nil {
		a.showBanner("error", fmt.Sprintf("复制 MCP 客户端配置失败：%v", err))
		return conf, err
	}
	a.showBanner("info", mcpStatusCopiedConfig)
	return conf, nil
}
