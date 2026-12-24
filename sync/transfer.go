package main

import (
	"errors"
	"regexp"
	"strings"
)

// Only fixed messages and numeric protocol codes may reach the window or log.
// Raw Git output can contain credential helper output, paths and private URLs.
type transferError struct {
	message      string
	retryable    bool
	authRejected bool
}

func (e *transferError) Error() string { return e.message }

var httpStatus = regexp.MustCompile(`\b(?:http(?:/[0-9.]+)?\s+|returned error:\s*)([45][0-9]{2})\b`)
var curlStatus = regexp.MustCompile(`\bcurl\s+([0-9]{1,3})\b`)

func networkFailure(op, detail string) *transferError {
	detail = strings.ToLower(detail)
	contains := func(keys ...string) bool {
		for _, key := range keys {
			if strings.Contains(detail, key) {
				return true
			}
		}
		return false
	}
	stage := map[string]string{"ls-remote": "读取仓库", "fetch": "下载", "push": "上传"}[op]
	httpCode, curlCode, code := "", "", ""
	if m := curlStatus.FindStringSubmatch(detail); m != nil {
		curlCode = m[1]
		code = "（curl " + curlCode + "）"
	}
	if m := httpStatus.FindStringSubmatch(detail); m != nil {
		httpCode = m[1]
		code = "（HTTP " + httpCode + "）"
	}
	problem := &transferError{}
	var help string
	switch {
	case contains("non-fast-forward", "fetch first", "[rejected]", "cannot lock ref"):
		help = "仓库已有新的修改，请重新同步。"
	case httpCode == "413" || contains("gh001", "exceeds github's file size limit"):
		help = "仓库拒绝了过大的文件或上传请求，请检查附件大小。"
	case contains("gh013", "gh006", "[remote rejected]", "protected branch", "pre-receive hook declined"):
		help = "仓库拒绝了修改，请检查分支保护和仓库规则。"
	case contains("host key verification", "host identification has changed"):
		help = "无法验证 GitHub 的 SSH 主机身份，请先核对主机密钥。"
	case contains("publickey"):
		help = "GitHub 没有接受本机的 SSH 密钥，请检查密钥和仓库权限。"
	case httpCode == "403" || contains("write access to repository not granted", "denied to "):
		if op == "push" {
			help = "GitHub 拒绝了写入，请检查当前账号对仓库的写入权限。"
		} else {
			help = "GitHub 拒绝了访问，请检查当前账号的仓库权限。"
		}
	case httpCode == "404" || contains("repository not found"):
		help = "找不到仓库，请核对仓库地址和当前账号的访问权限。"
	case contains("authentication failed", "could not read username", "could not read password", "invalid username", "terminal prompts disabled", "permission denied", "credential manager", "gh auth login"):
		help = "Git 未能登录 GitHub，请先完成 HTTPS 授权，或使用已授权的 SSH 地址。"
	case op == "push" && httpCode == "401":
		// A rejected upload alone doesn't mean the user is signed out.
		problem.retryable = true
		problem.authRejected = true
		help = "这次上传请求未通过身份验证。若已完成 HTTPS 授权，可在「同步设置」中切换到 SSH。"
	case httpCode == "401":
		help = "仓库访问未通过身份验证，请检查 HTTPS 授权。"
	case httpCode == "407" || curlCode == "5" || contains("could not resolve proxy"):
		help = "无法通过代理连接 GitHub，请检查代理设置。"
	case curlCode == "60" || contains("certificate", "ssl peer"):
		help = "无法验证 GitHub 的证书，请检查系统时间和网络设置。"
	case curlCode == "6" || curlCode == "7" || contains("could not resolve host", "failed to connect", "could not resolve hostname"):
		help = "无法连接 GitHub，请检查网络和代理设置。"
	case httpCode == "429" || contains("rate limit"):
		help = "请求过于频繁，请稍后重试。"
	case contains("operation timed out", "connection timed out") || curlCode == "28":
		help = "连接超时，请稍后重试。"
	case httpCode == "400" || httpCode == "408" || httpCode == "411" || httpCode == "417" || httpCode == "500" || httpCode == "502" || httpCode == "503" || httpCode == "504" ||
		(httpCode == "" && (curlCode == "16" || curlCode == "18" || curlCode == "52" || curlCode == "55" || curlCode == "56" || curlCode == "92" ||
			contains("rpc failed", "http/2 stream", "unexpected disconnect", "remote end hung up", "early eof", "broken pipe", "connection reset", "empty reply from server", "send failure", "recv failure"))):
		problem.retryable = true
		help = "传输中断，请稍后重试。"
	default:
		help = "请检查网络连接后重试。"
	}
	problem.message = stage + "失败" + code + "。" + help
	return problem
}

// Git may lose the server's reply after it has already updated the branch.
// Verify the branch first. Only repeat a retryable HTTPS transfer, once,
// with the same commit and normal fast-forward protections.
func (e *engine) upload(c config, head string) error {
	args := []string{"push", "--porcelain", e.target(c), head + ":refs/heads/" + c.Branch}
	interactive := e.interactive
	defer func() { e.interactive = interactive }()
	https := strings.HasPrefix(c.URL, "https://")
	const buffered = "http.postBuffer=8388608"
	var flags []string
	// First sync usually includes all attachments. Avoid a separate probe and
	// a chunked POST for modest batches without changing global Git settings.
	if https && e.state.Remote == "" {
		flags = []string{"-c", buffered}
	}
	for attempt := 0; ; attempt++ {
		_, _, err := e.invoke(nil, nil, flags, args...)
		var failure *transferError
		if !errors.As(err, &failure) || !failure.retryable || !https {
			return err
		}
		// Only the initial attempt may open a login prompt or wait for login.
		e.interactive = false
		tip, checkErr := e.remoteTip(c)
		if checkErr != nil {
			return err
		}
		if tip == head {
			return nil
		}
		if tip == "" && e.state.Remote != "" {
			return errors.New("远端分支已删除，已暂停同步。")
		}
		if tip != "" && tip != e.state.Remote {
			if _, _, ancestorErr := e.command(nil, "merge-base", "--is-ancestor", tip, head); ancestorErr != nil {
				return errors.New("仓库已有新的修改，请重新同步。")
			}
		}
		if attempt > 0 {
			return err
		}
		if current, checkErr := e.check(c, false); checkErr != nil || current != head {
			return errors.New("本地仓库已改变，请检查后重新同步。")
		}
		flags = []string{"-c", "http.version=HTTP/1.1", "-c", buffered}
		if failure.authRejected {
			// Ask Git's configured helper for credentials before the first
			// request on the new connection. Znote never handles the secret.
			flags = append(flags, "-c", "http.proactiveAuth=basic")
		}
	}
}

// Persist only sanitized transfer failures, under the workspace lock.
func (e *engine) recordFailure(err error) error {
	var failure *transferError
	if e.state.Config != nil && errors.As(err, &failure) {
		_ = e.record(failure.Error())
	}
	return err
}
