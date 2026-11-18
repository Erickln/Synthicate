//go:build !windows

package launcher

import (
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"syscall"
)

// Job is a no-op outside Windows (helpers are stopped on exit; tests and development only).
type Job struct{}

func NewJob() (*Job, error)          { return &Job{}, nil }
func (j *Job) Add(*os.Process) error { return nil }
func (j *Job) Close()                {}

func childAttr() *syscall.SysProcAttr { return &syscall.SysProcAttr{Setpgid: true} }

func StartDetached(bin string, args []string, logPath string) (int, error) {
	logf, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return 0, err
	}
	defer logf.Close()
	cmd := exec.Command(bin, args...)
	cmd.Stdout, cmd.Stderr = logf, logf
	cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
	if err := cmd.Start(); err != nil {
		return 0, err
	}
	pid := cmd.Process.Pid
	_ = cmd.Process.Release()
	return pid, nil
}

func ProcessIs(pid int, name string) bool {
	if pid <= 0 || syscall.Kill(pid, 0) != nil {
		return false
	}
	raw, err := os.ReadFile("/proc/" + strconv.Itoa(pid) + "/cmdline")
	if err != nil {
		return runtime.GOOS != "linux" // no /proc (macOS): trust the pid
	}
	return strings.Contains(strings.ToLower(strings.SplitN(string(raw), "\x00", 2)[0]), strings.ToLower(name))
}

func KillPID(pid int) { _ = syscall.Kill(pid, syscall.SIGTERM) }

func OpenBrowser(url string) error {
	if runtime.GOOS == "darwin" {
		return exec.Command("open", url).Start()
	}
	return exec.Command("xdg-open", url).Start()
}

const ExeSuffix = ""

// RestrictToUser makes dir private to the current user.
func RestrictToUser(dir string) error {
	if err := os.Chmod(dir, 0o700); err != nil {
		return err
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	for _, e := range entries {
		if !e.IsDir() {
			_ = os.Chmod(dir+"/"+e.Name(), 0o600)
		}
	}
	return nil
}
