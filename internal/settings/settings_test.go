package settings

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDefaultValues(t *testing.T) {
	s := Default()
	if s.FontSize != 16 {
		t.Fatalf("FontSize = %d, want the 16 px default", s.FontSize)
	}
	if !s.LiquidGlassEnabled {
		t.Fatalf("LiquidGlassEnabled = false, want true (material must default on with an opt-out)")
	}
	if s.Theme != ThemeSystem {
		t.Fatalf("Theme = %q, want system", s.Theme)
	}
	if s.SidebarMode != SidebarFiles {
		t.Fatalf("SidebarMode = %q, want files", s.SidebarMode)
	}
	if s.SidebarWidth != DefaultSidebarWidth {
		t.Fatalf("SidebarWidth = %d", s.SidebarWidth)
	}
	if s.AutoSaveDelayMs != DefaultAutoSaveDelayMs {
		t.Fatalf("AutoSaveDelayMs = %d", s.AutoSaveDelayMs)
	}
	if s.LineHeight != DefaultLineHeight {
		t.Fatalf("LineHeight = %v", s.LineHeight)
	}
	if s.EditorMaxWidth != DefaultEditorMaxWidth {
		t.Fatalf("EditorMaxWidth = %d", s.EditorMaxWidth)
	}
	if s.AI.StyleProfileOptIn {
		t.Fatalf("AI.StyleProfileOptIn = true, want explicit opt-in default false")
	}
	if s.AI.CloudEnabled {
		t.Fatalf("AI.CloudEnabled = true, want false")
	}
	if s.AI.MCP.Enabled {
		t.Fatalf("AI.MCP.Enabled = true, want false until M3")
	}
	if s.AI.MCP.BindAddr != "127.0.0.1:0" {
		t.Fatalf("AI.MCP.BindAddr = %q", s.AI.MCP.BindAddr)
	}
	if !s.AI.MCP.AllowExport {
		t.Fatalf("AI.MCP.AllowExport = false, want true")
	}
}

func TestNormalizeClampsAndFallsBack(t *testing.T) {
	cases := []struct {
		name string
		in   Settings
		want func(Settings) bool
	}{
		{
			name: "font size below range",
			in:   Settings{FontSize: 4},
			want: func(s Settings) bool { return s.FontSize == MinFontSize },
		},
		{
			name: "font size above range",
			in:   Settings{FontSize: 100},
			want: func(s Settings) bool { return s.FontSize == MaxFontSize },
		},
		{
			name: "zero numbers become defaults",
			in:   Settings{},
			want: func(s Settings) bool {
				return s.FontSize == DefaultFontSize &&
					s.SidebarWidth == DefaultSidebarWidth &&
					s.AutoSaveDelayMs == DefaultAutoSaveDelayMs &&
					s.EditorMaxWidth == DefaultEditorMaxWidth &&
					s.LineHeight == DefaultLineHeight
			},
		},
		{
			name: "sidebar width clamped",
			in:   Settings{SidebarWidth: 1},
			want: func(s Settings) bool { return s.SidebarWidth == MinSidebarWidth },
		},
		{
			name: "sidebar width clamped high",
			in:   Settings{SidebarWidth: 9000},
			want: func(s Settings) bool { return s.SidebarWidth == MaxSidebarWidth },
		},
		{
			name: "auto save delay clamped",
			in:   Settings{AutoSaveDelayMs: 1},
			want: func(s Settings) bool { return s.AutoSaveDelayMs == MinAutoSaveDelayMs },
		},
		{
			name: "auto save delay clamped high",
			in:   Settings{AutoSaveDelayMs: 999999},
			want: func(s Settings) bool { return s.AutoSaveDelayMs == MaxAutoSaveDelayMs },
		},
		{
			name: "line height clamped",
			in:   Settings{LineHeight: 5},
			want: func(s Settings) bool { return s.LineHeight == MaxLineHeight },
		},
		{
			name: "line height clamped low",
			in:   Settings{LineHeight: 0.2},
			want: func(s Settings) bool { return s.LineHeight == MinLineHeight },
		},
		{
			name: "editor width clamped",
			in:   Settings{EditorMaxWidth: 5000},
			want: func(s Settings) bool { return s.EditorMaxWidth == MaxEditorMaxWidth },
		},
		{
			name: "invalid theme falls back",
			in:   Settings{Theme: "neon"},
			want: func(s Settings) bool { return s.Theme == ThemeSystem },
		},
		{
			name: "invalid sidebar mode falls back",
			in:   Settings{SidebarMode: "graph"},
			want: func(s Settings) bool { return s.SidebarMode == SidebarFiles },
		},
		{
			name: "empty mcp bind addr falls back",
			in:   Settings{AI: AISettings{MCP: MCPSettings{BindAddr: "  "}}},
			want: func(s Settings) bool { return s.AI.MCP.BindAddr == "127.0.0.1:0" },
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := tc.in
			s.Normalize()
			if !tc.want(s) {
				t.Fatalf("normalized = %+v", s)
			}
		})
	}

	// Explicit booleans survive normalization untouched.
	s := Settings{LiquidGlassEnabled: false, AutoSave: false, AI: AISettings{StyleProfileOptIn: true}}
	s.Normalize()
	if s.LiquidGlassEnabled || s.AutoSave {
		t.Fatalf("booleans were rewritten: %+v", s)
	}
	if !s.AI.StyleProfileOptIn {
		t.Fatalf("explicit StyleProfileOptIn lost")
	}

	// Valid values stay untouched.
	valid := Default()
	before := valid
	valid.Normalize()
	if valid != before {
		t.Fatalf("Default() changed by Normalize: %+v -> %+v", before, valid)
	}

	var nilSettings *Settings
	nilSettings.Normalize() // must not panic
}

func TestStepFontSize(t *testing.T) {
	s := Default()
	if got := s.StepFontSize(1); got != 17 || s.FontSize != 17 {
		t.Fatalf("step +1 = %d, want 17", got)
	}
	if got := s.StepFontSize(-1); got != 16 {
		t.Fatalf("step -1 = %d, want 16", got)
	}

	s.FontSize = MaxFontSize
	if got := s.StepFontSize(1); got != MaxFontSize {
		t.Fatalf("step past max = %d, want %d", got, MaxFontSize)
	}
	if got := s.StepFontSize(100); got != MaxFontSize {
		t.Fatalf("big step = %d, want %d", got, MaxFontSize)
	}

	s.FontSize = MinFontSize
	if got := s.StepFontSize(-1); got != MinFontSize {
		t.Fatalf("step past min = %d, want %d", got, MinFontSize)
	}
	if got := s.StepFontSize(-100); got != MinFontSize {
		t.Fatalf("big negative step = %d, want %d", got, MinFontSize)
	}

	// Out-of-range stored values are clamped before stepping.
	s.FontSize = 1
	if got := s.StepFontSize(1); got != MinFontSize+1 {
		t.Fatalf("clamped step = %d, want %d", got, MinFontSize+1)
	}
	s.FontSize = 999
	if got := s.StepFontSize(-1); got != MaxFontSize-1 {
		t.Fatalf("clamped step = %d, want %d", got, MaxFontSize-1)
	}

	// Unset (zero) font size starts from the default.
	zero := Settings{}
	if got := zero.StepFontSize(0); got != DefaultFontSize {
		t.Fatalf("zero step = %d, want %d", got, DefaultFontSize)
	}

	var nilSettings *Settings
	if got := nilSettings.StepFontSize(1); got != DefaultFontSize {
		t.Fatalf("nil step = %d, want %d", got, DefaultFontSize)
	}
}

func TestStoreLoadMissingFile(t *testing.T) {
	store := NewStore(filepath.Join(t.TempDir(), "nested", "settings.json"))
	if store.Path() == "" {
		t.Fatalf("Path() is empty")
	}
	got, err := store.Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if got != Default() {
		t.Fatalf("Load of missing file = %+v, want Default()", got)
	}
}

func TestStoreSaveLoadRoundTrip(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "nested", "settings.json")
	store := NewStore(path)

	custom := Default()
	custom.FontSize = 21
	custom.Theme = ThemeDark
	custom.LiquidGlassEnabled = false
	custom.AutoSave = false
	custom.AutoSaveDelayMs = 2500
	custom.SidebarOpen = false
	custom.SidebarWidth = 320
	custom.SidebarMode = SidebarOutline
	custom.LineHeight = 1.8
	custom.EditorMaxWidth = 900
	custom.AI.LocalEndpoint = "http://127.0.0.1:8080/v1"
	custom.AI.LocalModelID = "qwen3-4b"
	custom.AI.CloudEnabled = true
	custom.AI.StyleProfileOptIn = true
	custom.AI.MCP = MCPSettings{Enabled: true, BindAddr: "127.0.0.1:18734", AllowExport: false, Token: "tkn-123"}

	if err := store.Save(custom); err != nil {
		t.Fatalf("Save: %v", err)
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("settings file missing: %v", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Fatalf("file mode = %o, want 600", perm)
	}

	loaded, err := store.Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if loaded != custom {
		t.Fatalf("round trip mismatch:\n got %+v\nwant %+v", loaded, custom)
	}

	// Rewriting must not leave temporary files behind.
	if err := store.Save(custom); err != nil {
		t.Fatalf("second Save: %v", err)
	}
	entries, err := os.ReadDir(filepath.Dir(path))
	if err != nil {
		t.Fatalf("read dir: %v", err)
	}
	for _, entry := range entries {
		if strings.HasPrefix(entry.Name(), ".settings-") {
			t.Fatalf("leftover temp file %q", entry.Name())
		}
	}
	if len(entries) != 1 {
		t.Fatalf("directory has %d entries, want 1: %v", len(entries), entries)
	}
}

func TestStoreSaveNormalizes(t *testing.T) {
	dir := t.TempDir()
	store := NewStore(filepath.Join(dir, "settings.json"))
	raw := Settings{FontSize: 200, Theme: "neon", SidebarMode: "ghost", LineHeight: 9, SidebarWidth: 1}
	if err := store.Save(raw); err != nil {
		t.Fatalf("Save: %v", err)
	}
	loaded, err := store.Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if loaded.FontSize != MaxFontSize {
		t.Fatalf("FontSize = %d, want %d", loaded.FontSize, MaxFontSize)
	}
	if loaded.Theme != ThemeSystem || loaded.SidebarMode != SidebarFiles {
		t.Fatalf("enums not normalized: %+v", loaded)
	}
	if loaded.LineHeight != MaxLineHeight || loaded.SidebarWidth != MinSidebarWidth {
		t.Fatalf("numbers not normalized: %+v", loaded)
	}

	data, err := os.ReadFile(store.Path())
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if !json.Valid(data) {
		t.Fatalf("saved settings is not valid JSON: %s", data)
	}
}

func TestStoreLoadIgnoresUnknownFields(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "settings.json")
	payload := `{
	  "fontSize": 20,
	  "theme": "dark",
	  "futureFlag": {"nested": [1, 2, 3]},
	  "anotherUnknown": "value",
	  "ai": {"styleProfileOptIn": true}
	}`
	if err := os.WriteFile(path, []byte(payload), 0o644); err != nil {
		t.Fatalf("write: %v", err)
	}
	store := NewStore(path)
	loaded, err := store.Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if loaded.FontSize != 20 || loaded.Theme != ThemeDark {
		t.Fatalf("known fields not applied: %+v", loaded)
	}
	if !loaded.AI.StyleProfileOptIn {
		t.Fatalf("nested known field not applied: %+v", loaded.AI)
	}
	// Missing fields keep their defaults.
	defaults := Default()
	if !loaded.LiquidGlassEnabled {
		t.Fatalf("missing liquidGlassEnabled did not keep the default true")
	}
	if loaded.AI.MCP.BindAddr != defaults.AI.MCP.BindAddr || !loaded.AI.MCP.AllowExport {
		t.Fatalf("missing MCP fields did not keep defaults: %+v", loaded.AI.MCP)
	}
	if loaded.AutoSaveDelayMs != DefaultAutoSaveDelayMs || loaded.EditorMaxWidth != DefaultEditorMaxWidth {
		t.Fatalf("missing numbers did not keep defaults: %+v", loaded)
	}
}

func TestStoreLoadCorruptSettings(t *testing.T) {
	cases := []struct {
		name    string
		payload string
	}{
		{name: "truncated json", payload: `{"fontSize": 18,`},
		{name: "not json", payload: "not json at all"},
		{name: "wrong types", payload: `{"fontSize": "big"}`},
		{name: "empty file", payload: ""},
		{name: "trailing garbage", payload: `{"fontSize": 18} trailing`},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			path := filepath.Join(t.TempDir(), "settings.json")
			if err := os.WriteFile(path, []byte(tc.payload), 0o644); err != nil {
				t.Fatalf("write: %v", err)
			}
			store := NewStore(path)
			got, err := store.Load()
			if err == nil {
				t.Fatalf("Load accepted corrupt settings")
			}
			if !errors.Is(err, ErrCorruptSettings) {
				t.Fatalf("err = %v, want ErrCorruptSettings", err)
			}
			if got != Default() {
				t.Fatalf("Load of corrupt file = %+v, want Default()", got)
			}
			// The corrupt file must not be destroyed by reading it.
			if data, readErr := os.ReadFile(path); readErr != nil || string(data) != tc.payload {
				t.Fatalf("Load modified the settings file")
			}
		})
	}
}

func TestStoreErrors(t *testing.T) {
	empty := NewStore("")
	if _, err := empty.Load(); err != nil {
		t.Fatalf("Load with empty path = %v, want nil", err)
	}
	if err := empty.Save(Default()); err == nil {
		t.Fatalf("Save with empty path must fail")
	}

	// A directory cannot be replaced by the settings file.
	dir := t.TempDir()
	store := NewStore(dir)
	if err := store.Save(Default()); err == nil {
		t.Fatalf("Save over a directory must fail")
	}
}
