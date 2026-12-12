package claude

import (
	"bufio"
	"encoding/json"
	"io"
	"strings"

	"github.com/jobizzness/bench/backend/internal/domain"
)

// userLine encodes a text-only prompt for the CLI's stdin (stream-codec.ts
// userMessageLine).
func userLine(text string) ([]byte, error) {
	type msg struct {
		Role    string `json:"role"`
		Content string `json:"content"`
	}
	b, err := json.Marshal(struct {
		Type    string `json:"type"`
		Message msg    `json:"message"`
	}{"user", msg{"user", text}})
	if err != nil {
		return nil, err
	}
	return append(b, '\n'), nil
}

// decode reads stream-json lines and emits events: a reply (when the result
// has text) then a turn-end for each result event.
func decode(r io.Reader, emit func(domain.RunEvent)) {
	br := bufio.NewReaderSize(r, 1<<20)
	for {
		line, err := br.ReadBytes('\n')
		if t := strings.TrimSpace(string(line)); t != "" {
			var ev struct {
				Type    string `json:"type"`
				Subtype string `json:"subtype"`
				IsError bool   `json:"is_error"`
				Result  string `json:"result"`
			}
			if json.Unmarshal([]byte(t), &ev) == nil && ev.Type == "result" {
				text := strings.TrimSpace(ev.Result)
				if text != "" {
					emit(domain.RunEvent{Kind: "reply", Text: text})
				}
				emit(domain.RunEvent{Kind: "turn-end", Text: text, IsError: ev.IsError, Subtype: ev.Subtype})
			}
		}
		if err != nil {
			return
		}
	}
}
