//go:build lite

package updater

import "testing"

func TestLiteUpdaterSourceIsolation(t *testing.T) {
	builtins := BuiltinUpdateSources()
	if len(builtins) != 1 || builtins[0].ID != SourceIDGitHub {
		t.Fatalf("lite edition must expose only official github source, got %+v", builtins)
	}
	if _, err := SanitizeCustomSources([]UpdateSource{{ID: "c1", Name: "Mirror", BaseURL: "https://mirror.example.com"}}, false); err == nil {
		t.Fatal("lite edition must reject custom third-party update sources")
	}
	if got := ReadStagedUpdate(t.TempDir()); got != nil {
		t.Fatalf("lite edition ReadStagedUpdate must return nil, got %+v", got)
	}
}
