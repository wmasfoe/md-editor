package theme

import (
	"math"
	"reflect"
	"testing"

	"github.com/egoist/mygo/plugins/glass"
	"github.com/egoist/mygo/style"
)

// paletteColorFields is how many style.Color values a Palette holds: the
// surfaces and text block, the editor block, the five alert blocks and the
// syntax block. It pins the token set, so a token that goes missing fails here
// instead of in a screenshot.
const paletteColorFields = 70

var colorType = reflect.TypeOf(style.Color{})

// walkColors calls fn for every style.Color field of v, naming it by its path
// from the palette root.
func walkColors(t *testing.T, path string, v reflect.Value, fn func(path string, c style.Color)) {
	t.Helper()
	typ := v.Type()
	for i := 0; i < typ.NumField(); i++ {
		f := typ.Field(i)
		if f.PkgPath != "" {
			t.Fatalf("%s.%s is unexported: the palette is read from other packages", path, f.Name)
		}
		name := path + "." + f.Name
		fv := v.Field(i)
		switch {
		case fv.Type() == colorType:
			fn(name, fv.Interface().(style.Color))
		case fv.Kind() == reflect.Struct:
			walkColors(t, name, fv, fn)
		default:
			t.Fatalf("%s has unexpected type %s, want style.Color or a struct of them", name, f.Type)
		}
	}
}

// TestPaletteColorsAreSet checks that every color of both palettes is set (the
// zero style.Color is "not set" and paints nothing) and fully opaque.
func TestPaletteColorsAreSet(t *testing.T) {
	for _, tc := range []struct {
		name string
		p    Palette
	}{
		{"Light()", Light()},
		{"Dark()", Dark()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			n := 0
			walkColors(t, tc.name, reflect.ValueOf(tc.p), func(path string, c style.Color) {
				n++
				if !c.IsSet() {
					t.Errorf("%s is not set: the palette must name every color", path)
				}
				if c.A != 255 {
					t.Errorf("%s alpha = %d, want 255: palette surfaces and text are opaque", path, c.A)
				}
			})
			if n != paletteColorFields {
				t.Errorf("palette holds %d style.Color fields, want %d", n, paletteColorFields)
			}
		})
	}
}

// relativeLuminance is the WCAG 2 relative luminance of an opaque color.
func relativeLuminance(c style.Color) float64 {
	channel := func(v uint8) float64 {
		s := float64(v) / 255
		if s <= 0.04045 {
			return s / 12.92
		}
		return math.Pow((s+0.055)/1.055, 2.4)
	}
	return 0.2126*channel(c.R) + 0.7152*channel(c.G) + 0.0722*channel(c.B)
}

// contrastRatio is the WCAG 2 contrast ratio of two opaque colors.
func contrastRatio(a, b style.Color) float64 {
	la, lb := relativeLuminance(a), relativeLuminance(b)
	hi, lo := math.Max(la, lb), math.Min(la, lb)
	return (hi + 0.05) / (lo + 0.05)
}

// TestBodyTextContrast holds both palettes to the readability contract: body
// text and headings at WCAG AAA (7:1) against the window background, secondary
// text at least at AA large text (3.5:1).
func TestBodyTextContrast(t *testing.T) {
	for _, tc := range []struct {
		name string
		p    Palette
	}{
		{"light", Light()},
		{"dark", Dark()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.p.Background.A != 255 {
				t.Fatalf("Background alpha = %d, want 255", tc.p.Background.A)
			}
			for _, c := range []struct {
				name    string
				color   style.Color
				atLeast float64
			}{
				{"Text", tc.p.Text, 7.0},
				{"Heading", tc.p.Heading, 7.0},
				{"TextMuted", tc.p.TextMuted, 3.5},
			} {
				if c.color.A != 255 {
					t.Fatalf("%s alpha = %d, want 255", c.name, c.color.A)
				}
				got := contrastRatio(c.color, tc.p.Background)
				if got < c.atLeast {
					t.Errorf("%s vs Background = %.2f:1, want at least %.1f:1", c.name, got, c.atLeast)
				}
			}
		})
	}
}

func TestResolveDark(t *testing.T) {
	for _, tc := range []struct {
		setting    string
		systemDark bool
		want       bool
	}{
		{"system", true, true},
		{"system", false, false},
		{"light", true, false},
		{"light", false, false},
		{"dark", false, true},
		{"dark", true, true},
		{"  Dark  ", false, true},
		{"LIGHT", true, false},
		{"sepia", true, true},
		{"sepia", false, false},
		{"", true, true},
		{"", false, false},
	} {
		if got := ResolveDark(tc.setting, tc.systemDark); got != tc.want {
			t.Errorf("ResolveDark(%q, systemDark=%v) = %v, want %v", tc.setting, tc.systemDark, got, tc.want)
		}
	}
}

func TestHeadingScale(t *testing.T) {
	want := map[uint8]float32{1: 1.85, 2: 1.50, 3: 1.28, 4: 1.12, 5: 1.02, 6: 0.95}
	for level, size := range want {
		if got := HeadingScale(level); got != size {
			t.Errorf("HeadingScale(%d) = %v, want %v", level, got, size)
		}
	}
	prev := float32(math.Inf(1))
	for level := uint8(1); level <= 6; level++ {
		got := HeadingScale(level)
		if got <= 0 {
			t.Fatalf("HeadingScale(%d) = %v, want a positive scale", level, got)
		}
		if got >= prev {
			t.Errorf("HeadingScale(%d) = %v, want strictly less than H%d's %v", level, got, level-1, prev)
		}
		prev = got
	}
	for _, level := range []uint8{0, 7, 100, 255} {
		if got := HeadingScale(level); got != 1.0 {
			t.Errorf("HeadingScale(%d) = %v, want body size 1.0", level, got)
		}
	}
}

func TestBlockGap(t *testing.T) {
	if got := BlockGap(16); math.Abs(float64(got-14.4)) > 1e-4 {
		t.Errorf("BlockGap(16) = %v, want 14.4", got)
	}
	if got, want := BlockGap(0), BlockGap(defaultBodyFontSize); got != want {
		t.Errorf("BlockGap(0) = %v, want the default %v", got, want)
	}
	if got, want := BlockGap(-3), BlockGap(defaultBodyFontSize); got != want {
		t.Errorf("BlockGap(-3) = %v, want the default %v", got, want)
	}
	prev := float32(0)
	for _, size := range []float32{10, 12, 16, 20, 24, 36} {
		got := BlockGap(size)
		if got < MinBlockGap {
			t.Errorf("BlockGap(%v) = %v, want at least %v", size, got, MinBlockGap)
		}
		if got <= prev {
			t.Errorf("BlockGap(%v) = %v, want more than BlockGap of the previous size %v", size, got, prev)
		}
		prev = got
	}
}

func TestAlertByIndex(t *testing.T) {
	for _, tc := range []struct {
		name string
		p    Palette
	}{
		{"light", Light()},
		{"dark", Dark()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			want := []AlertColors{
				tc.p.AlertNote,      // 0: NoAlert, the fallback
				tc.p.AlertNote,      // 1
				tc.p.AlertTip,       // 2
				tc.p.AlertImportant, // 3
				tc.p.AlertWarning,   // 4
				tc.p.AlertCaution,   // 5
			}
			for i, w := range want {
				if got := tc.p.AlertByIndex(uint8(i)); got != w {
					t.Errorf("AlertByIndex(%d) = %+v, want %+v", i, got, w)
				}
			}
			for _, i := range []uint8{6, 7, 200, 255} {
				if got := tc.p.AlertByIndex(i); got != tc.p.AlertNote {
					t.Errorf("AlertByIndex(%d) = %+v, want the Note fallback %+v", i, got, tc.p.AlertNote)
				}
			}
		})
	}
	// The five alert kinds must be tellable apart at a glance: each keeps its
	// own background and its own accent.
	p := Light()
	kinds := map[string]AlertColors{
		"Note": p.AlertNote, "Tip": p.AlertTip, "Important": p.AlertImportant,
		"Warning": p.AlertWarning, "Caution": p.AlertCaution,
	}
	if len(kinds) != 5 {
		t.Fatalf("got %d alert kinds, want 5", len(kinds))
	}
	seen := map[style.Color]string{}
	for name, c := range kinds {
		if prev, dup := seen[c.Background]; dup {
			t.Errorf("alerts %s and %s share the background %v", prev, name, c.Background)
		}
		seen[c.Background] = name
	}
}

func TestColorForToken(t *testing.T) {
	p := Dark()
	s := p.Syntax
	known := map[string]style.Color{
		"keyword":     s.Keyword,
		"Keyword":     s.Keyword,
		"  KEYWORD  ": s.Keyword,
		"string":      s.String,
		"String":      s.String,
		"comment":     s.Comment,
		"number":      s.Number,
		"type":        s.Type,
		"function":    s.Function,
		"operator":    s.Operator,
		"punctuation": s.Punctuation,
		"property":    s.Property,
		"constant":    s.Constant,
		"tag":         s.Tag,
		"plain":       s.Plain,
	}
	for name, want := range known {
		if got := s.ColorForToken(name); got != want {
			t.Errorf("ColorForToken(%q) = %v, want %v", name, got, want)
		}
	}
	for _, name := range []string{"", "  ", "widget", "macro", "builtin-unknown"} {
		if got := s.ColorForToken(name); got != s.Plain {
			t.Errorf("ColorForToken(%q) = %v, want the Plain fallback %v", name, got, s.Plain)
		}
	}
	// The light syntax palette answers the same way.
	if got := Light().Syntax.ColorForToken("String"); got != Light().Syntax.String {
		t.Errorf("light ColorForToken(\"String\") = %v, want %v", got, Light().Syntax.String)
	}
}

func TestSidebarMaterial(t *testing.T) {
	on := SidebarMaterial(true)
	if on == nil {
		t.Fatal("SidebarMaterial(true) = nil, want the system glass")
	}
	g, ok := on.(glass.Glass)
	if !ok {
		t.Fatalf("SidebarMaterial(true) is %T, want glass.Glass", on)
	}
	if !g.Native {
		t.Errorf("SidebarMaterial(true) = %+v, want a Native glass over the desktop", g)
	}
	if g.Tint.IsSet() {
		t.Errorf("SidebarMaterial(true) Tint = %v, want unset so the sidebar keeps its own colors", g.Tint)
	}
	if off := SidebarMaterial(false); off != nil {
		t.Errorf("SidebarMaterial(false) = %T, want nil so the caller paints SidebarFallback", off)
	}
}

func TestForMode(t *testing.T) {
	if got := ForMode(true); got != Dark() {
		t.Error("ForMode(true) is not Dark()")
	}
	if got := ForMode(false); got != Light() {
		t.Error("ForMode(false) is not Light()")
	}
	if Light().Background == Dark().Background {
		t.Error("Light() and Dark() share a Background")
	}
	if Light().Text == Dark().Text {
		t.Error("Light() and Dark() share a Text color")
	}
}

func TestChromeConstants(t *testing.T) {
	if MacTrafficLightInsetLeft <= 0 {
		t.Errorf("MacTrafficLightInsetLeft = %v, want a positive traffic-light inset (#3089)", MacTrafficLightInsetLeft)
	}
	if MacTrafficLightInsetLeft != 86 {
		t.Errorf("MacTrafficLightInsetLeft = %v, want the single macOS constant 86", MacTrafficLightInsetLeft)
	}
	for _, tc := range []struct {
		name string
		got  float32
		want float32
	}{
		{"TitleBarHeight", TitleBarHeight, 44},
		{"TabBarHeight", TabBarHeight, 34},
		{"SidebarHeaderHeight", SidebarHeaderHeight, 40},
		{"SidebarRowHeight", SidebarRowHeight, 28},
		{"SidebarIndentStep", SidebarIndentStep, 16},
		{"SidebarIconColWidth", SidebarIconColWidth, 18},
		{"SettingsSectionFontSize", SettingsSectionFontSize, 16},
		{"SettingsFieldFontSize", SettingsFieldFontSize, 13},
		{"SettingsSectionGap", SettingsSectionGap, 24},
		{"SettingsRowGap", SettingsRowGap, 12},
		{"QuoteIndentStep", QuoteIndentStep, 18},
		{"QuoteBarWidth", QuoteBarWidth, 3},
		{"ListIndentStep", ListIndentStep, 22},
	} {
		if tc.got != tc.want {
			t.Errorf("%s = %v, want %v", tc.name, tc.got, tc.want)
		}
	}
	if DirtyDotSlotWidth <= 0 {
		t.Errorf("DirtyDotSlotWidth = %v, want a fixed slot so file names do not shift", DirtyDotSlotWidth)
	}
	if TopBarUpdateBtnMinWidth <= 0 {
		t.Errorf("TopBarUpdateBtnMinWidth = %v, want room for the update button (#325)", TopBarUpdateBtnMinWidth)
	}
	if SettingsWindowWidth != 620 || SettingsWindowHeight != 520 {
		t.Errorf("settings window = %dx%d, want 620x520", SettingsWindowWidth, SettingsWindowHeight)
	}
	if OverscanPx != 240 {
		t.Errorf("OverscanPx = %v, want 240", OverscanPx)
	}
	if SettingsSectionWeight != style.Semibold || SettingsFieldWeight != style.Medium {
		t.Errorf("settings weights = %d/%d, want style.Semibold/style.Medium (%d/%d)",
			SettingsSectionWeight, SettingsFieldWeight, style.Semibold, style.Medium)
	}
}
