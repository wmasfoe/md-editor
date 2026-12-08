package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/wmasfoe/md-editor/internal/app"
)

// version is populated during release builds or defaults to dev.
var version = "0.1.0-poc"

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

func main() {
	cfg, err := buildAppConfig(os.Args[1:], nil)
	if err != nil {
		fmt.Fprintf(os.Stderr, "inkpoint: %v\n", err)
		os.Exit(2)
	}
	if err := app.Run(cfg); err != nil {
		fmt.Fprintf(os.Stderr, "inkpoint: %v\n", err)
		os.Exit(1)
	}
}
