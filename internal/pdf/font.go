package pdf

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf16"

	"golang.org/x/image/font/sfnt"
)

// Font auto-discovery. The first readable candidate wins; an explicit
// PDFOptions.FontPath always takes precedence. Missing fonts are never fatal:
// the exporter degrades to PDF Type1 Helvetica.
var bodyFontCandidates = []string{
	// macOS: single-file TrueType with wide CJK + Greek + math coverage.
	"/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
	"/Library/Fonts/Arial Unicode.ttf",
	"/System/Library/Fonts/Supplemental/Arial.ttf",
	"/System/Library/Fonts/Supplemental/Verdana.ttf",
	"/System/Library/Fonts/Supplemental/Times New Roman.ttf",
	// Linux.
	"/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
	"/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
	"/usr/share/fonts/truetype/noto/NotoSansSC-Regular.ttf",
	"/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
	"/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf",
	"/usr/share/fonts/TTF/DejaVuSans.ttf",
	// Windows.
	`C:\Windows\Fonts\arialuni.ttf`,
	`C:\Windows\Fonts\msyh.ttc`,
	`C:\Windows\Fonts\msyh.ttf`,
	`C:\Windows\Fonts\arial.ttf`,
	`C:\Windows\Fonts\segoeui.ttf`,
}

// monoFontCandidates lists monospace faces tried for code blocks.
var monoFontCandidates = []string{
	"/System/Library/Fonts/Supplemental/Courier New.ttf",
	"/System/Library/Fonts/Supplemental/Andale Mono.ttf",
	"/Library/Fonts/Courier New.ttf",
	"/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
	"/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf",
	`C:\Windows\Fonts\consola.ttf`,
	`C:\Windows\Fonts\cour.ttf`,
}

// forceType1Fallback disables system font discovery. Tests flip it to verify
// the Type1 degradation path; production code never touches it.
var forceType1Fallback bool

// ttfTable is one table record of a TrueType font directory.
type ttfTable struct {
	offset uint32
	length uint32
}

// ttfFont is a TrueType (glyf outline) font parsed far enough to measure,
// subset and embed it. cmap lookups go through golang.org/x/image/font/sfnt;
// every other table is read directly so the subsetter can rebuild the file.
type ttfFont struct {
	data   []byte
	base   int
	tables map[string]ttfTable

	unitsPerEm       uint16
	numGlyphs        uint16
	numHMetrics      uint16
	ascender         int16
	descender        int16
	bbox             [4]int16
	loca             []uint32
	indexToLocFormat int16
	glyfOffset       uint32
	glyfLength       uint32
	hmtxOffset       uint32
	hmtxLength       uint32

	face     *sfnt.Font
	scratch  sfnt.Buffer
	nameBase string
}

// fontFormatError marks a font file the engine cannot subset.
type fontFormatError struct{ msg string }

func (e fontFormatError) Error() string { return e.msg }

// errFmt builds a fontFormatError.
func errFmt(format string, args ...any) error {
	return fontFormatError{msg: fmt.Sprintf(format, args...)}
}

// be16 reads a big-endian uint16, tolerating short input.
func be16(b []byte, off int) uint16 {
	if off < 0 || off+2 > len(b) {
		return 0
	}
	return binary.BigEndian.Uint16(b[off : off+2])
}

// be32 reads a big-endian uint32, tolerating short input.
func be32(b []byte, off int) uint32 {
	if off < 0 || off+4 > len(b) {
		return 0
	}
	return binary.BigEndian.Uint32(b[off : off+4])
}

// tagAt reads a 4-byte table tag.
func tagAt(b []byte, off int) string {
	if off < 0 || off+4 > len(b) {
		return ""
	}
	return string(b[off : off+4])
}

// parseTTF parses a .ttf file or the first face of a .ttc collection.
func parseTTF(data []byte) (*ttfFont, error) {
	if len(data) < 12 {
		return nil, errFmt("font file is too short (%d bytes)", len(data))
	}
	base := 0
	isCollection := be32(data, 0) == 0x74746366 // 'ttcf'
	if isCollection {
		numFonts := be32(data, 8)
		if numFonts == 0 || len(data) < 16 {
			return nil, errFmt("empty font collection")
		}
		off := be32(data, 12)
		if int(off)+12 > len(data) {
			return nil, errFmt("collection face offset out of range")
		}
		base = int(off)
	}
	if base+12 > len(data) {
		return nil, errFmt("truncated font directory")
	}
	version := be32(data, base)
	switch version {
	case 0x00010000, 0x74727565: // 'true'
	default:
		return nil, errFmt("unsupported sfnt version 0x%08x (only TrueType glyf fonts are subset)", version)
	}
	numTables := int(be16(data, base+4))
	if numTables <= 0 || base+12+16*numTables > len(data) {
		return nil, errFmt("invalid table count %d", numTables)
	}
	f := &ttfFont{
		data:   data,
		base:   base,
		tables: make(map[string]ttfTable, numTables),
	}
	for i := 0; i < numTables; i++ {
		rec := base + 12 + 16*i
		tag := tagAt(data, rec)
		off := be32(data, rec+8)
		length := be32(data, rec+12)
		if int(off)+int(length) > len(data) {
			return nil, errFmt("table %q out of range", tag)
		}
		f.tables[tag] = ttfTable{offset: off, length: length}
	}
	for _, tag := range []string{"head", "maxp", "hhea", "hmtx", "loca", "glyf"} {
		if _, ok := f.tables[tag]; !ok {
			return nil, errFmt("font lacks the %q table", tag)
		}
	}
	head := f.tables["head"]
	if head.length < 54 {
		return nil, errFmt("head table is truncated")
	}
	headOff := int(head.offset)
	f.unitsPerEm = be16(data, headOff+18)
	if f.unitsPerEm == 0 {
		return nil, errFmt("font unitsPerEm is zero")
	}
	f.bbox = [4]int16{
		int16(be16(data, headOff+36)),
		int16(be16(data, headOff+38)),
		int16(be16(data, headOff+40)),
		int16(be16(data, headOff+42)),
	}
	f.indexToLocFormat = int16(be16(data, headOff+50))
	if f.indexToLocFormat != 0 && f.indexToLocFormat != 1 {
		return nil, errFmt("unsupported indexToLocFormat %d", f.indexToLocFormat)
	}
	maxp := f.tables["maxp"]
	f.numGlyphs = be16(data, int(maxp.offset)+4)
	if f.numGlyphs == 0 {
		return nil, errFmt("font has no glyphs")
	}
	hhea := f.tables["hhea"]
	if hhea.length < 36 {
		return nil, errFmt("hhea table is truncated")
	}
	hheaOff := int(hhea.offset)
	f.ascender = int16(be16(data, hheaOff+4))
	f.descender = int16(be16(data, hheaOff+6))
	f.numHMetrics = be16(data, hheaOff+34)
	if f.numHMetrics == 0 || f.numHMetrics > f.numGlyphs {
		f.numHMetrics = f.numGlyphs
	}
	hmtx := f.tables["hmtx"]
	f.hmtxOffset, f.hmtxLength = hmtx.offset, hmtx.length
	glyf := f.tables["glyf"]
	f.glyfOffset, f.glyfLength = glyf.offset, glyf.length

	locaTable := f.tables["loca"]
	n := int(f.numGlyphs) + 1
	need := n * 2
	if f.indexToLocFormat == 1 {
		need = n * 4
	}
	if int(locaTable.length) < need {
		return nil, errFmt("loca table is too small for %d glyphs", f.numGlyphs)
	}
	f.loca = make([]uint32, n)
	locaOff := int(locaTable.offset)
	if f.indexToLocFormat == 0 {
		for i := 0; i < n; i++ {
			f.loca[i] = uint32(be16(data, locaOff+2*i)) * 2
		}
	} else {
		for i := 0; i < n; i++ {
			f.loca[i] = be32(data, locaOff+4*i)
		}
	}
	for i := 1; i < n; i++ {
		if f.loca[i] < f.loca[i-1] {
			return nil, errFmt("loca table is not monotonic at glyph %d", i)
		}
	}
	if f.loca[n-1] > f.glyfLength {
		return nil, errFmt("loca points past the glyf table")
	}

	sf, err := parseSfnt(data, isCollection)
	if err != nil {
		return nil, err
	}
	f.face = sf
	return f, nil
}

// parseSfnt parses the cmap machine used for rune→glyph lookups.
func parseSfnt(data []byte, collection bool) (*sfnt.Font, error) {
	if collection {
		c, err := sfnt.ParseCollection(data)
		if err != nil {
			return nil, errFmt("parse font collection: %v", err)
		}
		f, err := c.Font(0)
		if err != nil {
			return nil, errFmt("parse collection face 0: %v", err)
		}
		return f, nil
	}
	f, err := sfnt.Parse(data)
	if err != nil {
		return nil, errFmt("parse font: %v", err)
	}
	return f, nil
}

// setDisplayName records the human-facing family label used in FontUsed.
func (f *ttfFont) setDisplayName(path string) {
	base := strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))
	f.nameBase = sanitizePDFName(base)
}

// sanitizePDFName keeps only characters that are safe in a PDF name object.
func sanitizePDFName(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' || r == '_' {
			b.WriteRune(r)
		}
	}
	if b.Len() == 0 {
		return "Subset"
	}
	return b.String()
}

// glyphOf maps one rune to its glyph index, reporting false when the font has
// no glyph for it.
func (f *ttfFont) glyphOf(r rune) (uint16, bool) {
	if f == nil || f.face == nil {
		return 0, false
	}
	gid, err := f.face.GlyphIndex(&f.scratch, r)
	if err != nil || gid == 0 || int(gid) >= int(f.numGlyphs) {
		return 0, false
	}
	return uint16(gid), true
}

// advanceEm returns the horizontal advance of a glyph in em units.
func (f *ttfFont) advanceEm(gid uint16) float32 {
	if f == nil || f.unitsPerEm == 0 {
		return 0
	}
	var raw uint16
	if int(gid) < int(f.numHMetrics) {
		raw = be16(f.data, int(f.hmtxOffset)+4*int(gid))
	} else {
		last := int(f.numHMetrics) - 1
		if last < 0 {
			last = 0
		}
		raw = be16(f.data, int(f.hmtxOffset)+4*last)
	}
	return float32(raw) / float32(f.unitsPerEm)
}

// metricsEm returns the ascent and descent in em units.
func (f *ttfFont) metricsEm() (ascent, descent float32) {
	if f == nil || f.unitsPerEm == 0 {
		return 0.8, 0.2
	}
	asc := float32(f.ascender) / float32(f.unitsPerEm)
	desc := -float32(f.descender) / float32(f.unitsPerEm)
	if !finite(asc) || asc <= 0.2 || asc > 1.6 {
		asc = 0.8
	}
	if !finite(desc) || desc <= 0.02 || desc > 1.0 {
		desc = 0.2
	}
	return asc, desc
}

// glyphData returns the raw glyf bytes of gid.
func (f *ttfFont) glyphData(gid uint16) []byte {
	i := int(gid)
	if i < 0 || i+1 >= len(f.loca) {
		return nil
	}
	start, end := f.loca[i], f.loca[i+1]
	if end <= start {
		return nil
	}
	if int(end) > len(f.data) {
		return nil
	}
	off := int(f.glyfOffset) + int(start)
	length := int(end - start)
	if off+length > len(f.data) {
		return nil
	}
	return f.data[off : off+length]
}

// compositeGlyphComponents appends the component glyph ids of a composite
// glyph. Simple glyphs contribute nothing. It never reads past end.
func compositeGlyphComponents(data []byte) []uint16 {
	if len(data) < 10 {
		return nil
	}
	if int16(be16(data, 0)) >= 0 {
		return nil // simple glyph
	}
	var out []uint16
	off := 10
	for iter := 0; iter < 64; iter++ {
		if off+4 > len(data) {
			break
		}
		flags := be16(data, off)
		child := be16(data, off+2)
		out = append(out, child)
		off += 4
		if flags&0x0001 != 0 { // ARG_1_AND_2_ARE_WORDS
			off += 4
		} else {
			off += 2
		}
		switch {
		case flags&0x0008 != 0: // WE_HAVE_A_SCALE
			off += 2
		case flags&0x0040 != 0: // WE_HAVE_AN_X_AND_Y_SCALE
			off += 4
		case flags&0x0080 != 0: // WE_HAVE_A_TWO_BY_TWO
			off += 8
		}
		if flags&0x0020 == 0 { // MORE_COMPONENTS
			break
		}
	}
	return out
}

// droppedFontTables lists tables a PDF subset never needs: digital signature,
// device/scanline hint metrics, GSUB/GPOS/GDEF shaping (the PDF already carries
// final glyph positions), and vectored bitmap alternatives. Dropping them keeps
// the embedded program well under 150 KB without touching any outline.
var droppedFontTables = map[string]bool{
	"DSIG": true,
	"hdmx": true,
	"LTSH": true,
	"VDMX": true,
	"GSUB": true,
	"GPOS": true,
	"GDEF": true,
	"JSTF": true,
	"BASE": true,
	"kern": true,
	"EBDT": true,
	"EBLC": true,
	"EBSC": true,
	"sbix": true,
	"COLR": true,
	"CPAL": true,
	"SVG ": true,
	"meta": true,
	"PCLT": true,
	"FFTM": true,
}

// subsetTTF rebuilds a valid TrueType file that keeps the original glyph ids
// but zeroes the outline bytes of every glyph the document never used, and
// rewrites loca in long format. Keeping gids stable means cmap, composite
// references, hmtx and the CIDFontType2 /Identity CIDToGIDMap stay valid, so
// no table needs renumbering: a 22 MB CJK font flattens to well under 1 MB.
func (f *ttfFont) subsetTTF(used map[uint16]struct{}) (file []byte, glyphs int, err error) {
	if f == nil {
		return nil, 0, errFmt("nil font")
	}
	keep := make(map[uint16]struct{}, len(used)+16)
	keep[0] = struct{}{}
	for gid := range used {
		if int(gid) < int(f.numGlyphs) {
			keep[gid] = struct{}{}
		}
	}
	// Pull in composite components recursively so referenced glyphs survive.
	queue := make([]uint16, 0, len(keep))
	for gid := range keep {
		queue = append(queue, gid)
	}
	for len(queue) > 0 {
		gid := queue[len(queue)-1]
		queue = queue[:len(queue)-1]
		for _, child := range compositeGlyphComponents(f.glyphData(gid)) {
			if _, ok := keep[child]; ok {
				continue
			}
			if int(child) >= int(f.numGlyphs) {
				continue
			}
			keep[child] = struct{}{}
			queue = append(queue, child)
		}
	}

	n := int(f.numGlyphs)
	newLoca := make([]uint32, n+1)
	var glyf bytes.Buffer
	glyf.Grow(64 << 10)
	for gid := 0; gid < n; gid++ {
		newLoca[gid] = uint32(glyf.Len())
		if _, ok := keep[uint16(gid)]; !ok {
			continue
		}
		data := f.glyphData(uint16(gid))
		if len(data) == 0 {
			continue
		}
		glyf.Write(data)
		for glyf.Len()%4 != 0 {
			glyf.WriteByte(0)
		}
	}
	newLoca[n] = uint32(glyf.Len())

	tables := make(map[string][]byte, len(f.tables))
	names := make([]string, 0, len(f.tables))
	for tag, rec := range f.tables {
		if droppedFontTables[tag] {
			continue
		}
		switch tag {
		case "glyf", "loca":
			continue
		case "head":
			head := make([]byte, int(rec.length))
			copy(head, f.data[rec.offset:rec.offset+rec.length])
			// checkSumAdjustment is recomputed at the end; long loca from here on.
			binary.BigEndian.PutUint32(head[8:12], 0)
			binary.BigEndian.PutUint16(head[50:52], 1)
			tables[tag] = head
			names = append(names, tag)
		default:
			body := make([]byte, int(rec.length))
			copy(body, f.data[rec.offset:rec.offset+rec.length])
			tables[tag] = body
			names = append(names, tag)
		}
	}
	if _, ok := tables["head"]; !ok {
		return nil, 0, errFmt("subset lost the head table")
	}
	tables["glyf"] = glyf.Bytes()
	locaBytes := make([]byte, len(newLoca)*4)
	for i, off := range newLoca {
		binary.BigEndian.PutUint32(locaBytes[i*4:i*4+4], off)
	}
	tables["loca"] = locaBytes
	names = append(names, "glyf", "loca")
	sort.Strings(names)

	numTables := len(names)
	header := make([]byte, 12+16*numTables)
	binary.BigEndian.PutUint32(header[0:4], 0x00010000)
	binary.BigEndian.PutUint16(header[4:6], uint16(numTables))
	// searchRange = 16 * 2^floor(log2(numTables))
	pow2, sel := 1, 0
	for pow2*2 <= numTables {
		pow2 *= 2
		sel++
	}
	binary.BigEndian.PutUint16(header[6:8], uint16(pow2*16))
	binary.BigEndian.PutUint16(header[8:10], uint16(sel))
	binary.BigEndian.PutUint16(header[10:12], uint16(numTables*16-pow2*16))

	out := bytes.NewBuffer(make([]byte, 0, 12+16*numTables+len(glyf.Bytes())+64<<10))
	out.Write(header)
	offset := 12 + 16*numTables
	offsets := make(map[string]int, numTables)
	for _, tag := range names {
		offsets[tag] = offset
		offset += len(tables[tag])
		offset += (4 - offset%4) % 4
	}
	for i, tag := range names {
		rec := 12 + 16*i
		copy(out.Bytes()[rec:rec+4], []byte(tag))
		binary.BigEndian.PutUint32(out.Bytes()[rec+4:rec+8], tableChecksum(tables[tag]))
		binary.BigEndian.PutUint32(out.Bytes()[rec+8:rec+12], uint32(offsets[tag]))
		binary.BigEndian.PutUint32(out.Bytes()[rec+12:rec+16], uint32(len(tables[tag])))
	}
	for _, tag := range names {
		for out.Len() < offsets[tag] {
			out.WriteByte(0)
		}
		out.Write(tables[tag])
		for out.Len()%4 != 0 {
			out.WriteByte(0)
		}
	}
	file = out.Bytes()
	// Whole-font checksum adjustment, as the OpenType spec defines it.
	sum := tableChecksum(file)
	adjust := 0xB1B0AFBA - sum
	if headOff, ok := offsets["head"]; ok && headOff+12 <= len(file) {
		binary.BigEndian.PutUint32(file[headOff+8:headOff+12], adjust)
	}
	return file, len(keep), nil
}

// tableChecksum is the OpenType big-endian uint32 sum of a table body.
func tableChecksum(data []byte) uint32 {
	var sum uint32
	for i := 0; i < len(data); i += 4 {
		var word [4]byte
		copy(word[:], data[i:minInt(i+4, len(data))])
		sum += binary.BigEndian.Uint32(word[:])
	}
	return sum
}

// zlibCompress deflates b at the default level.
func zlibCompress(b []byte) []byte {
	var buf bytes.Buffer
	zw, err := zlib.NewWriterLevel(&buf, zlib.BestCompression)
	if err != nil {
		return b
	}
	if _, err := zw.Write(b); err != nil {
		_ = zw.Close()
		return b
	}
	if err := zw.Close(); err != nil {
		return b
	}
	return buf.Bytes()
}

// min returns the smaller int.
func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

// loadTTF reads and parses a font file.
func loadTTF(path string) (*ttfFont, error) {
	if path == "" {
		return nil, errFmt("no font path")
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil, err
	}
	if info.IsDir() || info.Size() == 0 {
		return nil, errFmt("font path is not a file")
	}
	if info.Size() > 96<<20 {
		return nil, errFmt("font file is unreasonably large")
	}
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	f, err := parseTTF(data)
	if err != nil {
		return nil, err
	}
	f.setDisplayName(path)
	return f, nil
}

// discoverFonts resolves the body and mono faces, recording why discovery fell
// back so ExportResult can explain it.
func discoverFonts(opts PDFOptions) (body, mono *ttfFont, bodyPath, monoPath string, warnings []string) {
	if forceType1Fallback {
		return nil, nil, "", "", []string{"已强制使用 Type1 回退（未嵌入系统字体）"}
	}
	body, bodyPath, warnings = loadFirstFont(opts.FontPath, bodyFontCandidates, "正文字体")
	if body != nil {
		if monoPath = findMonoPath(opts.MonoFontPath, bodyPath); monoPath != "" {
			if f, err := loadTTF(monoPath); err == nil {
				mono = f
			} else {
				warnings = append(warnings, fmt.Sprintf("等宽字体 %s 无法嵌入，复用正文字体", filepath.Base(monoPath)))
			}
		}
		if mono == nil {
			mono = body
		}
	}
	if body == nil {
		warnings = append(warnings, "未找到可嵌入的 TrueType 字体，已回退到 Type1 Helvetica（中文将无法提取）")
	}
	return body, mono, bodyPath, monoPath, warnings
}

// loadFirstFont tries the explicit path first, then the candidate list.
func loadFirstFont(explicit string, candidates []string, label string) (*ttfFont, string, []string) {
	var warnings []string
	if explicit != "" {
		if f, err := loadTTF(explicit); err == nil {
			return f, explicit, warnings
		}
		warnings = append(warnings, fmt.Sprintf("指定的%s无法加载（%s），已自动发现系统字体", label, filepath.Base(explicit)))
	}
	for _, path := range candidates {
		if _, err := os.Stat(path); err != nil {
			continue
		}
		f, err := loadTTF(path)
		if err != nil {
			warnings = append(warnings, fmt.Sprintf("字体 %s 解析失败，已跳过", filepath.Base(path)))
			continue
		}
		return f, path, warnings
	}
	return nil, "", warnings
}

// findMonoPath resolves the monospace face: explicit path, else discovery, and
// never the body face itself.
func findMonoPath(explicit, bodyPath string) string {
	if explicit != "" {
		if _, err := os.Stat(explicit); err == nil {
			return explicit
		}
	}
	for _, path := range monoFontCandidates {
		if path == bodyPath {
			continue
		}
		if _, err := os.Stat(path); err == nil {
			return path
		}
	}
	return ""
}

// textFace is one embeddable font plus the runes the document used.
type textFace struct {
	ttf    *ttfFont
	path   string
	label  string
	used   map[uint16]struct{}
	toUni  map[uint16]rune
	objRef int
	subset []byte
	rawLen int
	count  int
}

// newTextFace wraps a parsed font and starts tracking glyph usage.
func newTextFace(f *ttfFont, path, label string) *textFace {
	if f == nil {
		return nil
	}
	tf := &textFace{
		ttf:   f,
		path:  path,
		label: label,
		used:  make(map[uint16]struct{}, 256),
		toUni: make(map[uint16]rune, 256),
	}
	tf.used[0] = struct{}{}
	return tf
}

// glyphFor resolves and records the glyph of one rune.
func (tf *textFace) glyphFor(r rune) (uint16, bool) {
	if tf == nil {
		return 0, false
	}
	gid, ok := tf.ttf.glyphOf(r)
	if !ok {
		return 0, false
	}
	tf.used[gid] = struct{}{}
	if _, seen := tf.toUni[gid]; !seen {
		tf.toUni[gid] = r
	}
	return gid, true
}

// advanceEm returns the em advance of one rune, falling back to 0.5em for
// glyphs the face lacks so layout stays finite.
func (tf *textFace) advanceEm(r rune) float32 {
	if tf == nil {
		return 0.5
	}
	if r == '\t' {
		return 2.0
	}
	if gid, ok := tf.glyphFor(r); ok {
		return tf.ttf.advanceEm(gid)
	}
	if isWideRunePDF(r) {
		return 1.0
	}
	return 0.5
}

// type1AdvanceEm approximates the classic Helvetica advance table closely
// enough to lay out text when no TrueType font is available.
func type1AdvanceEm(r rune) float32 {
	switch r {
	case '\t':
		return 2.0
	case ' ':
		return 0.278
	}
	if r < 0x20 {
		return 0
	}
	if r < 0x80 {
		switch {
		case strings.ContainsRune("ilj!|.,;:'`", r):
			return 0.278
		case strings.ContainsRune("ftr()[]{}-/\\", r):
			return 0.333
		case strings.ContainsRune("mwMW@", r):
			return 0.833
		case r >= 'A' && r <= 'Z':
			return 0.667
		case r >= 'a' && r <= 'z':
			return 0.5
		case r >= '0' && r <= '9':
			return 0.556
		}
		return 0.556
	}
	if isWideRunePDF(r) {
		return 1.0
	}
	return 0.556
}

// isWideRunePDF reports East-Asian wide characters without extra dependencies.
func isWideRunePDF(r rune) bool {
	switch {
	case r >= 0x1100 && r <= 0x115F,
		r >= 0x2E80 && r <= 0x303E,
		r >= 0x3041 && r <= 0x33FF,
		r >= 0x3400 && r <= 0x4DBF,
		r >= 0x4E00 && r <= 0x9FFF,
		r >= 0xA000 && r <= 0xA4CF,
		r >= 0xAC00 && r <= 0xD7A3,
		r >= 0xF900 && r <= 0xFAFF,
		r >= 0xFE30 && r <= 0xFE4F,
		r >= 0xFF00 && r <= 0xFF60,
		r >= 0xFFE0 && r <= 0xFFE6,
		r >= 0x1F300 && r <= 0x1FAFF,
		r >= 0x20000 && r <= 0x3FFFD:
		return true
	}
	return false
}

// encodeIfPossible maps text to a Type0 <GID...> hex string. Runes the face
// lacks are replaced by '?' so the emitted string always has one glyph per
// rune and stays selectable.
func (tf *textFace) encodeIfPossible(text string) (string, bool) {
	if tf == nil || text == "" {
		return "", false
	}
	fallbackGID, haveFallback := tf.ttf.glyphOf('?')
	var b strings.Builder
	b.Grow(len(text) * 4)
	for _, r := range text {
		if r == '\n' || r == '\r' {
			continue
		}
		gid, ok := tf.glyphFor(r)
		if !ok {
			if haveFallback {
				gid = fallbackGID
				tf.used[gid] = struct{}{}
			} else {
				continue
			}
		}
		fmt.Fprintf(&b, "%04X", gid)
	}
	return b.String(), true
}

// toUnicodeCMap builds the /ToUnicode CMap stream mapping every emitted CID to
// its UTF-16BE code point, so the text is searchable and copyable.
func (tf *textFace) toUnicodeCMap() []byte {
	type pair struct {
		gid uint16
		r   rune
	}
	pairs := make([]pair, 0, len(tf.toUni))
	for gid, r := range tf.toUni {
		if r == 0 || r == '\n' || r == '\r' {
			continue
		}
		pairs = append(pairs, pair{gid: gid, r: r})
	}
	sort.Slice(pairs, func(i, j int) bool { return pairs[i].gid < pairs[j].gid })

	var b strings.Builder
	b.WriteString("/CIDInit /ProcSet findresource begin\n")
	b.WriteString("12 dict begin\nbegincmap\n")
	b.WriteString("/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n")
	b.WriteString("/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n")
	b.WriteString("1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n")
	const chunk = 100
	for start := 0; start < len(pairs); start += chunk {
		end := minInt(start+chunk, len(pairs))
		fmt.Fprintf(&b, "%d beginbfchar\n", end-start)
		for _, p := range pairs[start:end] {
			units := utf16.Encode([]rune{p.r})
			var hex strings.Builder
			for _, u := range units {
				fmt.Fprintf(&hex, "%04X", u)
			}
			fmt.Fprintf(&b, "<%04X> <%s>\n", p.gid, hex.String())
		}
		b.WriteString("endbfchar\n")
	}
	b.WriteString("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n")
	return []byte(b.String())
}

// pdfWidths renders the /W array for the used CIDs, in 1000-em units.
func (tf *textFace) pdfWidths() string {
	gids := make([]int, 0, len(tf.used))
	for gid := range tf.used {
		if int(gid) < int(tf.ttf.numGlyphs) {
			gids = append(gids, int(gid))
		}
	}
	sort.Ints(gids)
	var b strings.Builder
	b.WriteByte('[')
	for _, gid := range gids {
		w := float32(tf.ttf.advanceEm(uint16(gid))) * 1000
		if !finite(w) || w < 0 {
			w = 0
		}
		fmt.Fprintf(&b, " %d [%s]", gid, fnum(w))
	}
	b.WriteByte(']')
	return b.String()
}

// pdfFontBBox converts the head bounding box into 1000-em units.
func (tf *textFace) pdfFontBBox() string {
	upem := float32(tf.ttf.unitsPerEm)
	conv := func(v int16) string {
		w := float32(v) * 1000 / upem
		if !finite(w) {
			w = 0
		}
		return fnum(w)
	}
	return "[" + conv(tf.ttf.bbox[0]) + " " + conv(tf.ttf.bbox[1]) + " " +
		conv(tf.ttf.bbox[2]) + " " + conv(tf.ttf.bbox[3]) + "]"
}

// prepareSubset subsets and compresses the face exactly once.
func (tf *textFace) prepareSubset() error {
	if tf == nil || tf.rawLen > 0 {
		return nil
	}
	subset, count, err := tf.ttf.subsetTTF(tf.used)
	if err != nil {
		return err
	}
	tf.rawLen = len(subset)
	tf.subset = subset
	tf.count = count
	return nil
}

// familyLabel is the human-readable FontUsed label of the face.
func (tf *textFace) familyLabel() string {
	name := filepath.Base(tf.path)
	if name == "" || name == "." {
		name = tf.label
	}
	return fmt.Sprintf("%s (subset %d glyphs)", name, tf.count)
}
