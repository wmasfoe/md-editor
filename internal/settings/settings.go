// Package settings implements the [零 UI] JSON configuration of Inkpoint:
// shared font size, theme, liquid-glass switch, auto save, sidebar layout and
// the reserved AI/MCP section.
//
// Boundary contract (see internal/boundary_test.go): this package may only
// import the Go standard library. It must never import github.com/egoist/mygo
// (or any subpackage) and must never import "C".
package settings

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// Font size bounds. FontSize applies to both the WYSIWYG canvas and the source
// mode editor.
const (
	MinFontSize     = 10
	MaxFontSize     = 36
	DefaultFontSize = 16
)

// Sidebar width bounds (DIP).
const (
	MinSidebarWidth     = 160
	MaxSidebarWidth     = 480
	DefaultSidebarWidth = 240
)

// Auto save delay bounds (milliseconds).
const (
	MinAutoSaveDelayMs     = 300
	MaxAutoSaveDelayMs     = 60000
	DefaultAutoSaveDelayMs = 1500
)

// Line height bounds.
const (
	MinLineHeight     = 1.1
	MaxLineHeight     = 2.5
	DefaultLineHeight = 1.65
)

// Editor max width bounds (DIP).
const (
	MinEditorMaxWidth     = 480
	MaxEditorMaxWidth     = 1600
	DefaultEditorMaxWidth = 760
)

// Theme values.
const (
	ThemeSystem = "system"
	ThemeLight  = "light"
	ThemeDark   = "dark"
)

// Sidebar mode values.
const (
	SidebarFiles   = "files"
	SidebarOutline = "outline"
)

// ErrCorruptSettings reports an unreadable or malformed settings file. Load
// always falls back to Default() in that case.
var ErrCorruptSettings = errors.New("settings: corrupt settings file")

var errEmptyStorePath = errors.New("settings: empty store path")

// MCPSettings is the local MCP server configuration. It lives inside
// AISettings and stays disabled until M3.
type MCPSettings struct {
	Enabled     bool   `json:"enabled"`
	BindAddr    string `json:"bindAddr"`
	AllowExport bool   `json:"allowExport"`
	Token       string `json:"token,omitempty"`
}

// AISettings is the reserved AI section. StyleProfileOptIn must stay an
// explicit opt-in and is never enabled by default.
type AISettings struct {
	LocalEndpoint     string      `json:"localEndpoint"`
	LocalModelID      string      `json:"localModelId"`
	CloudEnabled      bool        `json:"cloudEnabled"`
	StyleProfileOptIn bool        `json:"styleProfileOptIn"`
	MCP               MCPSettings `json:"mcp"`
}

// Settings is the persisted user configuration.
type Settings struct {
	FontSize           int        `json:"fontSize"`
	Theme              string     `json:"theme"`
	LiquidGlassEnabled bool       `json:"liquidGlassEnabled"`
	AutoSave           bool       `json:"autoSave"`
	AutoSaveDelayMs    int        `json:"autoSaveDelayMs"`
	SidebarOpen        bool       `json:"sidebarOpen"`
	SidebarWidth       int        `json:"sidebarWidth"`
	SidebarMode        string     `json:"sidebarMode"`
	LineHeight         float64    `json:"lineHeight"`
	EditorMaxWidth     int        `json:"editorMaxWidth"`
	AI                 AISettings `json:"ai"`
}

// Default returns the shipped defaults.
func Default() Settings {
	return Settings{
		FontSize:           DefaultFontSize,
		Theme:              ThemeSystem,
		LiquidGlassEnabled: true,
		AutoSave:           true,
		AutoSaveDelayMs:    DefaultAutoSaveDelayMs,
		SidebarOpen:        true,
		SidebarWidth:       DefaultSidebarWidth,
		SidebarMode:        SidebarFiles,
		LineHeight:         DefaultLineHeight,
		EditorMaxWidth:     DefaultEditorMaxWidth,
		AI: AISettings{
			CloudEnabled:      false,
			StyleProfileOptIn: false,
			MCP: MCPSettings{
				Enabled:     false,
				BindAddr:    "127.0.0.1:0",
				AllowExport: true,
			},
		},
	}
}

// Normalize clamps out-of-range numbers into their legal range and falls back to
// the default for unknown enum values. A zero numeric value is treated as
// "not configured" and replaced by its default, so partially written JSON keeps
// sensible values; booleans are never rewritten because false is meaningful.
func (s *Settings) Normalize() {
	if s == nil {
		return
	}
	s.FontSize = normalizeInt(s.FontSize, DefaultFontSize, MinFontSize, MaxFontSize)
	s.AutoSaveDelayMs = normalizeInt(s.AutoSaveDelayMs, DefaultAutoSaveDelayMs, MinAutoSaveDelayMs, MaxAutoSaveDelayMs)
	s.SidebarWidth = normalizeInt(s.SidebarWidth, DefaultSidebarWidth, MinSidebarWidth, MaxSidebarWidth)
	s.EditorMaxWidth = normalizeInt(s.EditorMaxWidth, DefaultEditorMaxWidth, MinEditorMaxWidth, MaxEditorMaxWidth)
	s.LineHeight = normalizeFloat(s.LineHeight, DefaultLineHeight, MinLineHeight, MaxLineHeight)
	if !validTheme(s.Theme) {
		s.Theme = ThemeSystem
	}
	if !validSidebarMode(s.SidebarMode) {
		s.SidebarMode = SidebarFiles
	}
	if strings.TrimSpace(s.AI.MCP.BindAddr) == "" {
		s.AI.MCP.BindAddr = "127.0.0.1:0"
	}
}

// StepFontSize adds delta pixels with clamping into [MinFontSize, MaxFontSize]
// and returns the resulting font size. One step is 1 px (settings window −/+).
func (s *Settings) StepFontSize(delta int) int {
	if s == nil {
		return DefaultFontSize
	}
	s.FontSize = normalizeInt(s.FontSize, DefaultFontSize, MinFontSize, MaxFontSize)
	next := s.FontSize + delta
	if next < MinFontSize {
		next = MinFontSize
	}
	if next > MaxFontSize {
		next = MaxFontSize
	}
	s.FontSize = next
	return next
}

func validTheme(theme string) bool {
	switch theme {
	case ThemeSystem, ThemeLight, ThemeDark:
		return true
	default:
		return false
	}
}

func validSidebarMode(mode string) bool {
	switch mode {
	case SidebarFiles, SidebarOutline:
		return true
	default:
		return false
	}
}

func normalizeInt(value, def, min, max int) int {
	if value == 0 {
		return def
	}
	if value < min {
		return min
	}
	if value > max {
		return max
	}
	return value
}

func normalizeFloat(value, def, min, max float64) float64 {
	if value == 0 || math.IsNaN(value) {
		return def
	}
	if value < min {
		return min
	}
	if value > max {
		return max
	}
	return value
}

// Store loads and saves Settings at a fixed path. It is safe for concurrent use.
type Store struct {
	mu   sync.Mutex
	path string
}

// NewStore creates a store bound to path (created on first Save).
func NewStore(path string) *Store {
	return &Store{path: path}
}

// Path returns the settings file path.
func (st *Store) Path() string {
	return st.path
}

// Load reads the settings file.
//
// A missing file yields Default() with a nil error. Unreadable or malformed
// content yields Default() with an error wrapping ErrCorruptSettings. Unknown
// JSON fields are ignored for forward compatibility, and the result is always
// normalized.
func (st *Store) Load() (Settings, error) {
	st.mu.Lock()
	defer st.mu.Unlock()
	defaults := Default()
	if strings.TrimSpace(st.path) == "" {
		return defaults, nil
	}
	data, err := os.ReadFile(st.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return defaults, nil
		}
		return defaults, fmt.Errorf("settings: read %s: %w", st.path, err)
	}
	settings := Default()
	if err := json.Unmarshal(data, &settings); err != nil {
		return defaults, fmt.Errorf("%w: %s: %v", ErrCorruptSettings, st.path, err)
	}
	settings.Normalize()
	return settings, nil
}

// Save normalizes s and writes it atomically: a temporary file in the same
// directory is written, fsynced and renamed over the target, so a crash never
// leaves a half-written settings file behind.
func (st *Store) Save(s Settings) error {
	st.mu.Lock()
	defer st.mu.Unlock()
	if strings.TrimSpace(st.path) == "" {
		return errEmptyStorePath
	}
	s.Normalize()
	data, err := json.MarshalIndent(s, "", "  ")
	if err != nil {
		return fmt.Errorf("settings: marshal: %w", err)
	}
	data = append(data, '\n')
	dir := filepath.Dir(st.path)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return fmt.Errorf("settings: create directory %s: %w", dir, err)
	}
	tmp, err := os.CreateTemp(dir, ".settings-*.tmp")
	if err != nil {
		return fmt.Errorf("settings: create temp file in %s: %w", dir, err)
	}
	tmpName := tmp.Name()
	committed := false
	defer func() {
		if !committed {
			_ = os.Remove(tmpName)
		}
	}()
	if _, err := tmp.Write(data); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("settings: write temp file: %w", err)
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("settings: sync temp file: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("settings: close temp file: %w", err)
	}
	// Settings may hold an MCP token: keep the file owner-only.
	if err := os.Chmod(tmpName, 0o600); err != nil {
		return fmt.Errorf("settings: chmod temp file: %w", err)
	}
	if err := os.Rename(tmpName, st.path); err != nil {
		return fmt.Errorf("settings: replace %s: %w", st.path, err)
	}
	committed = true
	if dirHandle, err := os.Open(dir); err == nil {
		_ = dirHandle.Sync()
		_ = dirHandle.Close()
	}
	return nil
}
