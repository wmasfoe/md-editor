package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"runtime/debug"
	"strings"
	"syscall"
	"time"

	"github.com/wmasfoe/md-editor/internal/app"
	"github.com/wmasfoe/md-editor/internal/mcp"
	"github.com/wmasfoe/md-editor/internal/pdf"
	"github.com/wmasfoe/md-editor/internal/settings"
	"github.com/wmasfoe/md-editor/internal/storage"
)

// version is populated during release builds and defaults to the initial 0.0.1.
var version = "0.0.1"

func defaultConfigDir() string {
	if env := strings.TrimSpace(os.Getenv("INKPOINT_CONFIG_DIR")); env != "" {
		return env
	}
	base, err := os.UserConfigDir()
	if err != nil || strings.TrimSpace(base) == "" {
		return filepath.Join(os.TempDir(), "Inkpoint")
	}
	return filepath.Join(base, "Inkpoint")
}

func buildAppConfig(args []string, host app.PlatformHost) (app.Config, error) {
	configDir := defaultConfigDir()
	var workspaceRoot string
	var initialFiles []string
	var disableSingle bool

	for i := 0; i < len(args); i++ {
		arg := args[i]
		switch {
		case arg == "--config-dir":
			if i+1 >= len(args) {
				return app.Config{}, fmt.Errorf("--config-dir requires a path")
			}
			i++
			configDir = args[i]
		case strings.HasPrefix(arg, "--config-dir="):
			configDir = strings.TrimPrefix(arg, "--config-dir=")
		case arg == "--workspace":
			if i+1 >= len(args) {
				return app.Config{}, fmt.Errorf("--workspace requires a directory path")
			}
			i++
			workspaceRoot = args[i]
		case strings.HasPrefix(arg, "--workspace="):
			workspaceRoot = strings.TrimPrefix(arg, "--workspace=")
		case arg == "--no-single-instance":
			disableSingle = true
		case strings.HasPrefix(arg, "-psn_"):
			// macOS LaunchServices passes -psn_* on bundle launch; ignore it.
		case strings.HasPrefix(arg, "-"):
			return app.Config{}, fmt.Errorf("unknown flag %q", arg)
		default:
			if strings.TrimSpace(arg) != "" {
				initialFiles = append(initialFiles, arg)
			}
		}
	}

	if host == nil {
		host = &app.NativePlatformHost{}
	}

	ws := strings.TrimSpace(workspaceRoot)
	return app.Config{
		ConfigDir:             strings.TrimSpace(configDir),
		AppVersion:            version,
		InitialFiles:          initialFiles,
		WorkspaceRoot:         ws,
		ThemeForDark:          chromeThemeForDark,
		Host:                  host,
		NewEditor:             newEditorFactory(host, func() string { return ws }),
		DisableSingleInstance: disableSingle,
	}, nil
}

// crashLogFileName is written next to settings.json when the process panics.
const crashLogFileName = "crash.log"

// appendCrashLog records an uncaught panic, with its full goroutine stack, to
// configDir/crash.log and to stderr. Launched from Finder (or `open
// Inkpoint.app`) there is no terminal to read a stack from, so the file is the
// only lasting evidence of why the window vanished.
func appendCrashLog(configDir string, recovered any, stack []byte) {
	entry := fmt.Sprintf("==== %s panic ====\n%v\n\n%s\n",
		time.Now().Format("2006-01-02 15:04:05.000 -0700"), recovered, stack)
	fmt.Fprint(os.Stderr, entry)

	dir := strings.TrimSpace(configDir)
	if dir == "" {
		return
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		fmt.Fprintf(os.Stderr, "inkpoint: cannot create %s for crash.log: %v\n", dir, err)
		return
	}
	f, err := os.OpenFile(filepath.Join(dir, crashLogFileName), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		fmt.Fprintf(os.Stderr, "inkpoint: cannot open crash.log: %v\n", err)
		return
	}
	defer f.Close()
	if _, err := f.WriteString(entry); err != nil {
		fmt.Fprintf(os.Stderr, "inkpoint: cannot write crash.log: %v\n", err)
	}
}

func main() {
	args := os.Args[1:]

	// Headless sub-modes (--mcp-stdio, --export-html, --export-pdf) run to
	// completion without ever touching AppKit or the native event loop.
	if handled, code := runHeadless(args, os.Stdin, os.Stdout, os.Stderr); handled {
		os.Exit(code)
	}

	cfg, err := buildAppConfig(args, nil)
	if err != nil {
		fmt.Fprintf(os.Stderr, "inkpoint: %v\n", err)
		os.Exit(2)
	}

	// Last-resort panic handler: an unrecovered panic in the event loop or a
	// background tick would otherwise close the window with no trace of the stack.
	defer func() {
		r := recover()
		if r == nil {
			return
		}
		appendCrashLog(cfg.ConfigDir, r, debug.Stack())
		os.Exit(2)
	}()

	if err := app.Run(cfg); err != nil {
		fmt.Fprintf(os.Stderr, "inkpoint: %v\n", err)
		os.Exit(1)
	}
}

// ---------------------------------------------------------------------------
// Headless CLI: --mcp-stdio / --export-html / --export-pdf
//
// These sub-modes exist so Inkpoint's own pure-Go renderers can drive scripts,
// CI and MCP clients without a window: they never launch AppKit, never open a
// window, and always exit when their work is done.
// ---------------------------------------------------------------------------

// Headless sub-mode names.
const (
	headlessModeMCPStdio   = "mcp-stdio"
	headlessModeExportHTML = "export-html"
	headlessModeExportPDF  = "export-pdf"
)

// headlessOptions is the parsed command line of a headless sub-mode.
type headlessOptions struct {
	mode            string
	input           string
	output          string
	theme           string
	title           string
	embedImages     bool
	includeTOC      bool
	showPageNumbers bool
	allowExport     bool
	allowExportSet  bool
	configDir       string
}

// splitFlagArg splits "--name=value" into its name, value and whether an inline
// value was supplied.
func splitFlagArg(arg string) (name, value string, hasValue bool) {
	if strings.HasPrefix(arg, "-") {
		if idx := strings.IndexByte(arg, '='); idx > 0 {
			return arg[:idx], arg[idx+1:], true
		}
	}
	return arg, "", false
}

// nextFlagValue resolves the value of a flag that may be written either as
// "--flag value" or "--flag=value".
func nextFlagValue(args []string, i *int, name, value string, hasValue bool) (string, error) {
	if hasValue {
		return value, nil
	}
	if *i+1 >= len(args) {
		return "", fmt.Errorf("%s requires a value", name)
	}
	*i++
	return args[*i], nil
}

// parseFlagBool converts an optional boolean flag value.
func parseFlagBool(name, value string, hasValue bool) (bool, error) {
	if !hasValue {
		return true, nil
	}
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "true", "1", "yes", "on":
		return true, nil
	case "false", "0", "no", "off":
		return false, nil
	default:
		return false, fmt.Errorf("%s expects true or false, got %q", name, value)
	}
}

// parseHeadlessArgs reads a headless command line. The bool reports whether any
// headless flag was present; when it is false the caller must fall through to
// the unchanged GUI argument parser.
func parseHeadlessArgs(args []string) (headlessOptions, bool, error) {
	opts := headlessOptions{showPageNumbers: true, allowExport: true}
	requested := false

	setMode := func(mode string) error {
		if opts.mode != "" && opts.mode != mode {
			return fmt.Errorf("%s cannot be combined with --%s", "--"+mode, opts.mode)
		}
		opts.mode = mode
		requested = true
		return nil
	}

	for i := 0; i < len(args); i++ {
		arg := args[i]
		name, value, hasValue := splitFlagArg(arg)
		switch name {
		case "--mcp-stdio":
			if err := setMode(headlessModeMCPStdio); err != nil {
				return opts, true, err
			}
		case "--export-html", "--export-pdf":
			mode := headlessModeExportHTML
			if name == "--export-pdf" {
				mode = headlessModeExportPDF
			}
			if err := setMode(mode); err != nil {
				return opts, true, err
			}
			v, err := nextFlagValue(args, &i, name, value, hasValue)
			if err != nil {
				return opts, true, err
			}
			opts.input = v
		case "-o", "--output":
			v, err := nextFlagValue(args, &i, name, value, hasValue)
			if err != nil {
				return opts, true, err
			}
			opts.output = v
		case "--theme":
			v, err := nextFlagValue(args, &i, name, value, hasValue)
			if err != nil {
				return opts, true, err
			}
			opts.theme = v
		case "--title":
			v, err := nextFlagValue(args, &i, name, value, hasValue)
			if err != nil {
				return opts, true, err
			}
			opts.title = v
		case "--config-dir":
			v, err := nextFlagValue(args, &i, name, value, hasValue)
			if err != nil {
				return opts, true, err
			}
			opts.configDir = v
		case "--embed-images":
			opts.embedImages = true
		case "--toc":
			opts.includeTOC = true
		case "--no-page-numbers":
			opts.showPageNumbers = false
		case "--allow-export":
			allowed, err := parseFlagBool(name, value, hasValue)
			if err != nil {
				return opts, true, err
			}
			opts.allowExport = allowed
			opts.allowExportSet = true
		case "--workspace":
			// GUI-only switches stay accepted so a script may pass the same
			// arguments to the GUI and to a headless sub-mode. The workspace
			// value is consumed so it cannot be mistaken for the input file.
			if _, err := nextFlagValue(args, &i, name, value, hasValue); err != nil {
				return opts, true, err
			}
		case "--no-single-instance":
			// GUI-only switch, no value.
		default:
			if strings.HasPrefix(arg, "-psn_") {
				continue
			}
			if strings.HasPrefix(arg, "-") {
				return opts, requested, fmt.Errorf("unknown flag %q", arg)
			}
			if requested && strings.TrimSpace(opts.input) == "" {
				opts.input = arg
				continue
			}
			if requested {
				return opts, requested, fmt.Errorf("unexpected argument %q", arg)
			}
		}
	}
	if !requested {
		return headlessOptions{}, false, nil
	}
	return opts, true, nil
}

// exportTheme validates a --theme value against the accents each exporter
// understands ("auto" is HTML-only; PDF folds it onto light).
func exportTheme(value string, allowAuto bool) (pdf.ThemeMode, error) {
	theme := strings.ToLower(strings.TrimSpace(value))
	if theme == "" {
		return pdf.ThemeLight, nil
	}
	switch theme {
	case string(pdf.ThemeLight):
		return pdf.ThemeLight, nil
	case string(pdf.ThemeDark):
		return pdf.ThemeDark, nil
	case string(pdf.ThemeAuto):
		if allowAuto {
			return pdf.ThemeAuto, nil
		}
		return "", fmt.Errorf("--theme must be light or dark, got %q (PDF cannot follow a reader's UI)", value)
	default:
		if allowAuto {
			return "", fmt.Errorf("--theme must be light, dark or auto, got %q", value)
		}
		return "", fmt.Errorf("--theme must be light or dark, got %q", value)
	}
}

// readMarkdownInput loads the input file and returns its bytes plus directory.
func readMarkdownInput(input string) (markdown, baseDir string, err error) {
	path := strings.TrimSpace(input)
	if path == "" {
		return "", "", errors.New("an input Markdown file is required")
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return "", "", fmt.Errorf("read %s: %w", path, err)
	}
	abs, err := filepath.Abs(path)
	if err != nil {
		abs = path
	}
	return string(raw), filepath.Dir(abs), nil
}

// runExportHTML renders input Markdown to standalone HTML: to --output when
// given (atomic write plus a one-line summary on stderr), otherwise to stdout.
func runExportHTML(opts headlessOptions, stdout, stderr io.Writer) error {
	markdown, baseDir, err := readMarkdownInput(opts.input)
	if err != nil {
		return err
	}
	theme, err := exportTheme(opts.theme, true)
	if err != nil {
		return err
	}
	res, err := pdf.ExportHTML(markdown, pdf.HTMLOptions{
		Title:       opts.title,
		Theme:       theme,
		BaseDir:     baseDir,
		EmbedImages: opts.embedImages,
		IncludeTOC:  opts.includeTOC,
	})
	if err != nil {
		return err
	}
	for _, warning := range res.Warnings {
		fmt.Fprintf(stderr, "inkpoint: warning: %s\n", warning)
	}

	out := strings.TrimSpace(opts.output)
	if out == "" {
		_, err = stdout.Write(res.Bytes)
		return err
	}
	if _, err := storage.WriteAtomicForce(out, res.Bytes); err != nil {
		return err
	}
	fmt.Fprintf(stderr, "inkpoint: exported HTML %s (%d bytes, title %q)\n", out, len(res.Bytes), res.Title)
	return nil
}

// runExportPDF renders input Markdown to a vector PDF at the required --output.
func runExportPDF(opts headlessOptions, stderr io.Writer) error {
	markdown, baseDir, err := readMarkdownInput(opts.input)
	if err != nil {
		return err
	}
	out := strings.TrimSpace(opts.output)
	if out == "" {
		return errors.New("--export-pdf requires an output path (-o / --output)")
	}
	theme, err := exportTheme(opts.theme, false)
	if err != nil {
		return err
	}
	pdfOpts := pdf.DefaultPDFOptions()
	pdfOpts.Title = opts.title
	pdfOpts.Theme = theme
	pdfOpts.BaseDir = baseDir
	pdfOpts.ShowPageNumbers = opts.showPageNumbers

	res, err := pdf.ExportPDF(markdown, pdfOpts)
	if err != nil {
		return err
	}
	for _, warning := range res.Warnings {
		fmt.Fprintf(stderr, "inkpoint: warning: %s\n", warning)
	}
	if _, err := storage.WriteAtomicForce(out, res.Bytes); err != nil {
		return err
	}
	fmt.Fprintf(stderr, "inkpoint: exported PDF %s (%d pages, %d bytes, font %s)\n",
		out, res.PageCount, len(res.Bytes), res.FontUsed)
	return nil
}

// runMCPStdio serves newline-delimited MCP JSON-RPC on stdin/stdout until EOF
// or SIGINT/SIGTERM. No window, no AppKit, no settings mutation.
func runMCPStdio(opts headlessOptions, stdin io.Reader, stdout io.Writer) error {
	allowExport := opts.allowExport
	if !opts.allowExportSet && strings.TrimSpace(opts.configDir) != "" {
		// Honour the persisted 允许 MCP 导出文档 switch when the caller did not
		// pass an explicit gate. A missing or broken settings file keeps the
		// permissive default.
		if st, loadErr := settings.NewStore(filepath.Join(opts.configDir, "settings.json")).Load(); loadErr == nil {
			allowExport = st.AI.MCP.AllowExport
		}
	}
	srv := mcp.NewServer(mcp.Config{
		ServerName:    "inkpoint",
		ServerVersion: version,
		AllowExport:   func() bool { return allowExport },
		Exporter:      app.NewPDFExporter(),
	})
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	return srv.ServeStdio(ctx, stdin, stdout)
}

// execHeadless runs one parsed headless sub-mode.
func execHeadless(opts headlessOptions, stdin io.Reader, stdout, stderr io.Writer) error {
	switch opts.mode {
	case headlessModeMCPStdio:
		return runMCPStdio(opts, stdin, stdout)
	case headlessModeExportHTML:
		return runExportHTML(opts, stdout, stderr)
	case headlessModeExportPDF:
		return runExportPDF(opts, stderr)
	default:
		return fmt.Errorf("no headless mode selected")
	}
}

// runHeadless intercepts the headless sub-modes. handled is false when the
// arguments contain no headless flag, in which case the GUI path must run.
func runHeadless(args []string, stdin io.Reader, stdout, stderr io.Writer) (handled bool, code int) {
	opts, requested, err := parseHeadlessArgs(args)
	if !requested {
		// No headless flag: the GUI parser owns the command line.
		return false, 0
	}
	if err != nil {
		// A malformed headless command line is a usage error (exit 2), like an
		// unknown GUI flag.
		fmt.Fprintf(stderr, "inkpoint: %v\n", err)
		return true, 2
	}
	if err := execHeadless(opts, stdin, stdout, stderr); err != nil {
		fmt.Fprintf(stderr, "inkpoint: %v\n", err)
		return true, 1
	}
	return true, 0
}
