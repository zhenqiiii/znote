package main

import (
	"bufio"
	"bytes"
	"crypto/sha1"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"unicode/utf8"
)

const maxFile = 100 * 1024 * 1024

type tree map[string]string

func paths(trees ...tree) []string {
	names := map[string]bool{}
	for _, t := range trees {
		for p := range t {
			names[p] = true
		}
	}
	list := make([]string, 0, len(names))
	for k := range names {
		list = append(list, k)
	}
	sort.Strings(list)
	return list
}

var reserved = regexp.MustCompile(`(?i)^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$`)

func ignored(p string) bool {
	for _, piece := range strings.Split(strings.ToLower(p), "/") {
		if strings.HasPrefix(piece, ".") && piece != ".gitignore" || piece == "thumbs.db" || piece == "desktop.ini" || strings.HasPrefix(piece, "~$") || strings.HasSuffix(piece, "~") || strings.HasSuffix(piece, ".tmp") || strings.HasSuffix(piece, ".swp") {
			return true
		}
	}
	return false
}
func validPath(p string) bool {
	if !utf8.ValidString(p) || p == "" || strings.ContainsAny(p, "\\:*?\"<>|") || !filepath.IsLocal(filepath.FromSlash(p)) {
		return false
	}
	for _, ch := range p {
		if ch < 32 || ch == 127 {
			return false
		}
	}
	for _, piece := range strings.Split(p, "/") {
		if piece == "" || strings.HasSuffix(piece, ".") || strings.HasSuffix(piece, " ") || reserved.MatchString(piece) || strings.EqualFold(piece, ".git") {
			return false
		}
	}
	return true
}
func checkNames(t tree) error {
	seen := map[string]string{}
	for name := range t {
		if !validPath(name) || ignored(name) {
			return fmt.Errorf("仓库包含不支持的文件 %q。请使用专用的笔记仓库。", name)
		}
		for p := name; p != "."; p = filepath.ToSlash(filepath.Dir(p)) {
			k := strings.ToLower(p)
			if prev, ok := seen[k]; ok && prev != p || p != name && t[p] != "" {
				return fmt.Errorf("文件名或大小写冲突：%s", p)
			}
			seen[k] = p
		}
	}
	return nil
}
func (e *engine) files(commit string) (tree, error) {
	t := tree{}
	if commit == "" {
		return t, nil
	}
	out, _, err := e.command(nil, "ls-tree", "-r", "-z", "-l", commit)
	if err != nil {
		return nil, err
	}
	for _, line := range strings.Split(string(out), "\x00") {
		if line == "" {
			continue
		}
		info, name, _ := strings.Cut(line, "\t")
		var mode, kind, hash string
		var size int64
		if _, err = fmt.Sscan(info, &mode, &kind, &hash, &size); err != nil || mode != "100644" || kind != "blob" || !oid.MatchString(hash) || size > maxFile {
			return nil, fmt.Errorf("不支持链接、可执行文件、子仓库或过大的文件：%s", name)
		}
		t[name] = hash
	}
	return t, checkNames(t)
}
func (e *engine) inspect(p string) (os.FileInfo, error) {
	path := e.root
	parts := strings.Split(p, "/")
	for i, part := range parts {
		path = filepath.Join(path, part)
		info, err := os.Lstat(path)
		if err != nil {
			return nil, err
		}
		if info.Mode()&os.ModeSymlink != 0 || i < len(parts)-1 && !info.IsDir() || i == len(parts)-1 && !info.Mode().IsRegular() {
			return nil, fmt.Errorf("为保护其他目录，未同步链接或特殊路径：%s", p)
		}
		if i < len(parts)-1 {
			if _, err := os.Lstat(filepath.Join(path, ".git")); !os.IsNotExist(err) {
				return nil, fmt.Errorf("发现嵌套仓库：%s", p)
			}
		} else {
			return info, nil
		}
	}
	return nil, errors.New("无效的文件路径。")
}

// Hash complete file bytes in one Git process. Never stage a directory, apply
// clean/smudge filters or translate line endings.
func (e *engine) snapshot() (tree, error) {
	out, _, err := e.command(nil, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
	if err != nil {
		return nil, err
	}
	var names []string
	var input bytes.Buffer
	for _, name := range strings.Split(string(out), "\x00") {
		if name == "" || ignored(name) {
			continue
		}
		if !validPath(name) {
			return nil, fmt.Errorf("无法在两端安全使用该路径：%q", name)
		}
		info, err := e.inspect(name)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if info.Size() > maxFile {
			return nil, fmt.Errorf("%s 超过 100 MiB，未上传。请移出或使用 .gitignore 排除。", name)
		}
		names = append(names, name)
		input.WriteString(name + "\n")
	}
	t := tree{}
	if len(names) > 0 {
		ids, _, err := e.command(input.Bytes(), "hash-object", "-w", "--no-filters", "--stdin-paths")
		if err != nil {
			return nil, err
		}
		values := strings.Fields(string(ids))
		if len(values) != len(names) {
			return nil, errors.New("读取文件时目录有变化，请重试。")
		}
		for i, name := range names {
			t[name] = values[i]
		}
	}
	return t, checkNames(t)
}
func (e *engine) blob(hash string) ([]byte, error) {
	if hash == "" {
		return nil, nil
	}
	b, _, err := e.command(nil, "cat-file", "blob", hash)
	return b, err
}
func (e *engine) writeTree(t tree) (string, error) {
	if err := checkNames(t); err != nil {
		return "", err
	}
	temp, err := os.MkdirTemp(e.dir, "index-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(temp)
	e.index = filepath.Join(temp, "index")
	defer func() { e.index = "" }()
	var data bytes.Buffer
	for _, p := range paths(t) {
		fmt.Fprintf(&data, "100644 %s\t%s\x00", t[p], p)
	}
	if _, _, err = e.command(data.Bytes(), "update-index", "-z", "--index-info"); err != nil {
		return "", err
	}
	return e.run("write-tree")
}

func (e *engine) commit(t tree, message string, parents ...string) (string, error) {
	id, err := e.writeTree(t)
	if err != nil {
		return "", err
	}
	args := []string{"commit-tree", id, "-m", message}
	for _, parent := range parents {
		if parent != "" {
			args = append(args, "-p", parent)
		}
	}
	return e.run(args...)
}

// Write the index under Git's normal exclusive lock and compare the old ref
// before advancing it. No checkout, hard reset or force push.
func (e *engine) advance(old, next string) error {
	if old == next {
		return nil
	}
	index := filepath.Join(e.root, ".git", "index")
	lock := index + ".lock"
	f, err := os.OpenFile(lock, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return errors.New("Git 正被使用，请稍后再试。")
	}
	f.Close()
	defer os.Remove(lock)
	if _, _, err = e.command(nil, "diff", "--no-ext-diff", "--cached", "--quiet", "--"); err != nil {
		return errors.New("暂存区发生了变化，请先处理其他 Git 操作。")
	}
	temp, err := os.MkdirTemp(e.dir, "index-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(temp)
	e.index = filepath.Join(temp, "index")
	if next == "" {
		_, err = e.run("read-tree", "--empty")
	} else {
		_, err = e.run("read-tree", next)
	}
	e.index = ""
	if err != nil {
		return err
	}
	content, err := os.ReadFile(filepath.Join(temp, "index"))
	if err != nil {
		return err
	}
	if err = os.WriteFile(lock, content, 0600); err != nil {
		return err
	}
	if next == "" {
		_, err = e.run("update-ref", "-d", "HEAD", old)
	} else {
		_, err = e.run("update-ref", "HEAD", next, old)
	}
	if err != nil {
		return err
	}
	if err = os.Rename(lock, index); err != nil {
		if old == "" {
			_, _ = e.run("update-ref", "-d", "HEAD", next)
		} else {
			_, _ = e.run("update-ref", "HEAD", old, next)
		}
		return err
	}
	return nil
}

// Verify the bytes that were actually moved aside against the Git blob ID.
func unchanged(root *os.Root, path, id string) bool {
	f, err := root.Open(path)
	if err != nil {
		return false
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil || !st.Mode().IsRegular() || st.Size() > maxFile {
		return false
	}
	h := sha1.New()
	fmt.Fprintf(h, "blob %d\x00", st.Size())
	n, err := io.Copy(h, f)
	return err == nil && n == st.Size() && fmt.Sprintf("%x", h.Sum(nil)) == id
}

// One Git process for a whole clone. Stream attachments to temporary files
// before touching the live directory, rather than buffering the vault in RAM.
func (e *engine) stage(root *os.Root, dir string, paths []string, t tree) error {
	var ids bytes.Buffer
	for _, p := range paths {
		if t[p] != "" {
			ids.WriteString(t[p] + "\n")
		}
	}
	if ids.Len() == 0 {
		return nil
	}
	reader, writer := io.Pipe()
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _, err := e.stream(ids.Bytes(), writer, "cat-file", "--batch")
		writer.CloseWithError(err)
	}()
	defer func() { reader.Close(); <-done }()
	input := bufio.NewReader(reader)
	for i, p := range paths {
		if t[p] == "" {
			continue
		}
		header, err := input.ReadString('\n')
		if err != nil {
			return err
		}
		var id, kind string
		var size int64
		if _, err = fmt.Sscan(header, &id, &kind, &size); err != nil || id != t[p] || kind != "blob" || size < 0 || size > maxFile {
			return errors.New("仓库文件校验失败。")
		}
		f, err := root.OpenFile(filepath.Join(dir, fmt.Sprintf("new-%d", i)), os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0600)
		if err != nil {
			return err
		}
		_, err = io.CopyN(f, input, size)
		closed := f.Close()
		if err != nil {
			return err
		}
		if closed != nil {
			return closed
		}
		if b, err := input.ReadByte(); err != nil || b != '\n' {
			return errors.New("下载内容不完整。")
		}
	}
	if _, err := input.ReadByte(); err != io.EOF {
		return errors.New("读取仓库内容失败。")
	}
	return nil
}

func (e *engine) install(before, after tree, commit func() error) (err error) {
	var changed []string
	for _, p := range paths(before, after) {
		if before[p] != after[p] {
			changed = append(changed, p)
		}
	}
	if len(changed) == 0 {
		return commit()
	}
	// Move originals into a recovery directory on the same volume. Both the
	// original bytes and the new files remain available until the ref is durable.
	tmp, err := os.MkdirTemp(filepath.Join(e.root, ".git"), "znote-apply-")
	if err != nil {
		return err
	}
	root, err := os.OpenRoot(e.root)
	if err != nil {
		return err
	}
	defer root.Close()
	rel, _ := filepath.Rel(e.root, tmp)
	type edit struct{ path, backup, source string }
	moves := []edit{}
	defer func() {
		if err != nil {
			keep := false
			slices.Reverse(moves)
			for _, m := range moves {
				if m.source != "" {
					a, ea := root.Lstat(m.path)
					b, eb := root.Lstat(m.source)
					if ea == nil && eb == nil && os.SameFile(a, b) {
						if unchanged(root, m.path, after[filepath.ToSlash(m.path)]) {
							_ = root.Remove(m.path)
						}
					}
				}
				if m.backup != "" {
					if restore := root.Link(m.backup, m.path); restore != nil {
						err = fmt.Errorf("文件被其他程序修改。备份位置：%s", tmp)
						keep = true
					}
				}
			}
			if keep {
				return
			}
		}
		os.RemoveAll(tmp)
	}()
	if err = e.stage(root, rel, changed, after); err != nil {
		return err
	}
	for i, p := range changed {
		info, statErr := e.inspect(p)
		if before[p] == "" && !os.IsNotExist(statErr) || before[p] != "" && statErr != nil {
			return fmt.Errorf("本地文件已改变或被忽略，请检查 %s 后重试。", p)
		}
		name := filepath.FromSlash(p)
		m := edit{path: name}
		mode := os.FileMode(0644)
		if before[p] != "" {
			mode = info.Mode().Perm()
			m.backup = filepath.Join(rel, fmt.Sprintf("old-%d", i))
			if err = root.Rename(name, m.backup); err != nil {
				return err
			}
			moves = append(moves, m)
			if !unchanged(root, m.backup, before[p]) {
				return fmt.Errorf("同步期间 %s 已改变，未覆盖新内容。", p)
			}
		} else {
			moves = append(moves, m)
		}
		if after[p] == "" {
			continue
		}
		if err = root.MkdirAll(filepath.Dir(name), 0755); err != nil {
			return err
		}
		source := filepath.Join(rel, fmt.Sprintf("new-%d", i))
		if err = root.Chmod(source, mode); err != nil {
			return err
		}
		if err = root.Link(source, name); err != nil {
			return fmt.Errorf("无法安全写入 %s，请检查名称、权限与文件系统。", p)
		}
		moves[len(moves)-1].source = source
	}
	return commit()
}
