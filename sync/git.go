package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"time"
)

// The renderer can request a sync, never a command, path to an executable or
// transport option. Only the host supplies the two absolute directories.
type engine struct {
	root, dir, git, index string
	state                 state
	interactive           bool
	// Tests use disposable local bare repositories, never real accounts.
	transport func(string) string
}

var address = regexp.MustCompile(`^(https://github\.com/|git@github\.com:)([a-zA-Z0-9][a-zA-Z0-9-]{0,38})/([a-zA-Z0-9_.-]{1,104})$`)
var branchName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,120}$`)
var oid = regexp.MustCompile(`^[0-9a-f]{40}$`)

func validate(c config) error {
	m := address.FindStringSubmatch(c.URL)
	if m == nil || strings.Trim(strings.TrimSuffix(m[3], ".git"), ".") == "" {
		return errors.New("请填写完整的 GitHub HTTPS 或 SSH 仓库地址，不要包含密码或令牌。")
	}
	b := c.Branch
	if !branchName.MatchString(b) || strings.Contains(b, "..") || strings.Contains(b, "//") || strings.Contains(b, "/.") || strings.HasSuffix(b, "/") || strings.HasSuffix(b, ".") || strings.HasSuffix(b, ".lock") || b == "HEAD" {
		return errors.New("请检查分支名，例如 main。")
	}
	if c.Idle < 1 || c.Idle > 120 || c.Interval < 1 || c.Interval > 1440 {
		return errors.New("请检查同步间隔。")
	}
	return nil
}
func identity(url string) string {
	m := address.FindStringSubmatch(url)
	if m == nil {
		return ""
	}
	return strings.ToLower(m[2] + "/" + strings.TrimSuffix(m[3], ".git"))
}

func (e *engine) command(input []byte, args ...string) ([]byte, int, error) {
	return e.stream(input, nil, args...)
}

func (e *engine) stream(input []byte, sink io.Writer, args ...string) ([]byte, int, error) {
	network := args[0] == "fetch" || args[0] == "ls-remote" || args[0] == "push"
	deadline := 90 * time.Second
	if e.interactive && network {
		deadline = 4 * time.Minute
	}
	ctx, cancel := context.WithTimeout(context.Background(), deadline)
	defer cancel()
	// No hooks, background GC, optional index writes, submodule traversal or
	// automatic line ending conversions while exchanging raw Markdown bytes.
	flags := []string{"--no-pager", "--no-optional-locks", "-c", "core.hooksPath=" + filepath.Join(e.dir, "no-hooks"), "-c", "core.fsmonitor=false", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "gc.auto=0", "-c", "submodule.recurse=false", "-c", "fetch.fsckObjects=true", "-c", "http.followRedirects=false", "-c", "push.followTags=false", "-c", "push.recurseSubmodules=no"}
	cmd := exec.CommandContext(ctx, e.git, append(flags, args...)...)
	hideWindow(cmd)
	cmd.Dir = e.root
	cmd.WaitDelay = 2 * time.Second
	for _, item := range os.Environ() {
		name, _, _ := strings.Cut(item, "=")
		if strings.HasPrefix(strings.ToUpper(name), "GIT_") || strings.HasPrefix(strings.ToUpper(name), "GCM_") || strings.EqualFold(name, "LC_ALL") {
			continue
		}
		cmd.Env = append(cmd.Env, item)
	}
	author := "Znote · macOS"
	if runtime.GOOS == "windows" {
		author = "Znote · Windows"
	}
	protocols := "https:ssh"
	if e.transport != nil {
		protocols = "file"
		cmd.Env = append(cmd.Env, "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL="+os.DevNull)
	}
	cmd.Env = append(cmd.Env, "LC_ALL=C", "GIT_TERMINAL_PROMPT=0", "GIT_ALLOW_PROTOCOL="+protocols,
		"GIT_AUTHOR_NAME="+author, "GIT_COMMITTER_NAME="+author, "GIT_AUTHOR_EMAIL=znote@localhost", "GIT_COMMITTER_EMAIL=znote@localhost",
		"GIT_SSH_COMMAND=ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=15")
	if !e.interactive {
		cmd.Env = append(cmd.Env, "GCM_INTERACTIVE=never")
	}
	if e.index != "" {
		cmd.Env = append(cmd.Env, "GIT_INDEX_FILE="+e.index)
	}
	cmd.Stdin = bytes.NewReader(input)
	var output, stderr bytes.Buffer
	cmd.Stdout = &output
	if sink != nil {
		cmd.Stdout = sink
	}
	cmd.Stderr = &stderr
	err := cmd.Run()
	if err == nil {
		return output.Bytes(), 0, nil
	}
	if ctx.Err() != nil {
		return nil, -1, errors.New("连接超时，已保留本地内容。")
	}
	code := -1
	if cmd.ProcessState != nil {
		code = cmd.ProcessState.ExitCode()
	}
	// Do not forward helper messages containing credential or URL data to the webview.
	detail := strings.ToLower(stderr.String())
	switch {
	case strings.Contains(detail, "non-fast-forward") || strings.Contains(detail, "fetch first") || strings.Contains(detail, "[rejected]"):
		err = errors.New("另一台设备刚刚推送了修改，请重新同步。")
	case strings.Contains(detail, "authentication") || strings.Contains(detail, "permission denied") || strings.Contains(detail, "publickey") || strings.Contains(detail, "username") || strings.Contains(detail, "403") || strings.Contains(detail, "repository not found") || strings.Contains(detail, "host key verification"):
		err = errors.New("仓库不存在或授权失败。请核对地址和权限，使用 Git 凭据管理器登录或配置 GitHub SSH 密钥。")
	case strings.Contains(detail, "index.lock"):
		err = errors.New("其他程序正在操作 Git，请稍后再试。")
	case strings.Contains(detail, "rejected") || strings.Contains(detail, "protected branch"):
		err = errors.New("仓库拒绝了推送，请检查分支保护和写入权限。")
	case network:
		err = errors.New("暂时无法连接仓库，请检查网络和 Git 授权。本地内容已保留。")
	default:
		err = fmt.Errorf("无法执行 Git %s，请检查 Git 版本、仓库状态及文件权限。", args[0])
	}
	return output.Bytes(), code, err
}
func (e *engine) run(args ...string) (string, error) {
	out, _, err := e.command(nil, args...)
	return strings.TrimSuffix(string(out), "\n"), err
}
func (e *engine) head() (string, error) {
	out, code, err := e.command(nil, "rev-parse", "--verify", "--quiet", "HEAD")
	if code == 1 {
		return "", nil
	}
	return strings.TrimSpace(string(out)), err
}
func (e *engine) localInfo() (string, string, error) {
	// Read only the named config file. Includes and local programs (hooks,
	// credential helpers, filters, URL rewrites) are not accepted in note repos.
	meta := filepath.Join(e.root, ".git")
	info, err := os.Lstat(meta)
	if os.IsNotExist(err) {
		for p := filepath.Dir(e.root); p != filepath.Dir(p); p = filepath.Dir(p) {
			if _, err := os.Lstat(filepath.Join(p, ".git")); !os.IsNotExist(err) {
				return "", "", errors.New("该文件夹位于其他 Git 仓库内，请打开仓库根目录或选择独立文件夹。")
			}
		}
		return "", "", nil
	}
	if err != nil || !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return "", "", errors.New("请使用普通的独立 Git 仓库，不支持链接工作树。")
	}
	for _, file := range []string{"config", "HEAD", "objects", "refs", "index", "info"} {
		if s, err := os.Lstat(filepath.Join(meta, file)); err == nil && s.Mode()&os.ModeSymlink != 0 {
			return "", "", errors.New("Git 目录中有链接，已停止。")
		}
	}
	for _, file := range []string{"MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-apply", "rebase-merge", "index.lock", "shallow", "commondir", "objects/info/alternates", "info/sparse-checkout"} {
		if _, err := os.Stat(filepath.Join(meta, file)); !os.IsNotExist(err) {
			return "", "", errors.New("请先完成其他 Git 操作，使用完整的独立仓库。")
		}
	}
	raw, _, err := e.command(nil, "config", "--file", filepath.Join(meta, "config"), "--no-includes", "--null", "--list")
	if err != nil {
		return "", "", err
	}
	origin := ""
	for _, line := range strings.Split(string(raw), "\x00") {
		if line == "" {
			continue
		}
		key, val, _ := strings.Cut(line, "\n")
		switch strings.ToLower(key) {
		case "remote.origin.url":
			origin = val
		case "core.repositoryformatversion", "core.filemode", "core.bare", "core.logallrefupdates", "core.ignorecase", "core.precomposeunicode", "core.autocrlf", "core.symlinks", "core.longpaths", "user.name", "user.email", "remote.origin.fetch", "pull.rebase", "pull.ff", "push.default", "init.defaultbranch":
		default:
			if strings.HasPrefix(key, "branch.") && (strings.HasSuffix(key, ".remote") || strings.HasSuffix(key, ".merge") || strings.HasSuffix(key, ".rebase") || strings.HasSuffix(key, ".vscode-merge-base")) {
				continue
			}
			return "", "", errors.New("该 Git 仓库有自定义配置，请使用独立的笔记仓库。")
		}
	}
	branch, err := e.run("symbolic-ref", "--short", "HEAD")
	if err != nil {
		return "", "", errors.New("请先切换到本地分支。")
	}
	if _, _, err = e.command(nil, "diff", "--no-ext-diff", "--cached", "--quiet", "--"); err != nil {
		return "", "", errors.New("仓库有手动暂存的文件，请先处理这些修改。")
	}
	return origin, branch, nil
}

func (e *engine) check(c config, first bool) (string, error) {
	if err := validate(c); err != nil {
		return "", err
	}
	origin, branch, err := e.localInfo()
	if err != nil {
		return "", err
	}
	if branch == "" {
		if !first {
			return "", errors.New("原来的本地仓库已移除，请断开后重新连接。")
		}
		return "", nil
	}
	if branch != c.Branch {
		return "", fmt.Errorf("当前分支是 %s，请先确认同步分支。", branch)
	}
	if origin != "" && identity(origin) != identity(c.URL) {
		return "", errors.New("现有仓库的 origin 指向其他地址，已停止同步。")
	}
	h, err := e.head()
	if err == nil && !first && h != e.state.Head {
		return "", errors.New("本地分支已被其他程序改变。请检查 Git 历史后断开并重新预览。")
	}
	return h, err
}
func (e *engine) target(c config) string {
	if e.transport != nil {
		return e.transport(c.URL)
	}
	return c.URL
}
func (e *engine) fetch(c config) (string, error) {
	ref := "refs/heads/" + c.Branch
	url := e.target(c)
	refs, err := e.run("ls-remote", "--heads", url)
	if err != nil {
		return "", err
	}
	// A typo or a failed login must not leave a new vault stuck on a
	// non-existent branch. Check the remote before initializing the folder.
	if refs != "" && !strings.Contains("\n"+refs+"\n", "\t"+ref+"\n") {
		return "", errors.New("仓库中没有此分支，请核对分支名。")
	}
	if _, err := os.Lstat(filepath.Join(e.root, ".git")); os.IsNotExist(err) {
		if e.state.Config != nil {
			return "", errors.New("本地仓库已移除。")
		}
		if _, err := e.run("init", "-q", "-b", c.Branch, "--template=", "."); err != nil {
			return "", err
		}
	}
	if refs == "" {
		if e.state.Remote != "" {
			return "", errors.New("远端分支已删除，已暂停同步。")
		}
		return "", nil
	}
	for _, line := range strings.Split(refs, "\n") {
		value, name, _ := strings.Cut(line, "\t")
		if name != ref {
			continue
		}
		if !oid.MatchString(value) {
			return "", errors.New("无法识别远端版本。")
		}
		if e.state.Remote == value {
			return value, nil
		}
		if _, err = e.run("fetch", "--no-tags", "--no-recurse-submodules", url, ref); err != nil {
			return "", err
		}
		remote, err := e.run("rev-parse", "--verify", "FETCH_HEAD^{commit}")
		if err != nil || remote != value {
			return "", errors.New("下载时远端版本已改变，请重试。")
		}
		if e.state.Remote != "" {
			if _, _, err = e.command(nil, "merge-base", "--is-ancestor", e.state.Remote, remote); err != nil {
				return "", errors.New("远端历史已被改写，请先核对仓库。")
			}
		}
		return remote, nil
	}
	return "", errors.New("仓库中没有此分支，请核对分支名。")
}
