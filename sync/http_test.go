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
	"strings"
	"sync/atomic"
	"testing"
)

// Run real Git over loopback. The server can reject a streamed request or
// lose a response after receive-pack already updated the branch.
type gitServer struct {
	repo                    string
	pushes, streams         atomic.Int32
	reject                  int
	rejectStream, loseReply bool
	competingPush           bool
}

func (s *gitServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	service := r.URL.Query().Get("service")
	args := []string{"--stateless-rpc"}
	if r.Method == "GET" {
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
			if s.reject != 0 {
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
	a.put(t, "记录.md", "初次同步")
	if large {
		src := rand.New(rand.NewSource(42))
		for i := 0; i < 48; i++ {
			b := make([]byte, 44_000)
			src.Read(b)
			a.put(t, fmt.Sprintf("图片/%d.png", i), string(b))
		}
	}
	p := a.review(t, "preview")
	a.ok(t, request{Op: "apply", Token: p.ID, Manual: true})
	return a
}
func TestStreamedUpload(t *testing.T) {
	s := gitServer{rejectStream: true}
	a := s.prepare(t, true)
	r := a.handle(request{Op: "push", Manual: true})
	t.Logf("attempts=%d streamed=%d message=%q", s.pushes.Load(), s.streams.Load(), r.Error)
	if r.Error != "" || r.Remote == "" || r.Remote != r.Head || r.Last == 0 || s.streams.Load() != 1 || s.pushes.Load() != 2 {
		t.Fatal("upload did not recover")
	}
	if git(t, s.repo, "rev-parse", "main") != r.Head || git(t, s.repo, "rev-list", "--count", "main") != "1" || strings.Count(git(t, s.repo, "ls-tree", "-rz", "main"), "\x00") != 49 {
		t.Fatal("remote contents differ")
	}
	a.sync(t, "plan")
	if s.pushes.Load() != 2 {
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
	for _, code := range []int{403, 502} {
		t.Run(fmt.Sprint(code), func(t *testing.T) {
			s := gitServer{reject: code}
			a := s.prepare(t, false)
			r := a.handle(request{Op: "push", Manual: true})
			want := int32(1)
			if code == 502 {
				want = 2
			}
			if !strings.Contains(r.Error, "上传") || !strings.Contains(r.Error, fmt.Sprint(code)) || s.pushes.Load() != want {
				t.Fatalf("%d pushes, %s", s.pushes.Load(), r.Error)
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

func TestNetworkFailure(t *testing.T) {
	cases := []struct {
		op, git, want string
		retry         bool
	}{
		{"push", "error: RPC failed; HTTP 400 curl 22 The requested URL returned error: 400", "上传失败（HTTP 400）", true},
		{"push", "error: RPC failed; curl 92 HTTP/2 stream 3 was not closed cleanly", "上传失败（curl 92）", true},
		{"push", "error: RPC failed; HTTP 401 curl 22", "HTTPS 授权", false},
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
		if got.interrupted != c.retry || !strings.Contains(got.Error(), c.want) || strings.Contains(got.Error(), "SECRET") || strings.Contains(got.Error(), "private/notes") {
			t.Errorf("%q: %+v", c.git, got)
		}
	}
}
