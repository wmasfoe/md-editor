package typeset

import (
	"reflect"
	"testing"
	"unicode/utf8"

	"github.com/wmasfoe/md-editor/internal/syntax"
)

func FuzzProjector(f *testing.F) {
	seeds := []string{
		"",
		"\n",
		"# 标题 ==高亮==\n\n> [!NOTE]\n> body\n> \n\n",
		"你好 **“简单”** 和 [文档](文件「甲」.md) 🎉\n",
		"- [ ] \n- [x] done\n\n```rust\nlet x = 1;\n```\n",
		"hello \\*world\\* &amp; &lt; `code\ncont`\n",
	}
	for _, s := range seeds {
		f.Add(s, 0, 0, "x")
	}

	f.Fuzz(func(t *testing.T, src string, rawStart, rawDel int, insert string) {
		if !utf8.ValidString(src) || !utf8.ValidString(insert) {
			return
		}
		if len(src) > 8192 {
			return
		}

		doc := syntax.New()
		doc.Set(src)
		proj := NewProjector()
		blocks := proj.Set(doc)
		for i := range blocks {
			vb := &blocks[i]
			if err := vb.Inline.Validate(src[vb.SrcStart:vb.SrcEnd]); err != nil {
				t.Fatalf("Set block %d Validate error: %v", i, err)
			}
		}

		// Apply a valid UTF-8 boundary edit and compare incremental Update vs full Set.
		bounds := runeByteBoundaries(src)
		si := 0
		if len(bounds) > 0 {
			if rawStart < 0 {
				rawStart = -rawStart
			}
			si = rawStart % len(bounds)
		}
		ei := si
		if si < len(bounds)-1 {
			if rawDel < 0 {
				rawDel = -rawDel
			}
			ei = si + (rawDel % (len(bounds) - si))
		}
		start, end := bounds[si], bounds[ei]

		doc.Edit(start, end, insert)
		inc := proj.Update(doc, start, end, len(insert))

		fresh := syntax.New()
		fresh.Set(doc.Source())
		full := NewProjector().Set(fresh)

		if !reflect.DeepEqual(inc, full) {
			t.Fatalf("Fuzz incremental Update != full Set for edit [%d,%d)->%q", start, end, insert)
		}
		newSrc := doc.Source()
		for i := range inc {
			vb := &inc[i]
			if err := vb.Inline.Validate(newSrc[vb.SrcStart:vb.SrcEnd]); err != nil {
				t.Fatalf("Update block %d Validate error: %v", i, err)
			}
		}
	})
}
