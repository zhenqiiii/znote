package main

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCloneToNewFolder(t *testing.T) {
	a, _, remote := devices(t)
	a.put(t, "子目录/笔记.md", "![图](图.png)")
	a.put(t, "子目录/图.png", "img\x00")
	a.sync(t, "preview")
	before := git(t, remote, "rev-parse", "main")
	parent, settings := t.TempDir(), t.TempDir()
	target := filepath.Join(parent, "notes")
	const id = "0123456789abcdef0123456789abcdef"
	call := func(req request) response { return runClone(parent, settings, id, req, a.transport) }
	c := options
	c.Paused = true
	preview := func() request {
		r := call(request{Op: "preview", Config: c})
		if r.Error != "" || r.Plan == nil || len(r.Plan.Changes) != 2 || r.Destination != "" {
			t.Fatalf("preview: %+v", r)
		}
		if _, err := os.Stat(target); !os.IsNotExist(err) {
			t.Fatal("preview created target")
		}
		return request{Op: "apply", Token: r.Plan.ID, Config: c}
	}
	stale := preview()
	if r := call(request{Op: "cancel"}); r.Error != "" {
		t.Fatal(r.Error)
	}
	if r := call(stale); r.Error == "" {
		t.Fatal("accepted cancelled preview")
	}
	changed := preview()
	changed.Config.Branch = "other"
	if r := call(changed); r.Error == "" {
		t.Fatal("accepted changed branch")
	}
	occupied := preview()
	must(t, os.Mkdir(target, 0700))
	must(t, os.WriteFile(filepath.Join(target, "original.md"), []byte("safe"), 0600))
	for _, req := range []request{occupied, {Op: "preview", Config: c}} {
		if r := call(req); r.Error == "" {
			t.Fatal("accepted existing directory")
		}
	}
	(&engine{root: target}).get(t, "original.md", "safe")
	must(t, os.Rename(target, filepath.Join(parent, "original")))
	result := call(preview())
	if result.Error != "" || result.Destination != target {
		t.Fatalf("apply: %+v", result)
	}
	b := &engine{root: target, dir: syncDirectory(target, settings), transport: a.transport}
	b.get(t, "子目录/笔记.md", "![图](图.png)")
	b.get(t, "子目录/图.png", "img\x00")
	status := b.ok(t, request{Op: "status"})
	if status.Config == nil || *status.Config != c || status.Last == 0 || status.Head != before || status.Remote != before {
		t.Fatalf("status: %+v", status)
	}
	if git(t, remote, "rev-parse", "main") != before {
		t.Fatal("remote changed")
	}
	if _, err := os.Stat(filepath.Join(settings, "sync", ".clone-"+id)); !os.IsNotExist(err) {
		t.Fatal("preview not cleaned up")
	}
	a.put(t, "新笔记.md", "update")
	a.sync(t, "plan")
	plan := b.ok(t, request{Op: "plan", Manual: true}).Plan
	if plan == nil {
		t.Fatal("missing subsequent download")
	}
	b.finish(t, plan, nil)
	b.get(t, "新笔记.md", "update")
}

func TestCloneRejectsInvalidDestination(t *testing.T) {
	settings := t.TempDir()
	const id = "0123456789abcdef0123456789abcdef"
	check := func(parent, id, url string) {
		c := options
		c.URL = url
		r := runClone(parent, settings, id, request{Op: "preview", Config: c}, func(string) string { t.Fatal("unexpected network request"); return "" })
		if r.Error == "" {
			t.Fatalf("accepted %s", url)
		}
	}
	parent := t.TempDir()
	check(parent, "../invalid", options.URL)
	for _, url := range []string{"https://github.com/example/..", "https://github.com/example/CON.git", "https://token@github.com/example/notes", "git@github.com:example/.git.git"} {
		check(parent, id, url)
	}
	must(t, os.Mkdir(filepath.Join(parent, ".git"), 0700))
	check(parent, id, options.URL)
}
