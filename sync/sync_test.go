package main

import (
	"errors"
	"fmt"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"unicode/utf8"
)

var options = config{URL: "https://github.com/example/notes.git", Branch: "main", Idle: 5, Interval: 30}

func must(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
func git(t *testing.T, root string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = root
	cmd.Env = append(os.Environ(), "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_AUTHOR_NAME=Test", "GIT_AUTHOR_EMAIL=test@example.com", "GIT_COMMITTER_NAME=Test", "GIT_COMMITTER_EMAIL=test@example.com")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%v: %s (%v)", args, out, err)
	}
	return strings.TrimSpace(string(out))
}
func devices(t *testing.T) (*engine, *engine, string) {
	t.Helper()
	bare := t.TempDir()
	git(t, bare, "init", "--bare", "-b", "main")
	device := func() *engine {
		d := t.TempDir()
		root := filepath.Join(d, "测试 notes")
		must(t, os.Mkdir(root, 0700))
		return &engine{root: root, dir: t.TempDir(), transport: func(string) string { return bare }}
	}
	return device(), device(), bare
}
func (e *engine) put(t *testing.T, p, body string) {
	t.Helper()
	f := filepath.Join(e.root, p)
	must(t, os.MkdirAll(filepath.Dir(f), 0700))
	must(t, os.WriteFile(f, []byte(body), 0600))
}
func (e *engine) get(t *testing.T, p, want string) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(e.root, p))
	must(t, err)
	if string(b) != want {
		t.Fatalf("%s got %q expected %q", p, b, want)
	}
}
func (e *engine) ok(t *testing.T, q request) response {
	t.Helper()
	r := e.handle(q)
	if r.Error != "" {
		t.Fatalf("%s failed: %s", q.Op, r.Error)
	}
	return r
}
func (e *engine) fail(t *testing.T, q request) {
	t.Helper()
	if r := e.handle(q); r.Error == "" {
		t.Fatalf("%s should fail: %+v", q.Op, r)
	}
}
func (e *engine) review(t *testing.T, op string) *plan {
	t.Helper()
	return e.ok(t, request{Op: op, Config: options}).Plan
}
func (e *engine) finish(t *testing.T, p *plan, choices map[string]string) {
	t.Helper()
	e.ok(t, request{Op: "apply", Token: p.ID, Choices: choices, Manual: true})
	if r := e.ok(t, request{Op: "push", Manual: true}); r.Last == 0 {
		t.Fatal("missing successful sync time")
	}
}
func (e *engine) sync(t *testing.T, op string) {
	t.Helper()
	if p := e.review(t, op); p != nil {
		e.finish(t, p, nil)
	}
}
func TestTwoDevices(t *testing.T) {
	a, b, remote := devices(t)
	a.put(t, "中文/笔记.md", "\ufeff# 名称\r\n\r\n内容\r\n")
	a.put(t, "中文/截图.png", "a\x00b")
	a.put(t, ".env", "secret")
	a.put(t, ".gitignore", "private/\n")
	a.put(t, "private/key.txt", "private")
	p := a.review(t, "preview")
	if len(p.Changes) != 3 {
		t.Fatalf("%+v", p.Changes)
	}
	a.finish(t, p, nil)
	before := git(t, remote, "rev-parse", "main")
	b.finish(t, b.ok(t, request{Op: "preview", Clone: true, Config: options}).Plan, nil)
	b.get(t, "中文/笔记.md", "\ufeff# 名称\r\n\r\n内容\r\n")
	b.get(t, "中文/截图.png", "a\x00b")
	for _, p := range []string{".env", "private/key.txt"} {
		if _, err := os.Stat(filepath.Join(b.root, p)); !os.IsNotExist(err) {
			t.Fatal("private file uploaded")
		}
	}
	a.sync(t, "plan")
	b.sync(t, "plan")
	if git(t, remote, "rev-parse", "main") != before {
		t.Fatal("empty commit")
	}
	a.put(t, "A.md", "one")
	b.put(t, "B.md", "two")
	a.sync(t, "plan")
	b.sync(t, "plan")
	a.sync(t, "plan")
	a.get(t, "B.md", "two")
	b.get(t, "A.md", "one")
	must(t, os.Rename(filepath.Join(a.root, "A.md"), filepath.Join(a.root, "新名字.md")))
	must(t, os.Remove(filepath.Join(a.root, "B.md")))
	a.sync(t, "plan")
	b.sync(t, "plan")
	b.get(t, "新名字.md", "one")
	for _, p := range []string{"A.md", "B.md"} {
		if _, err := os.Stat(filepath.Join(b.root, p)); !os.IsNotExist(err) {
			t.Fatal(p)
		}
	}
	if status := git(t, b.root, "status", "--porcelain"); status != "" {
		t.Fatal(status)
	}
}
func TestConcurrentChangesAndConflicts(t *testing.T) {
	a, b, _ := devices(t)
	a.put(t, "文档.md", "a\n\nb\n\nc\n")
	a.put(t, "photo.png", "\x00v1")
	a.sync(t, "preview")
	b.sync(t, "preview")
	a.put(t, "文档.md", "A\n\nb\n\nc\n")
	b.put(t, "文档.md", "a\n\nb\n\nC\n")
	a.sync(t, "plan")
	b.sync(t, "plan")
	a.sync(t, "plan")
	a.get(t, "文档.md", "A\n\nb\n\nC\n")
	a.put(t, "文档.md", "电脑A")
	b.put(t, "文档.md", "电脑B")
	a.put(t, "photo.png", "\x00new1")
	b.put(t, "photo.png", "\x00new2")
	a.sync(t, "plan")
	p := b.review(t, "plan")
	if len(p.Changes) != 2 || p.Changes[0].Kind != "conflict" || p.Changes[1].Kind != "conflict" {
		t.Fatal(p.Changes)
	}
	b.fail(t, request{Op: "apply", Token: p.ID})
	b.get(t, "文档.md", "电脑B")
	b.finish(t, p, map[string]string{"文档.md": "both", "photo.png": "both"})
	a.sync(t, "plan")
	a.get(t, "文档.md", "电脑B")
	a.get(t, "文档（另一台设备）.md", "电脑A")
	a.get(t, "photo.png", "\x00new2")
	a.get(t, "photo（另一台设备）.png", "\x00new1")
	must(t, os.Remove(filepath.Join(a.root, "文档.md")))
	b.put(t, "文档.md", "edited")
	a.sync(t, "plan")
	p = b.review(t, "plan")
	if p.Changes[0].Kind != "conflict" {
		t.Fatal(p.Changes)
	}
	b.finish(t, p, map[string]string{"文档.md": "both"})
	a.sync(t, "plan")
	a.get(t, "文档.md", "edited")
}
func TestConflictPreview(t *testing.T) {
	prefix, suffix := strings.Repeat("共用段落\n", 800), strings.Repeat("后面的文字", 800)
	a, b := conflictPreview(prefix+"本地编辑"+suffix, prefix+"远端编辑"+suffix)
	if !strings.Contains(a, "本地编辑") || !strings.Contains(b, "远端编辑") || !utf8.ValidString(a+b) || len(a) > 4100 || len(b) > 4100 {
		t.Fatal("preview must include the differing text without cutting a UTF-8 character")
	}
	a, b = conflictPreview(prefix, prefix+"最新一行")
	if !strings.HasPrefix(a, "…") || !strings.HasSuffix(b, "最新一行") {
		t.Fatal("missing appended line")
	}
}

func TestOfflineAndRace(t *testing.T) {
	a, b, remote := devices(t)
	a.put(t, "note.md", "first")
	a.sync(t, "preview")
	b.sync(t, "preview")
	a.put(t, "note.md", "offline")
	a.ok(t, request{Op: "checkpoint"})
	a.transport = func(string) string { return filepath.Join(remote, "not-there") }
	a.fail(t, request{Op: "plan"})
	a.fail(t, request{Op: "push"})
	a.get(t, "note.md", "offline")
	a.transport = b.transport
	b.put(t, "other.md", "more")
	p := b.review(t, "plan")
	b.ok(t, request{Op: "apply", Token: p.ID})
	a.sync(t, "plan")
	b.fail(t, request{Op: "push"})
	b.sync(t, "plan")
	a.sync(t, "plan")
	a.get(t, "other.md", "more")
	b.get(t, "note.md", "offline")
	a.put(t, "note.md", "latest")
	a.sync(t, "plan")
	plan := b.review(t, "plan")
	b.put(t, "note.md", "typed during preview")
	b.fail(t, request{Op: "apply", Token: plan.ID, Choices: map[string]string{"note.md": "remote"}})
	b.get(t, "note.md", "typed during preview")
	b.finish(t, b.review(t, "plan"), map[string]string{"note.md": "remote"})
	b.get(t, "note.md", "latest")
}
func TestSafeguards(t *testing.T) {
	a, b, _ := devices(t)
	a.put(t, "a.md", "start")
	a.sync(t, "preview")
	b.sync(t, "preview")
	a.put(t, "a.md", "other")
	git(t, a.root, "add", "a.md")
	a.fail(t, request{Op: "plan"})
	if git(t, a.root, "show", ":a.md") != "other" {
		t.Fatal("touched index")
	}
	b.put(t, "b.md", "file")
	b.fail(t, request{Op: "preview", Config: options, Clone: true})
	for _, url := range []string{"file:///tmp", "https://user:password@github.com/user/repo", "https://github.com/user/repo --help", "https://github.com/user/..", "https://other.test/example", "git@github.com:org/repo\n"} {
		c := options
		c.URL = url
		if validate(c) == nil {
			t.Fatal(url)
		}
	}
	for _, path := range []string{"../out", "a/.git/config", "c:/escape", "a\\b", "a/NUL.md", "a/.env", "/absolute", "hello. "} {
		if checkNames(tree{path: "blob"}) == nil {
			t.Fatal(path)
		}
	}
	b.put(t, "big.bin", "")
	must(t, os.Truncate(filepath.Join(b.root, "big.bin"), maxFile+1))
	b.fail(t, request{Op: "checkpoint"})
}

func TestWrongBranchAndExistingRepository(t *testing.T) {
	a, b, remote := devices(t)
	git(t, a.root, "init", "-b", "main")
	a.put(t, "hello.md", "one")
	git(t, a.root, "add", "hello.md")
	git(t, a.root, "commit", "-m", "before Znote")
	git(t, a.root, "remote", "add", "origin", "git@github.com:example/notes.git")
	suggested := a.ok(t, request{Op: "suggest"}).Suggested
	if suggested.Branch != "main" || suggested.URL != "git@github.com:example/notes.git" {
		t.Fatal(suggested)
	}
	wrong := options
	wrong.URL = "https://github.com/elsewhere/notes"
	a.fail(t, request{Op: "preview", Config: wrong})
	p := a.review(t, "preview")
	if p.History != 1 || git(t, remote, "branch", "--list") != "" {
		t.Fatal("history not shown or premature upload")
	}
	a.finish(t, p, nil)
	wrong = options
	wrong.Branch = "wrong"
	b.fail(t, request{Op: "preview", Clone: true, Config: wrong})
	if _, err := os.Lstat(filepath.Join(b.root, ".git")); !os.IsNotExist(err) {
		t.Fatal("wrong branch initialized")
	}
	b.sync(t, "preview")
	b.get(t, "hello.md", "one")
	paused := options
	paused.Paused = true
	b.ok(t, request{Op: "settings", Config: paused})
	b.fail(t, request{Op: "plan"})
	b.fail(t, request{Op: "leave"})
	b.ok(t, request{Op: "plan", Manual: true})
	b.ok(t, request{Op: "disconnect"})
	if b.ok(t, request{Op: "status"}).Config != nil {
		t.Fatal("settings still present")
	}
	b.get(t, "hello.md", "one")
	if git(t, b.root, "rev-parse", "HEAD") != git(t, remote, "rev-parse", "main") {
		t.Fatal("history changed")
	}
}
func TestCloneBatchAndRollback(t *testing.T) {
	a, b, remote := devices(t)
	for i := range 160 {
		a.put(t, fmt.Sprintf("笔记/记录%d.md", i), fmt.Sprintf("第%d篇\n", i))
	}
	a.put(t, "assets/a.jpg", strings.Repeat("abc\x00", 500000))
	a.sync(t, "preview")
	b.sync(t, "preview")
	b.get(t, "笔记/记录100.md", "第100篇\n")
	b.get(t, "assets/a.jpg", strings.Repeat("abc\x00", 500000))
	past := git(t, remote, "rev-parse", "main")
	for i := range 20 {
		must(t, os.Remove(filepath.Join(b.root, fmt.Sprintf("笔记/记录%d.md", i))))
	}
	b.ok(t, request{Op: "leave"})
	if git(t, remote, "rev-parse", "main") != past {
		t.Fatal("bulk deletes were pushed on exit")
	}
	b.sync(t, "plan")
	a.put(t, "a.md", "new a")
	a.put(t, "b.md", "new b")
	a.sync(t, "plan")
	b.sync(t, "plan")
	before, err := b.snapshot()
	must(t, err)
	after := maps.Clone(before)
	after["a.md"] = before["b.md"]
	delete(after, "b.md")
	after["z.md"] = before["a.md"]
	err = b.install(before, after, func() error { return errors.New("simulated disk write failure") })
	if err == nil {
		t.Fatal("commit failure swallowed")
	}
	b.get(t, "a.md", "new a")
	b.get(t, "b.md", "new b")
	if _, err := os.Stat(filepath.Join(b.root, "z.md")); !os.IsNotExist(err) {
		t.Fatal("failed installation left new file behind")
	}
	b.put(t, "b.md", "other editor changed this")
	err = b.install(before, after, func() error { return nil })
	if err == nil {
		t.Fatal("raced edit not detected")
	}
	b.get(t, "a.md", "new a")
	b.get(t, "b.md", "other editor changed this")
}
func TestProtectIgnoredFileAndSymlink(t *testing.T) {
	a, b, _ := devices(t)
	a.put(t, "a.md", "one")
	a.put(t, "local.txt", "remote copy")
	a.sync(t, "preview")
	b.put(t, ".gitignore", "local.txt\n")
	b.put(t, "local.txt", "private data")
	p := b.review(t, "preview")
	b.fail(t, request{Op: "apply", Token: p.ID})
	b.get(t, "local.txt", "private data")
	if _, err := os.Stat(filepath.Join(b.root, "a.md")); !os.IsNotExist(err) {
		t.Fatal("partial writes survived")
	}
	if err := os.Symlink(filepath.Join(a.root, "a.md"), filepath.Join(a.root, "link.md")); err == nil {
		a.fail(t, request{Op: "checkpoint"})
	}
}
func TestFirstConnectionOverlapsAndNoOp(t *testing.T) {
	a, b, remote := devices(t)
	a.put(t, "同名.md", "from A")
	a.sync(t, "preview")
	b.put(t, "同名.md", "from B")
	b.put(t, "同名（另一台设备）.md", "another")
	p := b.review(t, "preview")
	b.finish(t, p, map[string]string{"同名.md": "both"})
	a.sync(t, "plan")
	a.get(t, "同名.md", "from B")
	a.get(t, "同名（另一台设备）.md", "another")
	a.get(t, "同名（另一台设备 2）.md", "from A")
	rev := git(t, remote, "rev-parse", "main")
	if a.review(t, "plan") != nil || git(t, remote, "rev-parse", "main") != rev {
		t.Fatal("no-op resulted in additional work")
	}
}
