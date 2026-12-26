package obs

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// TestNoBareGoStatements 防止 internal/ 与 cmd/ 中新增绕过 obs.Go / obs.GoCritical 的裸 go 语句。
func TestNoBareGoStatements(t *testing.T) {
	repoRoot := filepath.Join("..", "..")
	roots := []string{
		filepath.Join(repoRoot, "internal"),
		filepath.Join(repoRoot, "cmd"),
	}

	var violations []string
	for _, root := range roots {
		if _, err := os.Stat(root); err != nil {
			t.Fatalf("无法访问目录 %s: %v", root, err)
		}
		err := filepath.WalkDir(root, func(path string, d fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if d.IsDir() {
				return nil
			}
			if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
				return nil
			}
			if strings.HasSuffix(filepath.ToSlash(filepath.Clean(path)), "internal/obs/go.go") {
				return nil
			}
			fset := token.NewFileSet()
			file, err := parser.ParseFile(fset, path, nil, parser.SkipObjectResolution)
			if err != nil {
				return fmt.Errorf("解析 %s 失败: %w", path, err)
			}
			ast.Inspect(file, func(n ast.Node) bool {
				if _, ok := n.(*ast.GoStmt); ok {
					violations = append(violations, fmt.Sprintf("%s:%d", filepath.ToSlash(path), fset.Position(n.Pos()).Line))
				}
				return true
			})
			return nil
		})
		if err != nil {
			t.Fatalf("遍历 %s 失败: %v", root, err)
		}
	}

	if len(violations) > 0 {
		t.Fatalf("发现裸 go 语句，请改用 obs.Go 或 obs.GoCritical：\n%s", strings.Join(violations, "\n"))
	}
}