package claude

import "encoding/json"

// fullShell: a specialist has full control of its shell (gates/settings.ts).
var fullShell = []string{"Bash(*)"}

// settingsJSON is what `claude --settings` gets, as gates/settings.ts
// buildSettings builds it.
func settingsJSON(hookCommand string) (string, error) {
	type hook struct {
		Type    string `json:"type"`
		Command string `json:"command"`
		Timeout int    `json:"timeout,omitempty"`
	}
	type group struct {
		Matcher string `json:"matcher,omitempty"`
		Hooks   []hook `json:"hooks"`
	}
	type permissions struct {
		Allow []string `json:"allow"`
		Deny  []string `json:"deny"`
	}
	type hooks struct {
		PreToolUse []group `json:"PreToolUse"`
		Stop       []group `json:"Stop"`
	}
	b, err := json.Marshal(struct {
		Permissions permissions `json:"permissions"`
		Hooks       hooks       `json:"hooks"`
	}{
		permissions{Allow: fullShell, Deny: []string{}},
		hooks{
			PreToolUse: []group{{Matcher: "Bash", Hooks: []hook{{Type: "command", Command: hookCommand + " commit-attribution"}}}},
			Stop:       []group{{Hooks: []hook{{Type: "command", Command: hookCommand + " report-check", Timeout: 15}}}},
		},
	})
	return string(b), err
}
