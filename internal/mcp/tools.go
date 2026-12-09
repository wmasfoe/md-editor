package mcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"strings"

	"github.com/wmasfoe/md-editor/internal/syntax"
)

// Tool names registered by the Inkpoint MCP server.
const (
	ToolExportHTML        = "inkpoint_export_html"
	ToolExportPDF         = "inkpoint_export_pdf"
	ToolGetOutline        = "inkpoint_get_outline"
	ToolRenderDiagram     = "inkpoint_render_diagram"
	ToolListOpenTabs      = "inkpoint_list_open_tabs"
	ToolGetActiveDocument = "inkpoint_get_active_document"
)

// tool is one registered MCP tool: its advertised metadata and its handler.
type tool struct {
	Name        string
	Description string
	InputSchema json.RawMessage
	Handler     func(ctx context.Context, args json.RawMessage) ([]contentItem, error)
}

// contentItem is one entry of a tools/call content array.
type contentItem struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

// textContent wraps text as an MCP text content item.
func textContent(text string) contentItem {
	return contentItem{Type: "text", Text: text}
}

// callToolResult is the tools/call result payload.
type callToolResult struct {
	Content []contentItem `json:"content"`
	IsError bool          `json:"isError"`
}

// buildTools returns the six tools this server registers.
func (s *Server) buildTools() []tool {
	return []tool{
		{
			Name:        ToolExportHTML,
			Description: "Render Markdown to a self-contained HTML document. Provide exactly one of markdown, input_path, or use_active_document. Without output_path the HTML is returned inline; with output_path the file is written atomically and a JSON summary is returned instead (set return_content to also get the HTML).",
			InputSchema: schemaObject(map[string]any{
				"markdown":            strProp("Inline Markdown source to render."),
				"input_path":          strProp("Path to a Markdown file to render. Relative images resolve against its directory."),
				"use_active_document": boolProp("Render the document currently focused in the running Inkpoint app."),
				"output_path":         strProp("File to write atomically. When set, only a JSON summary is returned unless return_content is true."),
				"base_dir":            strProp("Directory used to resolve relative image paths. Defaults to the input file's directory."),
				"theme":               enumProp([]string{"light", "dark", "auto"}, "auto", "Rendering theme."),
				"title":               strProp("Document title override."),
				"embed_images":        boolProp("Inline referenced images as data URIs."),
				"include_toc":         boolProp("Include a generated table of contents."),
				"return_content":      boolProp("Return the rendered HTML even when output_path is set."),
			}, nil),
			Handler: s.toolExportHTML,
		},
		{
			Name:        ToolExportPDF,
			Description: "Render Markdown to a vector PDF file. output_path is required: PDF bytes are never returned inline. Returns a JSON summary with the written path, byte count, page count, title, embedded font and warnings.",
			InputSchema: schemaObject(map[string]any{
				"markdown":            strProp("Inline Markdown source to render."),
				"input_path":          strProp("Path to a Markdown file to render. Relative images resolve against its directory."),
				"use_active_document": boolProp("Render the document currently focused in the running Inkpoint app."),
				"output_path":         strProp("File to write atomically. Required."),
				"base_dir":            strProp("Directory used to resolve relative image paths. Defaults to the input file's directory."),
				"theme":               enumProp([]string{"light", "dark"}, "light", "Rendering theme."),
				"title":               strProp("Document title override."),
				"show_page_numbers":   boolProp("Print page numbers in the footer. Defaults to true."),
			}, []string{"output_path"}),
			Handler: s.toolExportPDF,
		},
		{
			Name:        ToolGetOutline,
			Description: "Parse Markdown and return the heading outline (level, text, anchor, byte offset, 1-based line) plus document statistics: bytes, lines, headings, tables, math blocks, mermaid blocks and code blocks (Mermaid fences are counted in both). Duplicate headings get -1, -2, ... anchor suffixes.",
			InputSchema: schemaObject(map[string]any{
				"markdown":            strProp("Inline Markdown source to parse."),
				"input_path":          strProp("Path to a Markdown file to parse."),
				"use_active_document": boolProp("Parse the document currently focused in the running Inkpoint app."),
			}, nil),
			Handler: s.toolGetOutline,
		},
		{
			Name:        ToolRenderDiagram,
			Description: "Render a Mermaid diagram or a TeX formula to standalone SVG. With output_path the SVG is written atomically and a JSON summary is returned; without it the SVG itself is returned.",
			InputSchema: schemaObject(map[string]any{
				"kind":        enumProp([]string{"mermaid", "math"}, "", "Diagram kind: mermaid or math."),
				"source":      strProp("Mermaid diagram source or TeX expression."),
				"display":     boolProp("Render the formula as display math. Defaults to true."),
				"theme":       enumProp([]string{"light", "dark"}, "light", "Rendering theme."),
				"max_width":   numProp("Maximum diagram width in pixels. Defaults to 760."),
				"font_size":   numProp("Base font size in pixels. Defaults to 15."),
				"output_path": strProp("File to write atomically as SVG."),
			}, []string{"kind", "source"}),
			Handler: s.toolRenderDiagram,
		},
		{
			Name:        ToolListOpenTabs,
			Description: "List the tabs currently open in the running Inkpoint app as a JSON array. Returns [] in headless stdio mode.",
			InputSchema: schemaObject(map[string]any{}, nil),
			Handler:     s.toolListOpenTabs,
		},
		{
			Name:        ToolGetActiveDocument,
			Description: "Return the metadata and full Markdown of the document focused in the running Inkpoint app. Reports an error in headless stdio mode or when no tab is focused.",
			InputSchema: schemaObject(map[string]any{}, nil),
			Handler:     s.toolGetActiveDocument,
		},
	}
}

// schemaObject builds a JSON Schema (draft 2020-12) object schema.
func schemaObject(props map[string]any, required []string) json.RawMessage {
	if props == nil {
		props = map[string]any{}
	}
	schema := map[string]any{
		"$schema":              "https://json-schema.org/draft/2020-12/schema",
		"type":                 "object",
		"properties":           props,
		"additionalProperties": false,
	}
	if len(required) > 0 {
		schema["required"] = required
	}
	b, err := json.Marshal(schema)
	if err != nil {
		// Only unreachable for maps of plain JSON values.
		panic("mcp: marshal tool schema: " + err.Error())
	}
	return b
}

// strProp is a string schema property.
func strProp(desc string) map[string]any {
	return map[string]any{"type": "string", "description": desc}
}

// boolProp is a boolean schema property.
func boolProp(desc string) map[string]any {
	return map[string]any{"type": "boolean", "description": desc}
}

// numProp is a number schema property.
func numProp(desc string) map[string]any {
	return map[string]any{"type": "number", "description": desc}
}

// enumProp is a string schema property constrained to values, with an optional default.
func enumProp(values []string, def, desc string) map[string]any {
	prop := map[string]any{"type": "string", "enum": values, "description": desc}
	if def != "" {
		prop["default"] = def
	}
	return prop
}

// toolsListResult is the tools/list payload.
type toolsListResult struct {
	Tools []toolDescriptor `json:"tools"`
}

// toolDescriptor is the wire form of one tool.
type toolDescriptor struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"inputSchema"`
}

// handleToolsList advertises every registered tool.
func (s *Server) handleToolsList() any {
	out := toolsListResult{Tools: make([]toolDescriptor, 0, len(s.tools))}
	for i := range s.tools {
		out.Tools = append(out.Tools, toolDescriptor{
			Name:        s.tools[i].Name,
			Description: s.tools[i].Description,
			InputSchema: s.tools[i].InputSchema,
		})
	}
	return out
}

// handleToolsCall validates the envelope, dispatches the tool and maps failures
// to either -32602 (argument shape) or an isError content result (runtime).
func (s *Server) handleToolsCall(ctx context.Context, raw json.RawMessage) (any, *rpcError) {
	var params struct {
		Name      string          `json:"name"`
		Arguments json.RawMessage `json:"arguments"`
	}
	if err := decodeParams(raw, &params); err != nil {
		return nil, rpcErrorFor(err)
	}
	name := strings.TrimSpace(params.Name)
	if name == "" {
		return nil, newRPCError(codeInvalidParams, "Invalid params: missing tool name")
	}
	idx, ok := s.toolIndex[name]
	if !ok {
		return nil, newRPCError(codeInvalidParams, "Invalid params: unknown tool %q", name)
	}
	args := params.Arguments
	if len(args) == 0 || string(args) == "null" {
		args = json.RawMessage("{}")
	}

	items, err := s.tools[idx].Handler(ctx, args)
	if err != nil {
		var pe *paramsError
		if errors.As(err, &pe) {
			return nil, pe.asRPC()
		}
		return callToolResult{Content: []contentItem{textContent(err.Error())}, IsError: true}, nil
	}
	if items == nil {
		items = []contentItem{}
	}
	return callToolResult{Content: items, IsError: false}, nil
}

// documentSource is the shared three-way input selector of the document tools.
type documentSource struct {
	Markdown          *string `json:"markdown"`
	InputPath         *string `json:"input_path"`
	UseActiveDocument bool    `json:"use_active_document"`
}

// resolveDocument loads the selected document and derives its base directory
// and title. Parameter-shape problems are *paramsError (-32602); read failures
// are ordinary errors (isError results).
func (s *Server) resolveDocument(ctx context.Context, src documentSource, explicitBaseDir, explicitTitle string) (markdown, baseDir, title string, err error) {
	provided := 0
	if src.Markdown != nil {
		provided++
	}
	if src.InputPath != nil {
		provided++
	}
	if src.UseActiveDocument {
		provided++
	}
	switch {
	case provided == 0:
		return "", "", "", invalidParams("no document source: provide exactly one of markdown, input_path, or use_active_document")
	case provided > 1:
		return "", "", "", invalidParams("ambiguous document source: provide exactly one of markdown, input_path, or use_active_document")
	}

	switch {
	case src.Markdown != nil:
		markdown = *src.Markdown
		title = "Untitled"
	case src.InputPath != nil:
		raw := strings.TrimSpace(*src.InputPath)
		if raw == "" {
			return "", "", "", invalidParams("input_path must not be empty")
		}
		data, abs, readErr := s.readFile(raw)
		if readErr != nil {
			return "", "", "", readErr
		}
		markdown = string(data)
		baseDir = filepath.Dir(abs)
		base := filepath.Base(abs)
		title = strings.TrimSuffix(base, filepath.Ext(base))
	case src.UseActiveDocument:
		if s.cfg.Docs == nil {
			return "", "", "", invalidParams("use_active_document requires a running Inkpoint app; pass markdown or input_path instead")
		}
		doc, docErr := s.cfg.Docs.ActiveDocument(ctx)
		if docErr != nil {
			return "", "", "", fmt.Errorf("read active document: %w", docErr)
		}
		if doc == nil {
			return "", "", "", errors.New("no active document: Inkpoint has no focused tab; open a document or pass markdown/input_path")
		}
		markdown = doc.Markdown
		title = "Untitled"
		if t := strings.TrimSpace(doc.Title); t != "" {
			title = t
		}
		if p := strings.TrimSpace(doc.Path); p != "" {
			baseDir = filepath.Dir(p)
		}
	}

	if v := strings.TrimSpace(explicitBaseDir); v != "" {
		baseDir = v
	}
	if v := strings.TrimSpace(explicitTitle); v != "" {
		title = v
	}
	return markdown, baseDir, title, nil
}

// exportHTMLSummary is the JSON summary of inkpoint_export_html.
type exportHTMLSummary struct {
	OutputPath string   `json:"output_path,omitempty"`
	Bytes      int      `json:"bytes"`
	Title      string   `json:"title,omitempty"`
	Warnings   []string `json:"warnings"`
}

// exportPDFSummary is the JSON summary of inkpoint_export_pdf.
type exportPDFSummary struct {
	OutputPath string   `json:"output_path"`
	Bytes      int      `json:"bytes"`
	PageCount  int      `json:"page_count"`
	Title      string   `json:"title"`
	FontUsed   string   `json:"font_used"`
	Warnings   []string `json:"warnings"`
}

// diagramSummary is the JSON summary of inkpoint_render_diagram.
type diagramSummary struct {
	Kind        string `json:"kind"`
	DiagramKind string `json:"diagram_kind,omitempty"`
	Theme       string `json:"theme"`
	Bytes       int    `json:"bytes"`
	OutputPath  string `json:"output_path,omitempty"`
}

// exportHTMLArgs are the inkpoint_export_html arguments.
type exportHTMLArgs struct {
	documentSource
	OutputPath    *string `json:"output_path"`
	BaseDir       *string `json:"base_dir"`
	Theme         string  `json:"theme"`
	Title         string  `json:"title"`
	EmbedImages   bool    `json:"embed_images"`
	IncludeTOC    bool    `json:"include_toc"`
	ReturnContent *bool   `json:"return_content"`
}

// toolExportHTML renders Markdown to HTML, optionally writing it atomically.
func (s *Server) toolExportHTML(ctx context.Context, raw json.RawMessage) ([]contentItem, error) {
	// The gate is checked before anything else so a disabled setting can never
	// read, render or write a document.
	if !s.exportAllowed() {
		return nil, errors.New("export is disabled in Inkpoint AI/MCP settings")
	}
	var in exportHTMLArgs
	if err := decodeParams(raw, &in); err != nil {
		return nil, err
	}
	theme, err := validateTheme(in.Theme, "auto", "light", "dark", "auto")
	if err != nil {
		return nil, err
	}
	if s.cfg.Exporter == nil {
		return nil, errors.New("HTML export is unavailable: no renderer is configured in this Inkpoint build")
	}
	markdown, baseDir, title, err := s.resolveDocument(ctx, in.documentSource, derefString(in.BaseDir), in.Title)
	if err != nil {
		return nil, err
	}

	artifact, err := s.cfg.Exporter.ExportHTML(ctx, ExportRequest{
		Markdown:    markdown,
		Title:       title,
		Theme:       theme,
		BaseDir:     baseDir,
		EmbedImages: in.EmbedImages,
		IncludeTOC:  in.IncludeTOC,
	})
	if err != nil {
		return nil, fmt.Errorf("export HTML: %w", err)
	}
	if artifact == nil {
		return nil, errors.New("export HTML: renderer returned no artifact")
	}

	written := ""
	if out := strings.TrimSpace(derefString(in.OutputPath)); out != "" {
		written, err = s.writeFile(out, artifact.Bytes)
		if err != nil {
			return nil, err
		}
	}

	includeContent := written == ""
	if in.ReturnContent != nil {
		includeContent = *in.ReturnContent
	}

	summary := exportHTMLSummary{
		OutputPath: written,
		Bytes:      len(artifact.Bytes),
		Title:      firstNonEmpty(artifact.Title, title),
		Warnings:   nonNilStrings(artifact.Warnings),
	}
	summaryJSON := mustJSON(summary)

	items := make([]contentItem, 0, 2)
	if includeContent {
		items = append(items, textContent(string(artifact.Bytes)))
	}
	items = append(items, textContent(summaryJSON))
	return items, nil
}

// exportPDFArgs are the inkpoint_export_pdf arguments.
type exportPDFArgs struct {
	documentSource
	OutputPath      *string `json:"output_path"`
	BaseDir         *string `json:"base_dir"`
	Theme           string  `json:"theme"`
	Title           string  `json:"title"`
	ShowPageNumbers *bool   `json:"show_page_numbers"`
}

// toolExportPDF renders Markdown to a PDF file. The bytes always go to disk so
// a few hundred kilobytes of binary never enter the model context.
func (s *Server) toolExportPDF(ctx context.Context, raw json.RawMessage) ([]contentItem, error) {
	if !s.exportAllowed() {
		return nil, errors.New("export is disabled in Inkpoint AI/MCP settings")
	}
	var in exportPDFArgs
	if err := decodeParams(raw, &in); err != nil {
		return nil, err
	}
	theme, err := validateTheme(in.Theme, "light", "light", "dark")
	if err != nil {
		return nil, err
	}
	out := strings.TrimSpace(derefString(in.OutputPath))
	if out == "" {
		return nil, invalidParams("output_path is required: PDF bytes are never returned inline, so give a file path to write")
	}
	if s.cfg.Exporter == nil {
		return nil, errors.New("PDF export is unavailable: no renderer is configured in this Inkpoint build")
	}
	markdown, baseDir, title, err := s.resolveDocument(ctx, in.documentSource, derefString(in.BaseDir), in.Title)
	if err != nil {
		return nil, err
	}

	showPageNumbers := true
	if in.ShowPageNumbers != nil {
		showPageNumbers = *in.ShowPageNumbers
	}

	artifact, err := s.cfg.Exporter.ExportPDF(ctx, ExportRequest{
		Markdown:        markdown,
		Title:           title,
		Theme:           theme,
		BaseDir:         baseDir,
		ShowPageNumbers: showPageNumbers,
	})
	if err != nil {
		return nil, fmt.Errorf("export PDF: %w", err)
	}
	if artifact == nil {
		return nil, errors.New("export PDF: renderer returned no artifact")
	}

	written, err := s.writeFile(out, artifact.Bytes)
	if err != nil {
		return nil, err
	}

	summary := exportPDFSummary{
		OutputPath: written,
		Bytes:      len(artifact.Bytes),
		PageCount:  artifact.PageCount,
		Title:      firstNonEmpty(artifact.Title, title),
		FontUsed:   artifact.FontUsed,
		Warnings:   nonNilStrings(artifact.Warnings),
	}
	return []contentItem{textContent(mustJSON(summary))}, nil
}

// outlineHeading is one heading entry of the outline result.
type outlineHeading struct {
	Level  int    `json:"level"`
	Text   string `json:"text"`
	Anchor string `json:"anchor"`
	Offset int    `json:"offset"`
	Line   int    `json:"line"`
}

// outlineStats are the document statistics of the outline result.
type outlineStats struct {
	Bytes         int `json:"bytes"`
	Lines         int `json:"lines"`
	Headings      int `json:"headings"`
	Tables        int `json:"tables"`
	MathBlocks    int `json:"math_blocks"`
	MermaidBlocks int `json:"mermaid_blocks"`
	CodeBlocks    int `json:"code_blocks"`
}

// outlineResult is the inkpoint_get_outline payload.
type outlineResult struct {
	Headings []outlineHeading `json:"headings"`
	Stats    outlineStats     `json:"stats"`
}

// toolGetOutline parses Markdown with internal/syntax and reports headings and stats.
func (s *Server) toolGetOutline(ctx context.Context, raw json.RawMessage) ([]contentItem, error) {
	var in struct {
		documentSource
	}
	if err := decodeParams(raw, &in); err != nil {
		return nil, err
	}
	markdown, _, _, err := s.resolveDocument(ctx, in.documentSource, "", "")
	if err != nil {
		return nil, err
	}

	doc := syntax.New()
	doc.Set(markdown)
	rawDoc := doc.Raw()

	result := outlineResult{
		Headings: make([]outlineHeading, 0, 8),
		Stats:    outlineStats{Bytes: len(markdown), Lines: countLines(markdown)},
	}
	for _, item := range doc.Outline() {
		result.Headings = append(result.Headings, outlineHeading{
			Level:  int(item.Level),
			Text:   item.Text,
			Anchor: item.Slug,
			Offset: item.SrcStart,
			Line:   lineNumberAt(markdown, item.SrcStart),
		})
	}
	result.Stats.Headings = len(result.Headings)

	for i := 1; i < rawDoc.Len(); i++ {
		block := rawDoc.Block(i)
		switch block.Kind.String() {
		case blockKindTable:
			result.Stats.Tables++
		case blockKindMathBlock:
			result.Stats.MathBlocks++
		case blockKindCodeBlock:
			result.Stats.CodeBlocks++
			if strings.EqualFold(strings.TrimSpace(block.Info()), "mermaid") {
				result.Stats.MermaidBlocks++
			}
		}
	}
	return []contentItem{textContent(mustJSON(result))}, nil
}

// Block kind names as reported by the Markdown parser's Kind.String(). They are
// matched by name on purpose: internal/mcp keeps its import list to the
// standard library plus internal/syntax and internal/storage, so it never
// imports the parser package itself. TestGetOutlineStats pins these names.
const (
	blockKindTable     = "table"
	blockKindMathBlock = "math block"
	blockKindCodeBlock = "code block"
)

// diagramArgs are the inkpoint_render_diagram arguments.
type diagramArgs struct {
	Kind       string   `json:"kind"`
	Source     string   `json:"source"`
	Display    *bool    `json:"display"`
	Theme      string   `json:"theme"`
	MaxWidth   *float64 `json:"max_width"`
	FontSize   *float64 `json:"font_size"`
	OutputPath *string  `json:"output_path"`
}

// Default diagram geometry, matching the WYSIWYG card defaults.
const (
	defaultDiagramMaxWidth = 760
	defaultDiagramFontSize = 15
)

// toolRenderDiagram renders a Mermaid diagram or a TeX formula to SVG.
func (s *Server) toolRenderDiagram(_ context.Context, raw json.RawMessage) ([]contentItem, error) {
	var in diagramArgs
	if err := decodeParams(raw, &in); err != nil {
		return nil, err
	}
	kind := strings.ToLower(strings.TrimSpace(in.Kind))
	switch kind {
	case "mermaid", "math":
	case "":
		return nil, invalidParams("kind is required: use %q or %q", "mermaid", "math")
	default:
		return nil, invalidParams("kind must be %q or %q, got %q", "mermaid", "math", in.Kind)
	}
	if strings.TrimSpace(in.Source) == "" {
		return nil, invalidParams("source is required and must not be empty")
	}
	theme, err := validateTheme(in.Theme, "light", "light", "dark")
	if err != nil {
		return nil, err
	}
	if s.cfg.Exporter == nil {
		return nil, errors.New("diagram rendering is unavailable: no renderer is configured in this Inkpoint build")
	}

	maxWidth := float64(defaultDiagramMaxWidth)
	if in.MaxWidth != nil {
		maxWidth = *in.MaxWidth
	}
	fontSize := float64(defaultDiagramFontSize)
	if in.FontSize != nil {
		fontSize = *in.FontSize
	}
	if maxWidth <= 0 {
		return nil, invalidParams("max_width must be greater than 0, got %v", maxWidth)
	}
	if fontSize <= 0 {
		return nil, invalidParams("font_size must be greater than 0, got %v", fontSize)
	}

	summary := diagramSummary{Kind: kind, Theme: theme}
	var svg string
	switch kind {
	case "math":
		display := true
		if in.Display != nil {
			display = *in.Display
		}
		var errMsg string
		svg, errMsg = s.cfg.Exporter.RenderMathSVG(in.Source, display, float32(fontSize), theme)
		if errMsg != "" {
			return nil, fmt.Errorf("render math: %s", errMsg)
		}
	case "mermaid":
		var errMsg string
		svg, summary.DiagramKind, errMsg = s.cfg.Exporter.RenderMermaidSVG(in.Source, float32(maxWidth), float32(fontSize), theme)
		if errMsg != "" {
			return nil, fmt.Errorf("render mermaid: %s", errMsg)
		}
	}
	if strings.TrimSpace(svg) == "" {
		return nil, fmt.Errorf("render %s: renderer returned an empty SVG", kind)
	}
	summary.Bytes = len(svg)

	if out := strings.TrimSpace(derefString(in.OutputPath)); out != "" {
		written, writeErr := s.writeFile(out, []byte(svg))
		if writeErr != nil {
			return nil, writeErr
		}
		summary.OutputPath = written
		return []contentItem{textContent(mustJSON(summary))}, nil
	}
	return []contentItem{textContent(svg), textContent(mustJSON(summary))}, nil
}

// toolListOpenTabs reports the tabs open in the running app.
func (s *Server) toolListOpenTabs(ctx context.Context, raw json.RawMessage) ([]contentItem, error) {
	if err := decodeParams(raw, &struct{}{}); err != nil {
		return nil, err
	}
	if s.cfg.Docs == nil {
		// Headless: an empty array is the friendly, machine-readable answer.
		return []contentItem{textContent("[]")}, nil
	}
	tabs, err := s.cfg.Docs.ListOpenTabs(ctx)
	if err != nil {
		return nil, fmt.Errorf("list open tabs: %w", err)
	}
	if tabs == nil {
		tabs = []OpenTabInfo{}
	}
	return []contentItem{textContent(mustJSON(tabs))}, nil
}

// toolGetActiveDocument reports the focused document and its Markdown.
func (s *Server) toolGetActiveDocument(ctx context.Context, raw json.RawMessage) ([]contentItem, error) {
	if err := decodeParams(raw, &struct{}{}); err != nil {
		return nil, err
	}
	if s.cfg.Docs == nil {
		return nil, errors.New("no live Inkpoint document is available: this server runs headless (--mcp-stdio); pass markdown or input_path instead")
	}
	doc, err := s.cfg.Docs.ActiveDocument(ctx)
	if err != nil {
		return nil, fmt.Errorf("read active document: %w", err)
	}
	if doc == nil {
		return nil, errors.New("no active document: Inkpoint has no focused tab; open a document and try again")
	}
	return []contentItem{textContent(mustJSON(doc))}, nil
}

// validateTheme normalizes a theme argument against the allowed set.
func validateTheme(value, def string, allowed ...string) (string, error) {
	theme := strings.ToLower(strings.TrimSpace(value))
	if theme == "" {
		return def, nil
	}
	for _, candidate := range allowed {
		if theme == candidate {
			return theme, nil
		}
	}
	return "", invalidParams("theme must be one of %s, got %q", strings.Join(allowed, ", "), value)
}

// derefString reads an optional string argument.
func derefString(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// firstNonEmpty returns the first non-blank value.
func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}

// nonNilStrings normalizes a nil slice to an empty one so JSON shows [] not null.
func nonNilStrings(in []string) []string {
	if in == nil {
		return []string{}
	}
	return in
}

// mustJSON marshals v to compact JSON, falling back to an error object.
func mustJSON(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		return fmt.Sprintf(`{"error":%q}`, err.Error())
	}
	return string(b)
}

// countLines counts logical lines: a trailing newline does not open a new line.
func countLines(src string) int {
	if src == "" {
		return 0
	}
	lines := strings.Count(src, "\n")
	if !strings.HasSuffix(src, "\n") {
		lines++
	}
	return lines
}

// lineNumberAt converts a byte offset into a 1-based line number.
func lineNumberAt(src string, offset int) int {
	if offset <= 0 {
		return 1
	}
	if offset > len(src) {
		offset = len(src)
	}
	return strings.Count(src[:offset], "\n") + 1
}
