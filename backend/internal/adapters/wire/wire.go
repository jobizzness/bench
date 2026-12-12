// Package wire holds the JSON shapes shared by the adapters, identical to
// the Node daemon's (src/shared/types.ts). It imports only the domain, so
// adapters can share it without importing each other.
package wire

import (
	"encoding/json"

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
	ReasoningEffort   string     `json:"reasoningEffort"`
	Broadcast         bool       `json:"broadcast"`
}

// Rows converts tabs to wire rows. The result is never nil.
func Rows(tabs []domain.Tab) []RosterRow {
	rows := make([]RosterRow, 0, len(tabs))
	for _, t := range tabs {
		row := RosterRow{
			ID: t.ID, Label: t.Label, Role: string(domain.AsRole(string(t.Role))), Branch: t.Branch,
			Isolated: t.Isolated, Project: t.Project, Model: t.Model,
			Status: string(t.Status), Detail: t.Detail, Activity: []Activity{},
			Broadcast: t.Broadcast, ReasoningEffort: t.ReasoningEffort,
		}
		if row.ReasoningEffort == "" {
			row.ReasoningEffort = "medium"
		}
		if t.StartedAt != nil {
			s := t.StartedAt.UTC().Format(TimeLayout)
			row.StartedAt = &s
		}
		if t.CreatedBy != "" {
			c := t.CreatedBy
			row.CreatedBy = &c
		}
		rows = append(rows, row)
	}
	return rows
}

type rosterMessage struct {
	Type            string      `json:"type"`
	Rows            []RosterRow `json:"rows"`
	PinnedKeyNotice *struct{}   `json:"pinnedKeyNotice"`
	SelfUpdate      *struct{}   `json:"selfUpdate"`
}

// RosterMessage is the /events message carrying the roster.
func RosterMessage(tabs []domain.Tab) []byte {
	b, _ := json.Marshal(rosterMessage{Type: "roster", Rows: Rows(tabs)})
	return b
}

// Sender is who said a thread entry.
type Sender struct {
	Kind  string `json:"kind"`
	ID    string `json:"id,omitempty"`
	Label string `json:"label,omitempty"`
}

// ThreadEntry is the wire (and on-disk) form of a thread line. On disk there
// is no seq: it is assigned at read time from line order.
type ThreadEntry struct {
	Seq  int     `json:"seq,omitempty"`
	At   string  `json:"at"`
	Kind string  `json:"kind"`
	Body string  `json:"body"`
	From *Sender `json:"from,omitempty"`
}

// TimeLayout is Node's toISOString: milliseconds, UTC, a Z.
const TimeLayout = "2006-01-02T15:04:05.000Z"

// Entries converts thread entries to wire form. The result is never nil.
func Entries(es []domain.Entry) []ThreadEntry {
	out := make([]ThreadEntry, 0, len(es))
	for _, e := range es {
		te := ThreadEntry{Seq: e.Seq, At: e.At.UTC().Format(TimeLayout), Kind: e.Kind, Body: e.Body}
		if e.From != nil {
			te.From = &Sender{Kind: e.From.Kind, ID: e.From.ID, Label: e.From.Label}
		}
		out = append(out, te)
	}
	return out
}
