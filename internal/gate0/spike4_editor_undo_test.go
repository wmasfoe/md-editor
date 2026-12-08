package gate0

import (
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"github.com/egoist/mygo/style"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/editor"
)

// --- Candidate 1: External Session owning bytes + Transaction stack, synced to editor.Buffer via EditRemote ---

type c1Tx struct {
	before string
	after  string
	origin string
}

type c1Session struct {
	text string
	undo []c1Tx
	redo []c1Tx
	buf  *editor.Buffer
}

func newC1Session(initial string) *c1Session {
	return &c1Session{
		text: initial,
		buf:  editor.NewBuffer(initial),
	}
}

func (s *c1Session) Apply(from, to int, repl, origin string) {
	before := s.text
	after := before[:from] + repl + before[to:]
	s.text = after
	s.undo = append(s.undo, c1Tx{before: before, after: after, origin: origin})
	s.redo = nil
	s.buf.EditRemote(editor.Edit{Start: from, End: to, Text: repl})
}

func (s *c1Session) CanUndo() bool { return len(s.undo) > 0 }
func (s *c1Session) CanRedo() bool { return len(s.redo) > 0 }

func (s *c1Session) Undo() bool {
	if len(s.undo) == 0 {
		return false
	}
	tx := s.undo[len(s.undo)-1]
	s.undo = s.undo[:len(s.undo)-1]
	s.redo = append(s.redo, tx)
	s.syncBuf(tx.before)
	s.text = tx.before
	return true
}

func (s *c1Session) Redo() bool {
	if len(s.redo) == 0 {
		return false
	}
	tx := s.redo[len(s.redo)-1]
	s.redo = s.redo[:len(s.redo)-1]
	s.undo = append(s.undo, tx)
	s.syncBuf(tx.after)
	s.text = tx.after
	return true
}

func (s *c1Session) syncBuf(target string) {
	cur := s.buf.String()
	if cur == target {
		return
	}
	s.buf.EditRemote(editor.Edit{Start: 0, End: len(cur), Text: target})
}

// ReconcileBufferMutation captures edits that bypassed OnInput (e.g. non-selection IME ReplaceText).
func (s *c1Session) ReconcileBufferMutation(origin string) bool {
	cur := s.buf.String()
	if cur == s.text {
		return false
	}
	// Roll back editor.Buffer's own local undo step if any, and record in Session.
	for s.buf.CanUndo() {
		s.buf.Undo()
	}
	if s.buf.String() != cur {
		s.buf.EditRemote(editor.Edit{Start: 0, End: s.buf.Len(), Text: cur})
	}
	s.undo = append(s.undo, c1Tx{before: s.text, after: cur, origin: origin})
	s.redo = nil
	s.text = cur
	return true
}

// --- Candidate 2: internal/doc directly wrapping ui/editor.Buffer ---

type c2BufferDoc struct {
	buf *editor.Buffer
}

func newC2BufferDoc(initial string) *c2BufferDoc {
	return &c2BufferDoc{buf: editor.NewBuffer(initial)}
}

func TestSpike4HeadlessEditorAndMenuConsistency(t *testing.T) {
	// 1. Verify headless CGO_ENABLED=0 unit test can import ui/editor without AppKit init panic.
	b := editor.NewBuffer("hello\r\nworld\n")
	if b.LineCount() != 3 || !b.MixedLineEndings() {
		t.Fatalf("unexpected Buffer state: lines=%d mixed=%v", b.LineCount(), b.MixedLineEndings())
	}

	// 2. Candidate 1: External Session + editor.View in ui.Tester
	c1 := newC1Session("hello")
	c1.Apply(5, 5, " world", "OriginIMECommit") // WYSIWYG edit before switching to source mode

	onInputSeen := []string{}
	st1 := &editor.State{
		Buffer: c1.buf,
		OnInput: func(ev editor.InputEvent) bool {
			if ev.Kind == editor.InputCommand {
				onInputSeen = append(onInputSeen, ev.Text)
				switch ev.Text {
				case "undo":
					return c1.Undo()
				case "redo":
					return c1.Redo()
				}
			}
			if ev.Kind == editor.InputKeyDown && ev.Mods&^ui.Shift == ui.Cmd && ev.Key == ui.KeyZ {
				if ev.Mods&ui.Shift != 0 {
					return c1.Redo()
				}
				return c1.Undo()
			}
			if ev.Kind == editor.InputText {
				onInputSeen = append(onInputSeen, "text:"+ev.Text)
			}
			return false
		},
	}

	tt1 := ui.NewTester(func() {
		ui.Effect(func() {
			_ = st1.Version()
			c1.ReconcileBufferMutation("OriginSourceMode")
		})
		editor.View(st1).Style(style.Of(style.Width(400), style.Height(200))).Label("C1 Source")
	}, 500, 300)
	defer tt1.Close()

	if err := tt1.Focus("C1 Source"); err != nil {
		t.Fatalf("Focus C1 Source: %v", err)
	}

	// Verify Candidate 1 state divergence between Session.CanUndo() and editor.Buffer.CanUndo():
	// Because WYSIWYG edits sync into editor.Buffer via EditRemote (which does not push to b.undo),
	// c1.buf.CanUndo() is false while c1.CanUndo() is true.
	// Per ui/editor/input.go:113-115 and internal/darwin/surface.go:1580, macOS RoleUndo queries
	// Command("undo", false) -> ed.buf().CanUndo() without calling OnInput.
	// Therefore Candidate 1 must NOT use RoleUndo/RoleRedo, and must drive custom host MenuItems from Session.CanUndo().
	t.Logf("Candidate 1: Session.CanUndo()=%v vs Buffer.CanUndo()=%v (RoleUndo divergence confirmed=%v)",
		c1.CanUndo(), c1.buf.CanUndo(), c1.CanUndo() != c1.buf.CanUndo())
	if !c1.CanUndo() || c1.buf.CanUndo() {
		t.Fatalf("expected Session.CanUndo()=true and Buffer.CanUndo()=false")
	}

	// Execution via SurfaceCommand("undo") and Cmd+Z both go through OnInput -> Session.Undo/Redo:
	if !tt1.Command("undo") || c1.text != "hello" || c1.buf.String() != "hello" {
		t.Fatalf("Candidate 1 tt1.Command(undo) failed: session=%q buf=%q", c1.text, c1.buf.String())
	}
	if !tt1.Command("redo") || c1.text != "hello world" || c1.buf.String() != "hello world" {
		t.Fatalf("Candidate 1 tt1.Command(redo) failed: session=%q buf=%q", c1.text, c1.buf.String())
	}

	client1 := tt1.TextInputState().Client
	if client1 == nil {
		t.Fatal("Candidate 1 TextInputState().Client is nil")
	}

	// Cmd+Z via OnInput works for execution even though Command("undo", false) returned false.
	tt1.Key(ui.Cmd, ui.KeyZ)
	if c1.text != "hello" || c1.buf.String() != "hello" {
		t.Fatalf("Candidate 1 Cmd+Z via OnInput failed: session=%q buf=%q", c1.text, c1.buf.String())
	}
	tt1.Key(ui.Cmd|ui.Shift, ui.KeyZ)
	if c1.text != "hello world" || c1.buf.String() != "hello world" {
		t.Fatalf("Candidate 1 Cmd+Shift+Z via OnInput failed: session=%q buf=%q", c1.text, c1.buf.String())
	}

	// Non-selection IME ReplaceText (e.g. macOS press-and-hold accent replacing char 4..5 'o' -> 'ó' while caret is at 11):
	onInputSeen = nil
	client1.ReplaceText(&ui.TextInputRange{Start: 4, End: 5}, "ó")
	tt1.Frame() // ui.Effect watching st1.Version() automatically reconciles it into Session!
	t.Logf("Candidate 1 non-selection ReplaceText + st.Version() Effect: buf=%q session=%q onInputSeen=%v bufCanUndo=%v",
		c1.buf.String(), c1.text, onInputSeen, c1.buf.CanUndo())
	if len(onInputSeen) != 0 {
		t.Fatalf("expected non-selection ReplaceText to bypass OnInput, got %v", onInputSeen)
	}
	if c1.text != "helló world" || c1.buf.CanUndo() {
		t.Fatalf("automatic st.Version() reconcile failed: session=%q bufCanUndo=%v", c1.text, c1.buf.CanUndo())
	}

	// 3. Candidate 2: Buffer-backed doc + editor.View in ui.Tester
	c2 := newC2BufferDoc("hello")
	c2.buf.Edit(editor.Edit{Start: 5, End: 5, Text: " world"}) // WYSIWYG edit

	st2 := &editor.State{Buffer: c2.buf}
	tt2 := ui.NewTester(func() {
		editor.View(st2).Style(style.Of(style.Width(400), style.Height(200))).Label("C2 Source")
	}, 500, 300)
	defer tt2.Close()

	if err := tt2.Focus("C2 Source"); err != nil {
		t.Fatalf("Focus C2 Source: %v", err)
	}
	if !c2.buf.CanUndo() {
		t.Fatal("Candidate 2: expected Buffer.CanUndo() == true")
	}
	client2 := tt2.TextInputState().Client
	// Non-selection ReplaceText goes directly into c2.buf undo stack:
	client2.ReplaceText(&ui.TextInputRange{Start: 4, End: 5}, "ó")
	if c2.buf.String() != "helló world" {
		t.Fatalf("Candidate 2 ReplaceText failed: %q", c2.buf.String())
	}
	if !tt2.Command("undo") || c2.buf.String() != "hello world" {
		t.Fatalf("Candidate 2 Command(undo) #1 = %q", c2.buf.String())
	}
	if !tt2.Command("undo") || c2.buf.String() != "hello" {
		t.Fatalf("Candidate 2 Command(undo) #2 = %q", c2.buf.String())
	}
	if !c2.buf.CanRedo() || !tt2.Command("redo") || c2.buf.String() != "hello world" {
		t.Fatalf("Candidate 2 Redo failed: %q", c2.buf.String())
	}
	t.Logf("Candidate 2: Buffer.CanUndo/CanRedo consistent with RoleUndo, non-selection ReplaceText & 2-step Undo/Redo passed")
}

func TestSpike4BinarySizeAndBuildTimeComparison(t *testing.T) {
	tmp := t.TempDir()
	// Run builds inside the module by creating temporary packages? Better: use a small module-external or in-temp?
	// No: to resolve github.com/egoist/mygo from local go.sum without network, build tiny test commands inside a subpackage or temp go file referencing current module's go.mod!
	// We use the current repo's go.mod by writing temporary main packages only during the test inside t.TempDir? Wait: t.TempDir is outside repo root, so go build won't find repo's go.mod unless -C or replace!
	// Even cleaner: write to a temporary go.mod in t.TempDir with `replace github.com/egoist/mygo => <gomodcache>`? No, just create two temp packages inside `internal/gate0/_bintest`? No, better not dirty workspace; use `go.mod` in t.TempDir copying go.mod + go.sum!
	wd, err := os.Getwd()
	if err != nil {
		t.Fatal(err)
	}
	repoRoot := filepath.Clean(filepath.Join(wd, "..", ".."))
	goMod, err := os.ReadFile(filepath.Join(repoRoot, "go.mod"))
	if err != nil {
		t.Fatal(err)
	}
	goSum, err := os.ReadFile(filepath.Join(repoRoot, "go.sum"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tmp, "go.mod"), goMod, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(tmp, "go.sum"), goSum, 0o644); err != nil {
		t.Fatal(err)
	}

	variants := []struct {
		name string
		code string
	}{
		{
			name: "zero_ui_parser_only",
			code: `package main
import (
	"fmt"
	"github.com/egoist/mygo/ui/markdown/parser"
	"github.com/egoist/mygo/ui/syntax"
)
func main() {
	d := parser.Parse("# hello **world**")
	l := syntax.LanguageNamed("go")
	toks, _ := l.Tokenizer.Tokenize("func f(){}", 0, nil)
	fmt.Println(d.Len(), len(toks))
}
`,
		},
		{
			name: "zero_ui_plus_editor_buffer",
			code: `package main
import (
	"fmt"
	"github.com/egoist/mygo/ui/editor"
	"github.com/egoist/mygo/ui/markdown/parser"
	"github.com/egoist/mygo/ui/syntax"
)
func main() {
	d := parser.Parse("# hello **world**")
	l := syntax.LanguageNamed("go")
	toks, _ := l.Tokenizer.Tokenize("func f(){}", 0, nil)
	b := editor.NewBuffer("# hello **world**")
	fmt.Println(d.Len(), b.Len(), len(toks))
}
`,
		},
		{
			name: "ui_only_window_shell",
			code: `package main
import (
	"fmt"
	"github.com/egoist/mygo/ui"
)
func main() {
	tt := ui.NewTester(func() { ui.Text("hi") }, 100, 100)
	fmt.Println(tt.Stats().Frames)
	tt.Close()
}
`,
		},
		{
			name: "ui_plus_editor",
			code: `package main
import (
	"fmt"
	"github.com/egoist/mygo/ui"
	"github.com/egoist/mygo/ui/editor"
)
func main() {
	st := &editor.State{Buffer: editor.NewBuffer("hi")}
	tt := ui.NewTester(func() { editor.View(st) }, 100, 100)
	fmt.Println(tt.Stats().Frames)
	tt.Close()
}
`,
		},
	}

	sizes := make(map[string]int64)
	times := make(map[string]time.Duration)

	for _, v := range variants {
		dir := filepath.Join(tmp, v.name)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "main.go"), []byte(v.code), 0o644); err != nil {
			t.Fatal(err)
		}
		outBin := filepath.Join(tmp, v.name+".bin")
		// Cold-package compile check using a fresh GOCACHE per variant so compile time reflects real graph cost.
		pkgCache := filepath.Join(tmp, "gocache-"+v.name)
		cmd := exec.Command("go", "build", "-o", outBin, "./"+v.name)
		cmd.Dir = tmp
		cmd.Env = append(os.Environ(), "CGO_ENABLED=0", "GOCACHE="+pkgCache)
		t0 := time.Now()
		out, err := cmd.CombinedOutput()
		dt := time.Since(t0)
		if err != nil {
			t.Fatalf("build %s failed: %v\n%s", v.name, err, string(out))
		}
		fi, err := os.Stat(outBin)
		if err != nil {
			t.Fatal(err)
		}
		sizes[v.name] = fi.Size()
		times[v.name] = dt
		t.Logf("%-28s: size=%10d bytes (%.2f MB) | cold_build=%s",
			v.name, fi.Size(), float64(fi.Size())/(1024*1024), dt.Round(time.Millisecond))
	}

	deltaZeroToEditor := sizes["zero_ui_plus_editor_buffer"] - sizes["zero_ui_parser_only"]
	deltaUIToEditor := sizes["ui_plus_editor"] - sizes["ui_only_window_shell"]
	t.Logf("Binary size delta (zero-UI -> +ui/editor): +%d bytes (+%.2f MB)",
		deltaZeroToEditor, float64(deltaZeroToEditor)/(1024*1024))
	t.Logf("Binary size delta (ui -> ui+ui/editor):   +%d bytes (+%.2f MB)",
		deltaUIToEditor, float64(deltaUIToEditor)/(1024*1024))
	t.Logf("Compile time delta (zero-UI -> +ui/editor): +%s",
		(times["zero_ui_plus_editor_buffer"] - times["zero_ui_parser_only"]).Round(time.Millisecond))
}
