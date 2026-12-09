package main

import (
	"fmt"
	"os"
	"path/filepath"
	"runtime/debug"
	"strings"
	"time"

	"github.com/wmasfoe/md-editor/internal/app"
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
	cfg, err := buildAppConfig(os.Args[1:], nil)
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
