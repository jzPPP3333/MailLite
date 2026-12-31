package server

import (
	"os"
	"regexp"
	"strings"
	"testing"
)

func TestOTPBaselineE2E(t *testing.T) {
	data, err := os.ReadFile("../../docs/otp-baseline.md")
	if err != nil {
		t.Fatal(err)
	}
	doc := string(data)
	// The baseline is platform-specific. Require a measured run and all
	// benchmark fields, without imposing a cross-platform timing limit.
	row := regexp.MustCompile(`(?m)^BenchmarkExtractWithHints(-[0-9]+)?[ \t]+[1-9][0-9]*[ \t]+[1-9][0-9]*(\.[0-9]+)? ns/op[ \t]+[0-9]+ B/op[ \t]+[0-9]+ allocs/op[ \t]*\r?$`)
	if !row.MatchString(otpBaselineSection(doc, "BenchmarkExtractWithHints")) {
		t.Error("missing BenchmarkExtractWithHints measurements (iterations, ns/op, B/op, allocs/op)")
	}
	if !hasOTPFuzzBaseline(doc) {
		t.Error("FuzzExtractWithHints baseline must specify 60 seconds without panic")
	}
}

// Only a level-two heading starts a baseline. Stop at the next heading so
// an unrelated subsection cannot supply evidence for the current check.
func otpBaselineSection(doc, name string) string {
	heading := regexp.MustCompile(`^ {0,3}#{1,6}([ \t]|$)`)
	var section strings.Builder
	found := false
	for line := range strings.Lines(doc) {
		if heading.MatchString(line) {
			if found {
				break
			}
			found = strings.TrimSpace(line) == "## "+name
		} else if found {
			section.WriteString(line)
		}
	}
	return section.String()
}

func hasOTPFuzzBaseline(doc string) bool {
	duration := regexp.MustCompile(`\b60\s*(s\b|秒)`)
	noPanic := regexp.MustCompile(`(?i)(无|零|\bno|\b0)\s*panic\b`)
	for line := range strings.Lines(otpBaselineSection(doc, "FuzzExtractWithHints")) {
		if duration.MatchString(line) && noPanic.MatchString(line) {
			return true
		}
	}
	return false
}

func TestOTPFuzzBaselineScope(t *testing.T) {
	if !hasOTPFuzzBaseline("## FuzzExtractWithHints\n60s no panic\n## Other") {
		t.Fatal("rejected the level-two fuzz baseline")
	}
	for _, doc := range []string{
		"See FuzzExtractWithHints\n60s no panic",
		"# FuzzExtractWithHints\n60s no panic",
		"### FuzzExtractWithHints\n60s no panic",
		"    ## FuzzExtractWithHints\n60s no panic",
		"## FuzzExtractWithHints\n### Other\n60s no panic",
		"## FuzzExtractWithHints\n60s\n## Other\n60s no panic",
		"## FuzzExtractWithHints\n60s\n10s no panic",
		"## FuzzExtractWithHints\n60s 10 panics",
	} {
		if hasOTPFuzzBaseline(doc) {
			t.Errorf("accepted unrelated fuzz evidence in %q", doc)
		}
	}
}
