// Package httpapi serves the cockpit and the JSON routes, with the same
// shapes as src/daemon/server.ts.
package httpapi

import (
	"encoding/json"
	"net/http"

	"github.com/jobizzness/bench/backend/internal/domain"
)

// Activity is one recent thing a specialist did.
type Activity struct {
	At   string `json:"at"`
	Text string `json:"text"`
}

// RosterRow is the wire form of a tab, named as in src/shared/types.ts.
// Fields a slice doesn't fill yet carry the zero value Node uses for "none".
type RosterRow struct {
	ID                string     `json:"id"`
	Label             string     `json:"label"`
	Role              string     `json:"role"`
	Branch            string     `json:"branch"`
	Isolated          bool       `json:"isolated"`
	Project           string     `json:"project"`
	Model             string     `json:"model"`
	Status            string     `json:"status"`
	Detail            string     `json:"detail"`
	LatestReportSeq   *int       `json:"latestReportSeq"`
	AnsweredReportSeq *int       `json:"answeredReportSeq"`
	StartedAt         *string    `json:"startedAt"`
	Tokens            int        `json:"tokens"`
	Context           *struct{}  `json:"context"`
	Activity          []Activity `json:"activity"`
	Spend             *struct{}  `json:"spend"`
	AnsweredBy        []string   `json:"answeredBy"`
	CreatedBy         *string    `json:"createdBy"`
	PendingPrompt     *string    `json:"pendingPrompt"`
	Broadcast         bool       `json:"broadcast"`
}

// Rows converts tabs to wire rows. The result is never nil.
func Rows(tabs []domain.Tab) []RosterRow {
	rows := make([]RosterRow, 0, len(tabs))
	for _, t := range tabs {
		rows = append(rows, RosterRow{
			ID: t.ID, Label: t.Label, Role: t.Role, Branch: t.Branch,
			Isolated: t.Isolated, Project: t.Project, Model: t.Model,
			Status: string(t.Status), Activity: []Activity{},
		})
	}
	return rows
}

func writeJSON(w http.ResponseWriter, status int, body any) {
	b, err := json.Marshal(body)
	if err != nil {
		status, b = http.StatusInternalServerError, []byte(`{"error":"internal error"}`)
	}
	w.Header().Set("content-type", "application/json")
	w.WriteHeader(status)
	w.Write(b)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
