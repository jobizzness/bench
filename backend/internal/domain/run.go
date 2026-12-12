package domain

// RunSpec is what a runner needs to start one agent process.
type RunSpec struct {
	ID, Label, Model, Worktree, ReportsDir, PluginDir, HookCommand string
	Role                                                           Role
	Env                                                            map[string]string
	ClearEnv                                                       []string
	// Resume continues the CLI session ID names, instead of starting it.
	Resume bool
}

// RunEvent is something an agent process did. Kind is "reply", "turn-end" or "exit".
type RunEvent struct {
	Kind     string
	Text     string
	IsError  bool
	Subtype  string
	ExitCode int
	Stderr   string
}

// Credential is a borrowed API key. A zero ID means "use the machine's login".
type Credential struct {
	ID  string
	Env map[string]string
}
