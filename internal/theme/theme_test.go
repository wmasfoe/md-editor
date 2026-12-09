package theme

import (
	"fmt"
	"math"
	"reflect"
	"testing"

	"github.com/egoist/mygo/plugins/glass"
	"github.com/egoist/mygo/style"
)

// paletteColorFields is how many style.Color values a Palette holds: the
// surfaces and text block, the editor block, the table block, the math block,
// the twenty-seven mermaid colors (nineteen roles and eight pie slices), the
// five alert blocks and the syntax block. It pins the token set, so a token
// that goes missing fails here instead of in a screenshot.
const paletteColorFields = 115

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
		case fv.Kind() == reflect.Array && fv.Type().Elem() == colorType:
			for j := 0; j < fv.Len(); j++ {
				fn(fmt.Sprintf("%s[%d]", name, j), fv.Index(j).Interface().(style.Color))
			}
		default:
			t.Fatalf("%s has unexpected type %s, want style.Color, a struct of them or an array of them", name, f.Type)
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

// TestContentBlockContrast holds the table, math and mermaid tokens to their
// readability contract: header and formula text at WCAG AAA (7:1), error,
// toolbar, edge-label and note text at least at AA (4.5:1), each against the
// surface it is painted on.
func TestContentBlockContrast(t *testing.T) {
	for _, tc := range []struct {
		name string
		p    Palette
	}{
		{"light", Light()},
		{"dark", Dark()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			for _, c := range []struct {
				name    string
				fg      style.Color
				bg      style.Color
				atLeast float64
			}{
				{"Table.HeaderText vs Table.HeaderBg", tc.p.Table.HeaderText, tc.p.Table.HeaderBg, 7.0},
				{"Table.HeaderText vs Table.RowBg", tc.p.Table.HeaderText, tc.p.Table.RowBg, 7.0},
				{"Math.Text vs Math.CardBg", tc.p.Math.Text, tc.p.Math.CardBg, 7.0},
				{"Math.ErrorText vs Math.ErrorBg", tc.p.Math.ErrorText, tc.p.Math.ErrorBg, 4.5},
				{"Mermaid.NodeText vs Mermaid.NodeFill", tc.p.Mermaid.NodeText, tc.p.Mermaid.NodeFill, 7.0},
				{"Mermaid.NoteText vs Mermaid.NoteFill", tc.p.Mermaid.NoteText, tc.p.Mermaid.NoteFill, 4.5},
				{"Mermaid.ErrorText vs Mermaid.ErrorFill", tc.p.Mermaid.ErrorText, tc.p.Mermaid.ErrorFill, 4.5},
				{"Table.ToolbarText vs Table.ToolbarBg", tc.p.Table.ToolbarText, tc.p.Table.ToolbarBg, 4.5},
				{"Mermaid.EdgeLabelText vs Mermaid.EdgeLabelBg", tc.p.Mermaid.EdgeLabelText, tc.p.Mermaid.EdgeLabelBg, 4.5},
				{"Mermaid.SubgraphTitle vs Mermaid.SubgraphFill", tc.p.Mermaid.SubgraphTitle, tc.p.Mermaid.SubgraphFill, 4.5},
			} {
				if c.fg.A != 255 || c.bg.A != 255 {
					t.Fatalf("%s: alpha = %d/%d, want opaque text over an opaque surface", c.name, c.fg.A, c.bg.A)
				}
				if got := contrastRatio(c.fg, c.bg); got < c.atLeast {
					t.Errorf("%s = %.2f:1, want at least %.1f:1", c.name, got, c.atLeast)
				}
			}
		})
	}
}

// TestMermaidColorByRoleIndex pins ColorByRoleIndex to the constant order of
// internal/mermaid.ColorRole: 0 RoleNone, then the nineteen roles, then Pie1
// through Pie8. The order is written out here rather than imported, so a
// reorder in either package fails this test instead of painting the wrong role.
func TestMermaidColorByRoleIndex(t *testing.T) {
	for _, tc := range []struct {
		name string
		p    Palette
	}{
		{"light", Light()},
		{"dark", Dark()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			m := tc.p.Mermaid
			want := []style.Color{
				{},               // 0  RoleNone: paints nothing
				m.CanvasBg,       // 1
				m.NodeFill,       // 2
				m.NodeStroke,     // 3
				m.NodeText,       // 4
				m.AccentFill,     // 5
				m.AccentStroke,   // 6
				m.SubgraphFill,   // 7
				m.SubgraphStroke, // 8
				m.SubgraphTitle,  // 9
				m.EdgeStroke,     // 10
				m.EdgeLabelBg,    // 11
				m.EdgeLabelText,  // 12
				m.NoteFill,       // 13
				m.NoteStroke,     // 14
				m.NoteText,       // 15
				m.Lifeline,       // 16
				m.ErrorFill,      // 17
				m.ErrorStroke,    // 18
				m.ErrorText,      // 19
				m.Pie[0],         // 20 RolePie1
				m.Pie[1],         // 21 RolePie2
				m.Pie[2],         // 22 RolePie3
				m.Pie[3],         // 23 RolePie4
				m.Pie[4],         // 24 RolePie5
				m.Pie[5],         // 25 RolePie6
				m.Pie[6],         // 26 RolePie7
				m.Pie[7],         // 27 RolePie8
			}
			if len(want) != 28 {
				t.Fatalf("want list holds %d roles, want 28 (RoleNone plus 27)", len(want))
			}
			for i, w := range want {
				got := m.ColorByRoleIndex(uint8(i))
				if got != w {
					t.Errorf("ColorByRoleIndex(%d) = %v, want %v", i, got, w)
				}
				if i == 0 {
					if got.IsSet() {
						t.Errorf("ColorByRoleIndex(0) = %v, want the zero color: RoleNone paints nothing", got)
					}
					continue
				}
				if !got.IsSet() {
					t.Errorf("ColorByRoleIndex(%d) is not set: every role must paint", i)
				}
			}
			for _, i := range []uint8{28, 29, 99, 255} {
				if got := m.ColorByRoleIndex(i); got.IsSet() {
					t.Errorf("ColorByRoleIndex(%d) = %v, want the zero color past Pie8", i, got)
				}
			}
		})
	}
}

// colorLab is a style.Color as CIELAB, so that a test can measure how far two
// colors look apart instead of only whether they differ.
func colorLab(c style.Color) (l, a, b float64) {
	channel := func(v uint8) float64 {
		s := float64(v) / 255
		if s <= 0.04045 {
			return s / 12.92
		}
		return math.Pow((s+0.055)/1.055, 2.4)
	}
	r, g, bl := channel(c.R), channel(c.G), channel(c.B)
	x := (0.4124*r + 0.3576*g + 0.1805*bl) / 0.95047
	y := 0.2126*r + 0.7152*g + 0.0722*bl
	z := (0.0193*r + 0.1192*g + 0.9505*bl) / 1.08883
	f := func(t float64) float64 {
		if t > 0.008856 {
			return math.Cbrt(t)
		}
		return 7.787*t + 16.0/116.0
	}
	fx, fy, fz := f(x), f(y), f(z)
	return 116*fy - 16, 500 * (fx - fy), 200 * (fy - fz)
}

// deltaE76 is the CIE76 color difference of two colors: below about 20 they
// read as the same color on a diagram legend.
func deltaE76(x, y style.Color) float64 {
	lx, ax, bx := colorLab(x)
	ly, ay, by := colorLab(y)
	return math.Sqrt((lx-ly)*(lx-ly) + (ax-ay)*(ax-ay) + (bx-by)*(bx-by))
}

// TestPieSlicesAreDistinct holds the eight pie-slice colors to their contract:
// no two slices of a chart may read as the same color, so a legend and a chart
// can be matched up at a glance.
func TestPieSlicesAreDistinct(t *testing.T) {
	const minDeltaE = 20.0
	for _, tc := range []struct {
		name string
		p    Palette
	}{
		{"light", Light()},
		{"dark", Dark()},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pie := tc.p.Mermaid.Pie
			for i := 0; i < len(pie); i++ {
				for j := i + 1; j < len(pie); j++ {
					if got := deltaE76(pie[i], pie[j]); got < minDeltaE {
						t.Errorf("pie[%d] and pie[%d] differ by only dE %.1f, want at least %.0f", i, j, got, minDeltaE)
					}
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
