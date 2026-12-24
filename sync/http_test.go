package main

import (
	"bytes"
	"fmt"
	"io"
	"math/rand"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
)

// Run real Git over loopback. The server can reject a streamed request or
// lose a response after receive-pack already updated the branch.
type gitServer struct {
	repo                    string
	pushes, streams         atomic.Int32
	attempts, challenges    atomic.Int32
	requireAuth, rejectOnce bool
	reject                  int
	rejectStream, loseReply bool
	competingPush           bool
}

func (s *gitServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	service := r.URL.Query().Get("service")
	if s.requireAuth {
		user, pass, ok := r.BasicAuth()
		if !ok || user != "tester" || pass != "fixture-only" {
			if service == "git-receive-pack" {
				s.challenges.Add(1)
			}
			w.Header().Set("WWW-Authenticate", `Basic realm="test"`)
			http.Error(w, "authentication required", 401)
			return
		}
	}
	args := []string{"--stateless-rpc"}
	if r.Method == "GET" {
		// Git may resend a POST itself on 401. Count the negotiations to
		// distinguish that from a second push started by Znote.
		if service == "git-receive-pack" {
			s.attempts.Add(1)
		}
		args = append(args, "--advertise-refs")
	} else {
		service = strings.TrimPrefix(r.URL.Path, "/")
	}
	if service != "git-receive-pack" && service != "git-upload-pack" {
		http.NotFound(w, r)
		return
	}
	var body []byte
	if r.Method == "POST" {
		body, _ = io.ReadAll(r.Body)
		if service == "git-receive-pack" && len(body) > 4 {
			s.pushes.Add(1)
			if len(r.TransferEncoding) > 0 {
				s.streams.Add(1)
				if s.rejectStream {
					http.Error(w, "content length required", 411)
					return
				}
			}
			if s.competingPush {
				if err := exec.Command("git", "-C", s.repo, "update-ref", "refs/heads/main", "refs/heads/other").Run(); err != nil {
					http.Error(w, "test fixture error", 500)
					return
				}
			}
			if s.reject != 0 && (!s.rejectOnce || s.attempts.Load() == 1) {
				http.Error(w, "upload declined", s.reject)
				return
			}
		}
	}
	args = append(args, s.repo)
	cmd := exec.Command("git", append([]string{strings.TrimPrefix(service, "git-")}, args...)...)
	cmd.Env = append(os.Environ(), "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL="+os.DevNull)
	cmd.Stdin = bytes.NewReader(body)
	out, err := cmd.Output()
	if err != nil {
		http.Error(w, "backend error", 500)
		return
	}
	if r.Method == "GET" {
		w.Header().Set("Content-Type", "application/x-"+service+"-advertisement")
		header := "# service=" + service + "\n"
		fmt.Fprintf(w, "%04x%s0000", 4+len(header), header)
	} else {
		if s.loseReply && service == "git-receive-pack" && len(body) > 4 {
			http.Error(w, "lost reply", 502)
			return
		}
		w.Header().Set("Content-Type", "application/x-"+service+"-result")
	}
	w.Write(out)
}

func (s *gitServer) prepare(t *testing.T, large bool) *engine {
	t.Helper()
	a, _, bare := devices(t)
	s.repo = bare
	t.Setenv("NO_PROXY", "127.0.0.1")
	t.Setenv("no_proxy", "127.0.0.1")
	srv := httptest.NewServer(s)
	t.Cleanup(srv.Close)
	a.transport = func(string) string { return srv.URL }
	if s.requireAuth {
		// Only the disposable client uses this helper. Never consult the OS keychain.
		git(t, a.root, "config", "--file", filepath.Join(a.dir, "test.gitconfig"), "credential.helper",
			`!f() { if test "$1" = get; then echo username=tester; echo password=fixture-only; fi; }; f`)
	}
	a.put(t, "记录.md", "初次同步")
	if large {
		addAttachments(t, a)
	}
	p := a.review(t, "preview")
	a.ok(t, request{Op: "apply", Token: p.ID, Manual: true})
	return a
}
func addAttachments(t *testing.T, a *engine) {
	src := rand.New(rand.NewSource(42))
	for i := 0; i < 48; i++ {
		b := make([]byte, 44_000)
		src.Read(b)
		a.put(t, fmt.Sprintf("图片/%d.png", i), string(b))
	}
}

func TestAuthenticatedUpload(t *testing.T) {
	s := gitServer{requireAuth: true, reject: 401, rejectOnce: true}
	a := s.prepare(t, true)
	r := a.handle(request{Op: "push", Manual: true})
	t.Logf("attempts=%d posts=%d streams=%d challenges=%d message=%q", s.attempts.Load(), s.pushes.Load(), s.streams.Load(), s.challenges.Load(), r.Error)
	if r.Error != "" || r.Head == "" || r.Remote != r.Head || r.Last == 0 || s.attempts.Load() != 2 || s.streams.Load() != 0 {
		t.Fatal("authenticated first upload did not recover")
	}
	if git(t, s.repo, "rev-parse", "main") != r.Head || git(t, s.repo, "rev-list", "--count", "main") != "1" || strings.Count(git(t, s.repo, "ls-tree", "-rz", "main"), "\x00") != 49 {
		t.Fatal("remote contents differ")
	}
}

func TestUploadMissingCredentials(t *testing.T) {
	s := gitServer{requireAuth: true}
	a := s.prepare(t, false)
	must(t, os.WriteFile(filepath.Join(a.dir, "test.gitconfig"), nil, 0600))
	r := a.handle(request{Op: "push", Manual: true})
	if !strings.Contains(r.Error, "HTTPS 授权") || s.pushes.Load() != 0 || s.challenges.Load() != 1 {
		t.Fatalf("unexpected authentication retry: %s, %d challenges", r.Error, s.challenges.Load())
	}
}

func TestStreamedUpload(t *testing.T) {
	s := gitServer{rejectStream: true}
	a := s.prepare(t, false)
	a.ok(t, request{Op: "push", Manual: true})
	addAttachments(t, a)
	p := a.review(t, "plan")
	a.ok(t, request{Op: "apply", Token: p.ID, Manual: true})
	r := a.handle(request{Op: "push", Manual: true})
	t.Logf("attempts=%d streamed=%d message=%q", s.pushes.Load(), s.streams.Load(), r.Error)
	if r.Error != "" || r.Remote == "" || r.Remote != r.Head || r.Last == 0 || s.streams.Load() != 1 || s.pushes.Load() != 3 {
		t.Fatal("upload did not recover")
	}
	if git(t, s.repo, "rev-parse", "main") != r.Head || git(t, s.repo, "rev-list", "--count", "main") != "2" || strings.Count(git(t, s.repo, "ls-tree", "-rz", "main"), "\x00") != 49 {
		t.Fatal("remote contents differ")
	}
	a.sync(t, "plan")
	if s.pushes.Load() != 3 {
		t.Fatal("unchanged notes pushed again")
	}
}
func TestLostResponse(t *testing.T) {
	s := gitServer{loseReply: true}
	a := s.prepare(t, false)
	r := a.handle(request{Op: "push", Manual: true})
	if r.Error != "" || r.Last == 0 || r.Remote != r.Head || s.pushes.Load() != 1 || git(t, s.repo, "rev-parse", "main") != r.Head {
		t.Fatalf("lost reply not reconciled: %s", r.Error)
	}
}
func TestRefusedUpload(t *testing.T) {
	for _, code := range []int{401, 403, 502} {
		t.Run(fmt.Sprint(code), func(t *testing.T) {
			s := gitServer{reject: code, requireAuth: code == 401}
			a := s.prepare(t, false)
			r := a.handle(request{Op: "push", Manual: true})
			want := int32(1)
			if code == 401 || code == 502 {
				want = 2
			}
			if !strings.Contains(r.Error, "上传") || !strings.Contains(r.Error, fmt.Sprint(code)) || s.attempts.Load() != want {
				t.Fatalf("%d attempts, %s", s.attempts.Load(), r.Error)
			}
			status := a.ok(t, request{Op: "status"})
			if status.Remote != "" || status.Last != 0 || status.Head == "" || len(status.Log) == 0 || status.Log[0].Text != r.Error {
				t.Fatal("unexpected sync history")
			}
			a.get(t, "记录.md", "初次同步")
			if git(t, s.repo, "branch", "--list") != "" {
				t.Fatal("updated despite rejection")
			}
		})
	}
}

func TestUploadRace(t *testing.T) {
	s := gitServer{reject: 502, competingPush: true}
	a := s.prepare(t, false)
	other := t.TempDir()
	git(t, other, "init", "-b", "other")
	git(t, other, "commit", "--allow-empty", "-m", "another computer")
	git(t, other, "push", s.repo, "HEAD:refs/heads/other")
	r := a.handle(request{Op: "push", Manual: true})
	if !strings.Contains(r.Error, "新的修改") || s.pushes.Load() != 1 || r.Last != 0 || r.Remote != "" {
		t.Fatalf("competing update mishandled: %s", r.Error)
	}
	if git(t, s.repo, "rev-parse", "main") != git(t, other, "rev-parse", "HEAD") {
		t.Fatal("overwrote other computer")
	}
	a.get(t, "记录.md", "初次同步")
}

func TestSwitchProtocolAfterUploadFailure(t *testing.T) {
	s := gitServer{requireAuth: true, reject: 401}
	a := s.prepare(t, false)
	failed := a.handle(request{Op: "push", Manual: true})
	if !strings.Contains(failed.Error, "上传请求") || strings.Contains(failed.Error, "未能登录") {
		t.Fatalf("wrong reason: %s", failed.Error)
	}
	want := *failed.Config
	want.Paused, want.Idle = true, 10
	a.ok(t, request{Op: "settings", Config: want})
	const ssh = "git@github.com:example/notes.git"
	q := request{Op: "protocol", Config: want, Manual: true}
	auto := q
	auto.Manual = false
	a.fail(t, auto)
	other := q
	other.Config.URL = "https://github.com/example/other.git"
	a.fail(t, other)
	other = q
	other.Config.Branch = "other"
	a.fail(t, other)
	a.transport = func(url string) string {
		if url != ssh {
			t.Fatalf("unexpected target %q", url)
		}
		return filepath.Join(a.dir, "missing.git")
	}
	a.fail(t, q)
	if r := a.ok(t, request{Op: "status"}); *r.Config != want || r.Head != failed.Head {
		t.Fatal("failed switch changed the connection")
	}
	a.transport = func(url string) string {
		if url != ssh {
			t.Fatalf("unexpected target %q", url)
		}
		return s.repo
	}
	switched := a.ok(t, q)
	want.URL = ssh
	if *switched.Config != want || switched.Head != failed.Head || switched.Last != 0 || switched.Remote != "" || len(switched.Log) < 2 {
		t.Fatal("lost settings or history")
	}
	a.fail(t, q) // stale request must not switch back
	if git(t, a.root, "remote", "get-url", "origin") != options.URL || git(t, s.repo, "branch", "--list") != "" {
		t.Fatal("switch changed origin or uploaded files")
	}
	a.get(t, "记录.md", "初次同步")
	p := a.ok(t, request{Op: "plan", Manual: true}).Plan
	a.finish(t, p, nil)
	if git(t, s.repo, "rev-parse", "main") != failed.Head {
		t.Fatal("manual sync did not send original commit")
	}
	a.transport = func(url string) string {
		if url != options.URL {
			t.Fatalf("unexpected target %q", url)
		}
		return s.repo
	}
	q.Config = want
	back := a.ok(t, q)
	if back.Config.URL != options.URL || back.Remote != failed.Head || back.Last == 0 || !back.Config.Paused {
		t.Fatal("switching back lost sync state")
	}
}

func TestNetworkFailure(t *testing.T) {
	cases := []struct {
		op, git, want string
		retry         bool
	}{
		{"push", "error: RPC failed; HTTP 400 curl 22 The requested URL returned error: 400", "上传失败（HTTP 400）", true},
		{"push", "error: RPC failed; curl 92 HTTP/2 stream 3 was not closed cleanly", "上传失败（curl 92）", true},
		{"push", "error: RPC failed; HTTP 401 curl 22", "上传请求", true},
		{"push", "fatal: unable to access URL: The requested URL returned error: 401", "上传请求", true},
		{"push", "fatal: Authentication failed, HTTP 401", "HTTPS 授权", false},
		{"ls-remote", "HTTP 401", "HTTPS 授权", false},
		{"push", "remote: error: GH013: Repository rule violations found", "仓库规则", false},
		{"push", "fatal: unable to access URL: SSL certificate problem", "证书", false},
		{"push", "! HEAD:refs/heads/main [rejected] (fetch first)", "新的修改", false},
		{"ls-remote", "fatal: could not read Username for 'https://github.com': terminal prompts disabled", "HTTPS 授权", false},
		{"ls-remote", "Permission denied (publickey).", "SSH 密钥", false},
		{"ls-remote", "remote: Repository not found.", "找不到仓库", false},
		{"fetch", "Could not resolve host: github.com", "下载失败", false},
		{"push", "remote: GH001: exceeds GitHub's file size limit; [remote rejected]", "附件大小", false},
		{"push", "unexpected problem", "上传失败", false},
	}
	for _, c := range cases {
		got := networkFailure(c.op, c.git+" https://user:SECRET@github.com/private/notes")
		if got.retryable != c.retry || !strings.Contains(got.Error(), c.want) || strings.Contains(got.Error(), "SECRET") || strings.Contains(got.Error(), "private/notes") {
			t.Errorf("%q: %+v", c.git, got)
		}
	}
}
