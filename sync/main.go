// Znote's desktop hosts run one short-lived helper per request. Only the
// helper touches Git. Account credentials stay with the system Git installation.
package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

var device = map[string]string{"darwin": "macOS", "windows": "Windows"}[runtime.GOOS]

type config struct {
	URL      string `json:"url"`
	Branch   string `json:"branch"`
	Idle     int    `json:"idle"`
	Interval int    `json:"interval"`
	Paused   bool   `json:"paused"`
}
type entry struct {
	At   int64  `json:"at"`
	Text string `json:"text"`
}
type state struct {
	Config *config `json:"config,omitempty"`
	Head   string  `json:"head,omitempty"`
	Remote string  `json:"remote,omitempty"`
	Last   int64   `json:"last,omitempty"`
	Log    []entry `json:"log,omitempty"`
}
type ticket struct {
	ID, Head, Remote string
	First            bool
	Config           config
}
type request struct {
	Op      string            `json:"op"`
	Config  config            `json:"config"`
	Token   string            `json:"ticket"`
	Choices map[string]string `json:"choices"`
	Manual  bool              `json:"manual"`
	Clone   bool              `json:"clone"`
}
type response struct {
	state
	Destination string   `json:"destination,omitempty"`
	Plan        *plan    `json:"plan,omitempty"`
	Suggested   *config  `json:"suggested,omitempty"`
	Changed     []string `json:"changed,omitempty"`
	Deleted     []string `json:"deleted,omitempty"`
	Error       string   `json:"error,omitempty"`
}

func (e *engine) read(name string, out any) error {
	raw, err := os.ReadFile(filepath.Join(e.dir, name))
	if err != nil {
		return err
	}
	if json.Unmarshal(raw, out) != nil {
		return errors.New("同步设置已损坏，请检查应用配置目录。")
	}
	return nil
}
func (e *engine) write(name string, v any) error {
	f, err := os.CreateTemp(e.dir, "save-")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	if err = json.NewEncoder(f).Encode(v); err == nil {
		err = f.Sync()
	}
	closed := f.Close()
	if err != nil {
		return err
	}
	if closed != nil {
		return closed
	}
	return os.Rename(f.Name(), filepath.Join(e.dir, name))
}
func (e *engine) record(text string) error {
	if text != "" {
		e.state.Log = append([]entry{{time.Now().UnixMilli(), text}}, e.state.Log...)
		if len(e.state.Log) > 30 {
			e.state.Log = e.state.Log[:30]
		}
	}
	return e.write("settings.json", e.state)
}
func (e *engine) advanceTo(next string, text string) error {
	if err := e.advance(e.state.Head, next); err != nil {
		return err
	}
	old := e.state.Head
	e.state.Head = next
	if err := e.record(text); err != nil {
		_ = e.advance(next, old)
		e.state.Head = old
		return err
	}
	return nil
}

func (e *engine) apply(req request, result *response) error {
	var t ticket
	if err := e.read("review.json", &t); err != nil || t.ID == "" || req.Token != t.ID || t.First != (e.state.Config == nil) || (!t.First && t.Config != *e.state.Config) {
		return errors.New("预览已过期，请重新同步。")
	}
	h, err := e.check(t.Config, t.First)
	if err != nil {
		return err
	}
	p, err := e.prepare(t.Config, h, t.Remote, t.First)
	if err != nil {
		return err
	}
	if p.ID != t.ID || h != t.Head {
		return errors.New("预览后，本地文件发生了变化。请重新同步。")
	}
	if err = p.resolve(req.Choices); err != nil {
		return err
	}
	next, err := e.result(p)
	if err != nil {
		return err
	}
	if t.First {
		origin, _, err := e.localInfo()
		if err != nil {
			return err
		}
		if origin == "" {
			if _, err = e.run("remote", "add", "origin", t.Config.URL); err != nil {
				return err
			}
		}
		e.state = state{Config: &t.Config, Head: h}
	}
	if t.Remote != "" && next == t.Remote {
		e.state.Remote = t.Remote
	}
	summary := ""
	if len(p.Changes) > 0 && next != h {
		summary = fmt.Sprintf("已处理 %d 个文件", len(p.Changes))
	}
	err = e.install(p.local, p.merged, func() error { return e.advanceTo(next, summary) })
	if err != nil {
		return err
	}
	for _, path := range paths(p.local, p.merged) {
		if p.local[path] != p.merged[path] {
			result.Changed = append(result.Changed, path)
			if p.merged[path] == "" {
				result.Deleted = append(result.Deleted, path)
			}
		}
	}
	os.Remove(filepath.Join(e.dir, "review.json"))
	return nil
}
func (e *engine) checkpoint(c config) error {
	head, err := e.check(c, false)
	if err != nil {
		return err
	}
	local, err := e.snapshot()
	if err != nil {
		return err
	}
	next, err := e.saveLocal(head, local)
	if err != nil {
		return err
	}
	if next == head {
		return nil
	}
	return e.advanceTo(next, "已保存本地版本")
}
func (e *engine) push(c config, leaving bool) error {
	head, err := e.check(c, false)
	if err != nil {
		return err
	}
	if head != e.state.Remote {
		if head == "" {
			return errors.New("无法确认本地版本。")
		}
		if err = e.upload(c, head); err != nil {
			return e.recordFailure(err)
		}
		e.state.Remote = head
	}
	if leaving {
		return e.record("退出前已提交本地修改")
	}
	e.state.Last = time.Now().UnixMilli()
	return e.record("同步完成")
}

// Switch only the transport for this device. Keep the repository's origin
// untouched and leave downloads and uploads to the normal sync flow.
func (e *engine) switchProtocol(c config, req request) error {
	if !req.Manual || req.Config.URL != c.URL || req.Config.Branch != c.Branch {
		return errors.New("请重新打开同步设置后再切换。")
	}
	if _, err := e.check(c, false); err != nil {
		return err
	}
	const https, ssh = "https://github.com/", "git@github.com:"
	protocol := "SSH"
	if path, ok := strings.CutPrefix(c.URL, https); ok {
		c.URL = ssh + path
	} else {
		protocol = "HTTPS"
		c.URL = https + strings.TrimPrefix(c.URL, ssh)
	}
	tip, err := e.remoteTip(c)
	if err != nil {
		return e.recordFailure(err)
	}
	if tip == "" && e.state.Remote != "" {
		return errors.New("远端分支已删除，未切换连接方式。")
	}
	e.state.Config = &c
	return e.record("已切换到 " + protocol)
}

func (e *engine) execute(req request, result *response) error {
	if !filepath.IsAbs(e.root) || !filepath.IsAbs(e.dir) {
		return errors.New("请重新打开笔记空间。")
	}
	info, err := os.Lstat(e.root)
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 || filepath.Dir(e.root) == e.root {
		return errors.New("请使用独立的笔记文件夹。")
	}
	if rel, err := filepath.Rel(e.root, e.dir); err == nil && filepath.IsLocal(rel) {
		return errors.New("笔记空间不能包含应用配置目录。")
	}
	if req.Op == "status" {
		err = e.read("settings.json", &e.state)
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if err = os.MkdirAll(e.dir, 0700); err != nil {
		return err
	}
	lock := filepath.Join(e.dir, "lock")
	if st, err := os.Stat(lock); err == nil && time.Since(st.ModTime()) > 15*time.Minute {
		os.Remove(lock)
	}
	if os.Mkdir(lock, 0700) != nil {
		return errors.New("这个笔记空间正在同步中，请稍后重试。")
	}
	defer os.Remove(lock)
	e.state = state{}
	if err = e.read("settings.json", &e.state); err != nil && !os.IsNotExist(err) {
		return err
	}
	if req.Op == "disconnect" {
		os.Remove(filepath.Join(e.dir, "review.json"))
		e.state = state{}
		return e.record("")
	}
	first := e.state.Config == nil
	if req.Op == "settings" && !first {
		c := e.state.Config
		c.Idle = req.Config.Idle
		c.Interval = req.Config.Interval
		c.Paused = req.Config.Paused
		if err = validate(*c); err != nil {
			return err
		}
		return e.record("")
	}
	if e.git, err = exec.LookPath("git"); err != nil || !filepath.IsAbs(e.git) {
		return errors.New("没有找到 Git，请安装 Git 后重新打开 Znote。")
	}
	if req.Op == "suggest" {
		url, branch, err := e.localInfo()
		if err != nil {
			return err
		}
		if branch == "" {
			branch = "main"
		}
		if identity(url) == "" {
			url = ""
		}
		result.Suggested = &config{URL: url, Branch: branch, Idle: 5, Interval: 30}
		return nil
	}
	if leftovers, _ := filepath.Glob(filepath.Join(e.root, ".git", "znote-apply-*")); len(leftovers) > 0 {
		return errors.New("上次写入意外中断，已暂停同步。请检查 .git 中的 znote-apply 备份。")
	}
	e.interactive = req.Manual || req.Op == "preview"
	if req.Op == "apply" {
		return e.apply(req, result)
	}
	c := req.Config
	if !first {
		c = *e.state.Config
	}
	if first != (req.Op == "preview") {
		return errors.New("同步设置已改变，请重新打开。")
	}
	if !first && c.Paused && !req.Manual {
		return errors.New("自动同步已暂停。")
	}
	switch req.Op {
	case "protocol":
		return e.switchProtocol(c, req)
	case "checkpoint", "leave":
		if err = e.checkpoint(c); err != nil {
			return err
		}
		if req.Op == "leave" && e.state.Head != e.state.Remote {
			// Closing must not bypass a pending review of bulk deletions.
			if e.state.Remote != "" {
				raw, _, err := e.command(nil, "diff", "--no-ext-diff", "--no-renames", "--name-only", "--diff-filter=D", "-z", e.state.Remote, e.state.Head, "--")
				if err != nil {
					return err
				}
				if strings.Count(string(raw), "\x00") >= 10 {
					return e.record("批量删除待确认，未推送")
				}
			}
			return e.push(c, true)
		}
		return nil
	case "push":
		return e.push(c, false)
	case "preview", "plan":
		if req.Clone {
			entries, err := os.ReadDir(e.root)
			if err != nil {
				return err
			}
			for _, item := range entries {
				if item.Name() != ".git" && item.Name() != ".DS_Store" && item.Name() != "desktop.ini" {
					return errors.New("从 GitHub 克隆时请选择空文件夹。")
				}
			}
		}
		head, err := e.check(c, first)
		if err != nil {
			return err
		}
		remote, err := e.fetch(c)
		if err != nil {
			return e.recordFailure(err)
		}
		p, err := e.prepare(c, head, remote, first)
		if err != nil {
			return err
		}
		if req.Clone && (head != "" || remote == "") {
			return errors.New("请确认所选仓库和分支已有提交。空仓库可在本地笔记空间的「同步设置」中连接。")
		}
		if !first && head == remote && len(p.Changes) == 0 {
			e.state.Remote = head
			e.state.Last = time.Now().UnixMilli()
			return e.record("两端已一致")
		}
		result.Plan = p
		return e.write("review.json", ticket{p.ID, head, remote, first, c})
	default:
		return errors.New("不支持此同步操作。")
	}
}

func (e *engine) handle(req request) response {
	var r response
	if err := e.execute(req, &r); err != nil {
		r.Error = err.Error()
		r.Plan = nil
	}
	r.state = e.state
	return r
}
func syncDirectory(root, settings string) string {
	key := root
	if runtime.GOOS == "windows" {
		key = strings.ToLower(key)
	}
	return filepath.Join(settings, "sync", digest(key))
}

func main() {
	if len(os.Args) != 3 && len(os.Args) != 4 {
		return
	}
	root, settings := filepath.Clean(os.Args[1]), os.Args[2]
	var req request
	if json.NewDecoder(io.LimitReader(os.Stdin, 4<<20)).Decode(&req) != nil {
		return
	}
	out := json.NewEncoder(os.Stdout)
	if len(os.Args) == 4 {
		out.Encode(runClone(root, settings, os.Args[3], req, nil))
		return
	}
	e := engine{root: root, dir: syncDirectory(root, settings)}
	out.Encode(e.handle(req))
}
