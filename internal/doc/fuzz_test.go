package doc

import (
	"bytes"
	"strings"
	"testing"
	"unicode/utf8"
)

func FuzzBufferEOLRoundTrip(f *testing.F) {
	seeds := [][]byte{
		{},
		[]byte("\n"),
		[]byte("\r\n"),
		[]byte("\r"),
		[]byte("\r\n\n\r"),
		[]byte("no-eol"),
		[]byte("\xEF\xBB\xBF# 标题😀\r\n第二行\n第三行\r"),
		[]byte("a\nb\rc\r\nd\n"),
	}
	for _, s := range seeds {
		f.Add(s)
	}

	f.Fuzz(func(t *testing.T, raw []byte) {
		b := NewBufferFromDisk(raw)
		assertLineInvariants(t, b)

		got := b.SerializeToDisk()
		if !bytes.Equal(got, raw) {
			t.Fatalf("round-trip mismatch:\nraw=%x\ngot=%x", raw, got)
		}
		if b.LineCount() != 1+strings.Count(b.Text(), "\n") {
			t.Fatalf("LineCount=%d mismatch with newline count in %q", b.LineCount(), b.Text())
		}
		// Check OffsetToLineCol round-trip consistency at boundaries
		for _, off := range []int{0, b.Len() / 2, b.Len()} {
			line, col := b.OffsetToLineCol(off)
			start, end := b.LineRange(line)
			if start+col != off || off > end {
				t.Fatalf("OffsetToLineCol(%d) -> (%d,%d), LineRange=%d..%d", off, line, col, start, end)
			}
		}
	})
}

func FuzzSessionReconcile(f *testing.F) {
	f.Add("😀", "😁")
	f.Add("😀", "🚀")
	f.Add("你好世界", "你号世界")
	f.Add("a\r\nb", "a\nb")
	f.Add("", "中文😀\r\n第二行")
	f.Add("prefix😀middle🚀suffix", "prefix😁middle🎉suffix")

	f.Fuzz(func(t *testing.T, rawOrig string, rawTarget string) {
		orig := strings.ToValidUTF8(rawOrig, "\uFFFD")
		target := strings.ToValidUTF8(rawTarget, "\uFFFD")

		s := NewSession([]byte(orig))
		origNorm := s.Text()
		targetNorm := NormalizeLineEndings(target)

		tx, changed, err := s.ReconcileSourceText(target, Selection{Anchor: len(targetNorm), Head: len(targetNorm)}, OriginSourceMode)
		if err != nil {
			t.Fatalf("ReconcileSourceText(%q -> %q) unexpected err: %v", orig, target, err)
		}
		if origNorm == targetNorm {
			if changed {
				t.Fatalf("expected changed=false when normalized texts match")
			}
			return
		}
		if !changed {
			t.Fatalf("expected changed=true when normalized texts differ")
		}
		if s.Text() != targetNorm || !utf8.ValidString(s.Text()) {
			t.Fatalf("post-reconcile text=%q, want=%q", s.Text(), targetNorm)
		}
		for _, e := range tx.Edits {
			if !utf8.ValidString(e.Text) {
				t.Fatalf("edit split UTF-8 rune: %x", e.Text)
			}
		}
		for _, inv := range tx.Inverse {
			if !utf8.ValidString(inv.Text) {
				t.Fatalf("inverse split UTF-8 rune: %x", inv.Text)
			}
		}

		if _, ok := s.Undo(); !ok || s.Text() != origNorm {
			t.Fatalf("Undo did not restore origNorm")
		}
		if _, ok := s.Redo(); !ok || s.Text() != targetNorm {
			t.Fatalf("Redo did not restore targetNorm")
		}
	})
}
