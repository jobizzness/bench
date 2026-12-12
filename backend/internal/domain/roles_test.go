package domain

import (
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

func TestAsRole(t *testing.T) {
	if AsRole("reviewer") != RoleReviewer || AsRole("") != RoleSpecialist || AsRole("x") != RoleSpecialist {
		t.Fatal("AsRole")
	}
}

// The briefs are copied from Node; this fails if they drift.
func TestRoleBriefsMatchNode(t *testing.T) {
	b, err := os.ReadFile("../../../src/shared/roles.ts")
	if err != nil {
		t.Skip("roles.ts not present")
	}
	src := regexp.MustCompile(`(?s)/\*.*?\*/`).ReplaceAllString(string(b), "")
	src = regexp.MustCompile(`(?m)^\s*//.*$`).ReplaceAllString(src, "")
	var all strings.Builder
	for _, m := range regexp.MustCompile(`"((?:[^"\\]|\\.)*)"`).FindAllStringSubmatch(src, -1) {
		s, err := strconv.Unquote(`"` + m[1] + `"`)
		if err != nil {
			continue
		}
		all.WriteString(s)
	}
	for _, r := range []Role{RoleSpecialist, RolePlanner, RoleImplementer, RoleReviewer, RoleResearcher, RoleAssessor} {
		if RoleBrief(r) == "" || !strings.Contains(all.String(), RoleBrief(r)) {
			t.Errorf("brief for %s not found verbatim in roles.ts", r)
		}
	}
	if !strings.Contains(all.String(), CostAwarenessBrief) {
		t.Error("CostAwarenessBrief not found verbatim in roles.ts")
	}
}
