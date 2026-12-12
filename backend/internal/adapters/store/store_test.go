package store

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"sync"
	"testing"
	"time"

	"github.com/jobizzness/bench/backend/internal/domain"
)

func ptr(b bool) *bool { return &b }

func rec(id string) domain.TabRecord {
	return domain.TabRecord{
		ID: id, Label: "l-" + id, Role: "reviewer", Project: "/p", Worktree: "/p/wt/" + id, Branch: "b/" + id,
		ReportsDir: "/p/.bench/reports/" + id, Model: "haiku", CreatedBy: "other", ReasoningEffort: "low",
		CreatedAt: time.Date(2026, 12, 12, 10, 1, 2, 345e6, time.UTC), Isolated: true, Resumable: ptr(true), Broadcast: true,
	}
}

func read(t *testing.T, s *Store) []byte {
	t.Helper()
	b, err := os.ReadFile(s.Path())
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestMissingFileIsEmpty(t *testing.T) {
	all, err := New(t.TempDir()).All()
	if err != nil || all == nil || len(all) != 0 {
		t.Fatalf("%v %v", all, err)
	}
}

func TestPutRoundTripsAndReplacesInPlace(t *testing.T) {
	s := New(t.TempDir())
	a, b := rec("a"), rec("b")
	if err := s.Put(a); err != nil {
		t.Fatal(err)
	}
	s.Put(b)
	all, _ := s.All()
	if len(all) != 2 || !reflect.DeepEqual(all[0], a) || !reflect.DeepEqual(all[1], b) {
		t.Fatalf("%+v", all)
	}
	a2 := a
	a2.Label, a2.Resumable, a2.Broadcast, a2.CreatedBy = "new", ptr(false), false, ""
	s.Put(a2)
	all, _ = s.All()
	if len(all) != 2 || !reflect.DeepEqual(all[0], a2) || all[1].ID != "b" {
		t.Fatalf("%+v", all)
	}
}

func TestJSONMapping(t *testing.T) {
	s := New(t.TempDir())
	r := domain.TabRecord{ID: "a", Label: "l", Project: "/p", Worktree: "/w", ReportsDir: "/r", Model: "haiku",
		CreatedAt: time.Date(2026, 1, 2, 3, 4, 5, 6e6, time.FixedZone("x", 3600))}
	s.Put(r)
	var m map[string]any
	var arr []map[string]any
	json.Unmarshal(read(t, s), &arr)
	m = arr[0]
	if m["isolated"] != false || m["createdBy"] != nil || m["port"] != float64(0) || m["createdAt"] != "2026-01-02T02:04:05.006Z" {
		t.Fatalf("%v", m)
	}
	for _, k := range []string{"role", "resumable", "broadcast", "reasoningEffort"} {
		if _, ok := m[k]; ok {
			t.Fatalf("%s written", k)
		}
	}
	// isolated absent on read means true
	os.WriteFile(s.Path(), []byte(`[{"id":"a","label":"l","project":"p","worktree":"w","reportsDir":"r","model":"m"}]`), 0o600)
	all, _ := s.All()
	if !all[0].Isolated || all[0].Resumable != nil {
		t.Fatalf("%+v", all[0])
	}
}

func TestResumableAndRemove(t *testing.T) {
	s := New(t.TempDir())
	r := rec("a")
	r.Resumable = nil
	s.Put(r)
	s.Put(rec("b"))
	s.MarkResumable("a")
	if !bytes.Contains(read(t, s), []byte(`"resumable": true`)) {
		t.Fatal("not marked")
	}
	s.ClearResume("a")
	all, _ := s.All()
	if all[0].Resumable == nil || *all[0].Resumable {
		t.Fatalf("want an explicit false, have %v", all[0].Resumable)
	}
	if !bytes.Contains(read(t, s), []byte(`"resumable": false`)) {
		t.Fatal("false not written")
	}
	s.Remove("a")
	all, _ = s.All()
	if len(all) != 1 || all[0].ID != "b" {
		t.Fatalf("%+v", all)
	}
}

func TestFileFormat(t *testing.T) {
	s := New(t.TempDir())
	s.Put(rec("a"))
	b := read(t, s)
	var v any
	json.Unmarshal(b, &v)
	want, _ := json.MarshalIndent(v, "", "  ")
	// Keys come back sorted either way, so this checks indent and newline.
	if !bytes.Equal(b, append(want, '\n')) {
		t.Fatalf("%s", b)
	}
}

const nodeFile = `[
  {"id":"n1","label":"node","project":"/p","worktree":"/w","branch":"b","reportsDir":"/r","model":"haiku","port":0,"createdAt":"2026-08-01T00:00:00.000Z",
   "spend":{"usd":1.5,"turns":[1,2]},"nudged":{"tone":"warn"},"runtimeSessionId":"rs-1","pendingDispatch":"do it","futureField":{"a":[1,2,{"b":null}]}},
  {"id":"bad","label":"no worktree","project":"/p","reportsDir":"/r","model":"haiku","keep":"me"}
]`

func TestNodeRecordRoundTrip(t *testing.T) {
	s := New(t.TempDir())
	os.WriteFile(s.Path(), []byte(nodeFile), 0o600)
	if all, _ := s.All(); len(all) != 1 || all[0].ID != "n1" {
		t.Fatalf("%+v", all)
	}
	if err := s.MarkResumable("n1"); err != nil {
		t.Fatal(err)
	}
	var before, after []map[string]json.RawMessage
	json.Unmarshal([]byte(nodeFile), &before)
	json.Unmarshal(read(t, s), &after)
	if len(after) != 2 {
		t.Fatalf("%d records", len(after))
	}
	for k, v := range before[0] {
		if !bytes.Equal(compact(t, v), compact(t, after[0][k])) {
			t.Errorf("n1.%s changed: %s -> %s", k, v, after[0][k])
		}
	}
	if string(after[0]["resumable"]) != "true" {
		t.Error("not resumable")
	}
	for k, v := range before[1] {
		if !bytes.Equal(compact(t, v), compact(t, after[1][k])) {
			t.Errorf("bad.%s changed", k)
		}
	}
	// A Put of the same record keeps unknown keys too.
	all, _ := s.All()
	s.Put(all[0])
	json.Unmarshal(read(t, s), &after)
	if string(compact(t, after[0]["futureField"])) != string(compact(t, before[0]["futureField"])) || len(after) != 2 {
		t.Fatal("Put dropped unknown data")
	}
}

func compact(t *testing.T, b json.RawMessage) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := json.Compact(&buf, b); err != nil {
		return nil
	}
	return buf.Bytes()
}

func TestCorruptIndexIsNeverOverwritten(t *testing.T) {
	s := New(t.TempDir())
	os.WriteFile(s.Path(), []byte("{not json"), 0o600)
	var ci *CorruptIndex
	if _, err := s.All(); !asCorrupt(err, &ci) || ci.Path != s.Path() {
		t.Fatalf("%v", err)
	}
	for _, err := range []error{s.Put(rec("a")), s.MarkResumable("a"), s.ClearResume("a"), s.Remove("a")} {
		if !asCorrupt(err, &ci) {
			t.Fatalf("%v", err)
		}
	}
	if string(read(t, s)) != "{not json" {
		t.Fatal("file changed")
	}
	// An object instead of an array is corrupt too.
	os.WriteFile(s.Path(), []byte(`{"a":1}`), 0o600)
	if _, err := s.All(); !asCorrupt(err, &ci) {
		t.Fatal(err)
	}
}

func asCorrupt(err error, out **CorruptIndex) bool {
	c, ok := err.(*CorruptIndex)
	if ok {
		*out = c
	}
	return ok
}

func TestConcurrentPutsAllLand(t *testing.T) {
	s := New(t.TempDir())
	var wg sync.WaitGroup
	for i := 0; i < 50; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			id := fmt.Sprint("t", i)
			if err := s.Put(rec(id)); err != nil {
				t.Error(err)
			}
			if err := s.MarkResumable(id); err != nil {
				t.Error(err)
			}
		}()
	}
	wg.Wait()
	all, err := s.All()
	if err != nil || len(all) != 50 {
		t.Fatalf("%d %v", len(all), err)
	}
	tmps, _ := filepath.Glob(filepath.Join(filepath.Dir(s.Path()), "*.tmp"))
	if len(tmps) != 0 {
		t.Fatal(tmps)
	}
}

func TestLatestTurn(t *testing.T) {
	d := t.TempDir()
	if LatestTurn(filepath.Join(d, "nope")) != 0 {
		t.Fatal()
	}
	for _, n := range []string{"1", "4", "10", "x", "0", ".turn", "02"} {
		os.Mkdir(filepath.Join(d, n), 0o755)
	}
	os.WriteFile(filepath.Join(d, "thread.jsonl"), nil, 0o600)
	if got := LatestTurn(d); got != 10 {
		t.Fatal(got)
	}
}

func TestClearResumeIsExplicitAndDropsRuntimeSessionID(t *testing.T) {
	s := New(t.TempDir())
	os.WriteFile(s.Path(), []byte(`[{"id":"n","label":"l","project":"p","worktree":"w","reportsDir":"r","model":"m","resumable":true,"runtimeSessionId":"rs","spend":{"usd":2}}]`), 0o600)
	if err := s.ClearResume("n"); err != nil {
		t.Fatal(err)
	}
	var arr []map[string]json.RawMessage
	json.Unmarshal(read(t, s), &arr)
	if string(arr[0]["resumable"]) != "false" {
		t.Fatalf("%s", arr[0]["resumable"])
	}
	if _, ok := arr[0]["runtimeSessionId"]; ok {
		t.Fatal("runtimeSessionId kept")
	}
	if string(compact(t, arr[0]["spend"])) != `{"usd":2}` {
		t.Fatal("spend changed")
	}
	// Absent is not the same as false: a record with no key says nothing,
	// and clearing it says no.
	os.WriteFile(s.Path(), []byte(`[{"id":"n","label":"l","project":"p","worktree":"w","reportsDir":"r","model":"m"}]`), 0o600)
	if all, _ := s.All(); all[0].Resumable != nil {
		t.Fatal("absent read as an answer")
	}
	s.ClearResume("n")
	if all, _ := s.All(); all[0].Resumable == nil || *all[0].Resumable {
		t.Fatal("clear did not write false")
	}
}

func TestUnreadableIndexIsNotEmpty(t *testing.T) {
	s := New(t.TempDir())
	// A directory where the file should be: ReadFile fails, but not with ErrNotExist.
	if err := os.Mkdir(s.Path(), 0o755); err != nil {
		t.Fatal(err)
	}
	var ci *CorruptIndex
	if _, err := s.All(); !asCorrupt(err, &ci) {
		t.Fatalf("All: %v", err)
	}
	if err := s.Put(rec("a")); !asCorrupt(err, &ci) {
		t.Fatalf("Put: %v", err)
	}
	if fi, err := os.Stat(s.Path()); err != nil || !fi.IsDir() {
		t.Fatal("the path was replaced")
	}
}

func TestFailedWriteLeavesNoTempFile(t *testing.T) {
	if os.Getuid() == 0 {
		t.Skip("root ignores directory permissions")
	}
	home := t.TempDir()
	s := New(home)
	os.Chmod(home, 0o500)
	defer os.Chmod(home, 0o700)
	if err := s.Put(rec("a")); err == nil {
		t.Fatal("write into a read-only directory succeeded")
	}
	os.Chmod(home, 0o700)
	if tmps, _ := filepath.Glob(filepath.Join(home, "*.tmp")); len(tmps) != 0 {
		t.Fatal(tmps)
	}
}
