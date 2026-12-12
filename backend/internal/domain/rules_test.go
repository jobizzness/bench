package domain

import (
	"strings"
	"testing"
)

func TestSlug(t *testing.T) {
	for in, want := range map[string]string{"Cash pickup (v2)": "cash-pickup-v2", "Café": "cafe", "!!!": "specialist"} {
		if got := Slug(in); got != want {
			t.Errorf("Slug(%q)=%q want %q", in, got, want)
		}
	}
	long := Slug(strings.Repeat("ab ", 40))
	if len(long) > 48 || strings.HasSuffix(long, "-") {
		t.Errorf("long slug %q", long)
	}
}

func TestLabelUsable(t *testing.T) {
	if LabelUsable("  ") || LabelUsable(strings.Repeat("a", 81)) || !LabelUsable("go") || !LabelUsable(strings.Repeat("a", 80)) {
		t.Fatal("label rules")
	}
}

func TestModelFor(t *testing.T) {
	cases := [][3]string{
		{"reviewer", "google/gemini-2.5-flash", "haiku"},
		{"implementer", "", "sonnet"},
		{"specialist", "claude-opus-5-5", "claude-opus-5-5"},
		{"specialist", "devin-x", "opus"},
		{"nonsense", "", "opus"},
	}
	for _, c := range cases {
		if got := ModelFor(Role(c[0]), c[1]); got != c[2] {
			t.Errorf("ModelFor(%s,%q)=%q want %q", c[0], c[1], got, c[2])
		}
	}
}

func TestUsageLimit(t *testing.T) {
	if !IsUsageLimit("You've hit your session limit") || !IsUsageLimit("You’ve reached your limit") || IsUsageLimit("ok") {
		t.Fatal("usage limit")
	}
}
