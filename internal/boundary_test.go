package internal_test

import (
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// zeroUIPackages lists packages under internal/ that must remain free of MyGo GUI imports.
var zeroUIPackages = map[string]bool{
	"doc":       true,
	"syntax":    true,
	"typeset":   true,
	"geometry":  true,
	"storage":   true,
	"workspace": true,
	"settings":  true,
	"tex":       true,
	"mermaid":   true,
	"pdf":       true,
	"ai":        true,
	"mcp":       true,
	"table":     true,
}

// allowedMyGoZeroUIImports lists pure Go subpackages of mygo permitted inside [零 UI] packages.
var allowedMyGoZeroUIImports = []string{
	"github.com/egoist/mygo/ui/markdown/parser",
	"github.com/egoist/mygo/ui/syntax",
}

func TestZeroUIPackageImportBoundaries(t *testing.T) {
	fset := token.NewFileSet()
	root := "."
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() || !strings.HasSuffix(d.Name(), ".go") {
			return nil
		}
		rel := filepath.ToSlash(path)
		pkg := strings.Split(rel, "/")[0]
		if !zeroUIPackages[pkg] {
			return nil
		}

		file, err := parser.ParseFile(fset, path, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatalf("parse %s: %v", path, err)
		}
		for _, imp := range file.Imports {
			impPath := strings.Trim(imp.Path.Value, `"`)
			if impPath == "C" {
				t.Errorf("%s: [零 UI] package must not import %q", rel, impPath)
			}
			if impPath == "github.com/egoist/mygo" || strings.HasPrefix(impPath, "github.com/egoist/mygo/") {
				if !slices.Contains(allowedMyGoZeroUIImports, impPath) {
					t.Errorf("%s: [零 UI] package imports disallowed MyGo GUI package %q", rel, impPath)
				}
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk internal/: %v", err)
	}
}
