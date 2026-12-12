package domain

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf16"

	"golang.org/x/text/unicode/norm"
)

// LabelMax is the longest a label may be (src/shared/slug.ts).
const LabelMax = 80

// LabelUsable reports whether a label can name something: not empty once
// trimmed, and no longer than LabelMax. Length is counted in UTF-16 units, as
// in Node, so both daemons agree on the same label.
func LabelUsable(label string) bool {
	n := len(utf16.Encode([]rune(strings.TrimSpace(label))))
	return n > 0 && n <= LabelMax
}

var nonSlug = regexp.MustCompile(`[^a-z0-9]+`)

// Slug turns a label into something git can hold in a branch name.
func Slug(label string) string {
	var folded strings.Builder
	for _, r := range norm.NFKD.String(label) {
		if !unicode.Is(unicode.Mn, r) {
			folded.WriteRune(r)
		}
	}
	s := nonSlug.ReplaceAllString(strings.ToLower(folded.String()), "-")
	s = strings.Trim(s, "-")
	if len(s) > 48 {
		s = s[:48]
	}
	s = strings.Trim(s, "-")
	if s == "" {
		return "specialist"
	}
	return s
}

// IsClaudeModel reports whether m is something the claude CLI runs directly.
func IsClaudeModel(m string) bool {
	if strings.Contains(m, "/") {
		return false
	}
	switch m {
	case "opus", "sonnet", "haiku", "fable":
		return true
	}
	return strings.HasPrefix(m, "claude-")
}

var directModel = map[Role]string{
	RoleSpecialist: "opus", RolePlanner: "opus", RoleAssessor: "opus",
	RoleImplementer: "sonnet",
	RoleReviewer:    "haiku", RoleResearcher: "haiku",
}

// ModelFor picks the model a tab of this role starts on: the asked-for one if
// it is a direct Claude model, else the role's own.
func ModelFor(role Role, asked string) string {
	if IsClaudeModel(asked) {
		return asked
	}
	return directModel[AsRole(string(role))]
}

var usageLimit = regexp.MustCompile(`(?i)(?:rate.?limit|usage.?limit|quota|credit balance|billing|overloaded_error|429|you['’]ve (?:hit|reached) your|out of (?:extra )?usage)`)

// IsUsageLimit reports whether text says a credential has run out
// (src/daemon/anthropic-key.ts).
func IsUsageLimit(text string) bool { return usageLimit.MatchString(text) }
