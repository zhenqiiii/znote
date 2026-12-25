package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"strings"
	"unicode/utf8"
)

type change struct {
	Path   string `json:"path"`
	Kind   string `json:"kind"`
	Local  string `json:"local,omitempty"`
	Remote string `json:"remote,omitempty"`
}
type plan struct {
	ID                    string   `json:"id"`
	Changes               []change `json:"changes"`
	History               int      `json:"history"`
	local, remote, merged tree
	remoteID, head, base  string
}

func digest(args ...any) string {
	b, _ := json.Marshal(args)
	return fmt.Sprintf("%x", sha256.Sum256(b))
}

func text(p string, b []byte) bool {
	ext := strings.ToLower(filepath.Ext(p))
	return (ext == ".md" || ext == ".markdown" || ext == ".mdown") && len(b) <= 4<<20 && utf8.Valid(b) && !bytes.Contains(b, []byte{0})
}
func (e *engine) describe(p, h string) string {
	if h == "" {
		return "已删除"
	}
	b, err := e.blob(h)
	if err != nil {
		return "无法读取预览"
	}
	if !text(p, b) {
		return fmt.Sprintf("附件 · %d 字节", len(b))
	}
	if len(b) == 0 {
		return "空白笔记"
	}
	return string(b)
}

// Long notes often share pages of identical text. Center both previews on
// the first difference, keeping their boundaries on complete UTF-8 characters.
func conflictPreview(local, remote string) (string, string) {
	const limit = 4096
	if len(local) <= limit && len(remote) <= limit {
		return local, remote
	}
	diff := 0
	for diff < len(local) && diff < len(remote) && local[diff] == remote[diff] {
		diff++
	}
	start := max(0, diff-80)
	for start > 0 && !utf8.RuneStart(local[start]) {
		start--
	}
	excerpt := func(s string) string {
		if start > 0 {
			s = "…" + s[start:]
		}
		if len(s) <= limit {
			return s
		}
		end := limit
		for !utf8.RuneStart(s[end]) {
			end--
		}
		return s[:end] + "…"
	}
	return excerpt(local), excerpt(remote)
}

// Git's three-way text merge runs on private copies. Conflict markers are
// discarded along with stdout on any non-zero exit, never put in a note.
func (e *engine) mergeText(p, l, b, r string) (string, error) {
	if l == "" || b == "" || r == "" {
		return "", nil
	}
	dir, err := os.MkdirTemp(e.dir, "merge-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(dir)
	args := []string{"merge-file", "-p"}
	for i, h := range []string{l, b, r} {
		v, err := e.blob(h)
		if err != nil {
			return "", err
		}
		if !text(p, v) {
			return "", nil
		}
		path := filepath.Join(dir, fmt.Sprint(i))
		if err = os.WriteFile(path, v, 0600); err != nil {
			return "", err
		}
		args = append(args, path)
	}
	data, code, err := e.command(nil, args...)
	if code > 0 && code <= 127 {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	hash, _, err := e.command(data, "hash-object", "-w", "--stdin")
	return strings.TrimSpace(string(hash)), err
}

func (e *engine) prepare(c config, h, r string, first bool) (*plan, error) {
	p := &plan{head: h, remoteID: r, merged: tree{}, Changes: []change{}}
	var err error
	if h != "" && r != "" {
		out, code, failure := e.command(nil, "merge-base", h, r)
		if failure != nil && (code != 1 || (!first && e.state.Remote != "")) {
			return nil, errors.New("两个仓库的历史已分离，请重新检查连接。")
		}
		p.base = strings.TrimSpace(string(out))
	}
	if first && h != "" && p.base != h {
		list := []string{"rev-list", "--count", h}
		if r != "" {
			list = append(list, "^"+r)
		}
		count, err := e.run(list...)
		if err != nil {
			return nil, err
		}
		fmt.Sscan(count, &p.History)
	}
	if _, err = e.files(h); err != nil {
		return nil, err
	}
	ancestor, err := e.files(p.base)
	if err != nil {
		return nil, err
	}
	if p.remote, err = e.files(r); err != nil {
		return nil, err
	}
	if p.local, err = e.snapshot(); err != nil {
		return nil, err
	}
	p.ID = digest(c, h, r, p.local, first)
	for _, name := range paths(p.local, p.remote, ancestor) {
		b, l, v := ancestor[name], p.local[name], p.remote[name]
		target := l
		item := change{Path: name}
		switch {
		case l == v:
		case l == b:
			target = v
			item.Kind = "download"
			if v == "" {
				item.Kind = "deleteLocal"
			}
		case v == b:
			item.Kind = "upload"
			if l == "" {
				item.Kind = "deleteRemote"
			}
		default:
			target, err = e.mergeText(name, l, b, v)
			if err != nil {
				return nil, err
			}
			item.Kind = "merge"
			if target == "" {
				item.Kind = "conflict"
				item.Local, item.Remote = conflictPreview(e.describe(name, l), e.describe(name, v))
			}
		}
		if target != "" {
			p.merged[name] = target
		}
		if item.Kind != "" {
			p.Changes = append(p.Changes, item)
		}
	}
	return p, checkNames(p.merged)
}
func (p *plan) resolve(choices map[string]string) error {
	for _, c := range p.Changes {
		if c.Kind != "conflict" {
			continue
		}
		name := c.Path
		l, r := p.local[name], p.remote[name]
		switch choices[name] {
		case "local":
			r = l
		case "remote":
		case "both":
			if l == "" {
				l = r
			} else if r != "" {
				ext := filepath.Ext(name)
				taken := map[string]bool{}
				for _, key := range paths(p.local, p.remote, p.merged) {
					taken[strings.ToLower(key)] = true
				}
				for i := 1; ; i++ {
					suffix := "（另一台设备）"
					if i > 1 {
						suffix = fmt.Sprintf("（另一台设备 %d）", i)
					}
					copyName := strings.TrimSuffix(name, ext) + suffix + ext
					if !taken[strings.ToLower(copyName)] {
						p.merged[copyName] = r
						break
					}
				}
			}
			r = l
		default:
			return errors.New("请处理所有冲突后再同步。")
		}
		if r != "" {
			p.merged[name] = r
		}
	}
	return checkNames(p.merged)
}
func (e *engine) saveLocal(head string, local tree) (string, error) {
	current, err := e.files(head)
	if err != nil {
		return "", err
	}
	if maps.Equal(current, local) {
		return head, nil
	}
	return e.commit(local, "保存笔记 · "+device, head)
}
func (e *engine) result(p *plan) (string, error) {
	local, err := e.saveLocal(p.head, p.local)
	if err != nil {
		return "", err
	}
	remote := p.remoteID
	if remote == "" || remote == p.base {
		return local, nil
	}
	if local == "" || local == p.base {
		return remote, nil
	}
	return e.commit(p.merged, "合并笔记 · "+device, local, remote)
}
