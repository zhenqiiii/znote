package main

import (
	"encoding/hex"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Only the desktop picker can supply the parent and the per-dialog ID.
// Keep the preview outside both the selected folder and the open workspace.
func runClone(parent, settings, id string, req request, transport func(string) string) response {
	if _, err := hex.DecodeString(id); err != nil || len(id) != 32 {
		return response{Error: "请重新选择保存位置。"}
	}
	base := filepath.Join(settings, "sync", ".clone-"+id)
	if req.Op == "cancel" || req.Op == "preview" {
		if err := os.RemoveAll(base); err != nil {
			return response{Error: err.Error()}
		}
		if req.Op == "cancel" {
			return response{}
		}
	}
	e := engine{root: filepath.Join(base, "notes"), dir: filepath.Join(base, "state"), transport: transport}
	var r response
	if err := e.clone(parent, settings, req, &r); err != nil {
		r = response{Error: err.Error()}
	}
	if r.Plan == nil {
		os.RemoveAll(base)
	}
	return r
}

func (e *engine) clone(parent, settings string, req request, r *response) error {
	if err := validate(req.Config); err != nil {
		return err
	}
	name := strings.TrimSuffix(address.FindStringSubmatch(req.Config.URL)[3], ".git")
	if !validPath(name) {
		return errors.New("仓库名不能用作本地文件夹名，请检查仓库地址。")
	}
	if st, err := os.Lstat(parent); err != nil || !st.IsDir() || !filepath.IsAbs(parent) {
		return errors.New("无法访问保存位置，请重新选择文件夹。")
	}
	target := filepath.Join(parent, name)
	dest := syncDirectory(target, settings)
	if _, err := os.Lstat(target); !os.IsNotExist(err) {
		return errors.New("无法新建「" + name + "」，请检查是否重名或更换保存位置。")
	}
	if _, err := os.Lstat(dest); !os.IsNotExist(err) {
		return errors.New("该位置已有同步记录，请更换保存位置。")
	}
	if _, _, err := (&engine{root: target}).localInfo(); err != nil {
		return err
	}

	switch req.Op {
	case "preview":
		if err := os.MkdirAll(e.root, 0700); err != nil {
			return err
		}
		return e.execute(request{Op: "preview", Config: req.Config, Clone: true}, r)
	case "apply":
		var t ticket
		if e.read("review.json", &t) != nil || !t.First || t.Config != req.Config || t.Head != "" || t.Remote == "" || t.ID != req.Token {
			return errors.New("克隆预览已过期，请重新预览。")
		}
		if err := e.execute(request{Op: "apply", Token: req.Token, Manual: true}, &response{}); err != nil {
			return err
		}
		if e.state.Head != t.Remote || e.state.Remote != t.Remote {
			return errors.New("仓库内容已变化，请重新预览。")
		}
		e.state.Last = time.Now().UnixMilli()
		if err := e.record("已从 GitHub 克隆"); err != nil {
			return err
		}
		if err := os.Rename(e.dir, dest); err != nil {
			return err
		}
		if err := publishClone(e.root, target); err != nil {
			_ = os.Rename(dest, e.dir)
			return err
		}
		r.Destination = target
		return nil
	default:
		return errors.New("不支持此克隆操作。")
	}
}

func publishClone(source, target string) error {
	if err := os.Rename(source, target); err == nil {
		return nil
	}
	// A different disk needs a local staging directory for the final rename.
	tmp, err := os.MkdirTemp(filepath.Dir(target), ".znote-clone-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(tmp)
	if err = os.CopyFS(tmp, os.DirFS(source)); err != nil {
		return err
	}
	return os.Rename(tmp, target)
}
