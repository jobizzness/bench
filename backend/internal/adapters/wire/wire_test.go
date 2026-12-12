package wire

import (
	"testing"

	"github.com/jobizzness/bench/backend/internal/domain"
)

func TestRosterMessageEmpty(t *testing.T) {
	want := `{"type":"roster","rows":[],"pinnedKeyNotice":null,"selfUpdate":null}`
	if got := string(RosterMessage(nil)); got != want {
		t.Fatalf("%s", got)
	}
}

func TestRows(t *testing.T) {
	rows := Rows([]domain.Tab{{ID: "a", Label: "l", Status: domain.StatusWorking}})
	if len(rows) != 1 || rows[0].ID != "a" || rows[0].Status != "working" || rows[0].Activity == nil {
		t.Fatalf("%+v", rows)
	}
}
