//go:build windows

package launcher

import (
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Job is a Windows Job Object set to kill every process in it when the last handle closes,
// i.e. when Synthicate.exe exits for any reason (Ctrl-C, closing the window, a crash).
type Job struct{ h windows.Handle }

func NewJob() (*Job, error) {
	h, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, err
	}
	info := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	info.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err := windows.SetInformationJobObject(h, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&info)), uint32(unsafe.Sizeof(info))); err != nil {
		_ = windows.CloseHandle(h)
		return nil, err
	}
	return &Job{h: h}, nil
}

func (j *Job) Add(p *os.Process) error {
	if j == nil {
		return nil
	}
	ph, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(p.Pid))
	if err != nil {
		return err
	}
	defer windows.CloseHandle(ph)
	return windows.AssignProcessToJobObject(j.h, ph)
}

// Close kills whatever is still in the job.
func (j *Job) Close() {
	if j != nil {
		_ = windows.CloseHandle(j.h)
	}
}

// Helpers share our console (Ctrl-C reaches them too) but never open their own window.
func childAttr() *syscall.SysProcAttr { return &syscall.SysProcAttr{HideWindow: true} }

const createBreakawayFromJob = 0x01000000

// StartDetached starts a program that outlives us (the tunnel, so the public link survives a
// restart): no console, its own process group, outside any job.
func StartDetached(bin string, args []string, logPath string) (int, error) {
	logf, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return 0, err
	}
	defer logf.Close()
	start := func(flags uint32) (int, error) {
		cmd := exec.Command(bin, args...)
		cmd.Stdout, cmd.Stderr = logf, logf
		cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: flags}
		if err := cmd.Start(); err != nil {
			return 0, err
		}
		pid := cmd.Process.Pid
		_ = cmd.Process.Release()
		return pid, nil
	}
	base := uint32(windows.CREATE_NEW_PROCESS_GROUP | windows.DETACHED_PROCESS)
	if pid, err := start(base | createBreakawayFromJob); err == nil {
		return pid, nil
	}
	return start(base) // our own job doesn't allow breaking away: it still runs, just not past us
}

// ProcessIs reports whether pid is alive and its program file is named like name (e.g. "cloudflared").
func ProcessIs(pid int, name string) bool {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, uint32(pid))
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)
	var code uint32
	if windows.GetExitCodeProcess(h, &code) != nil || code != 259 { // STILL_ACTIVE
		return false
	}
	buf := make([]uint16, windows.MAX_PATH)
	n := uint32(len(buf))
	if windows.QueryFullProcessImageName(h, 0, &buf[0], &n) != nil {
		return false
	}
	return strings.Contains(strings.ToLower(filepath.Base(windows.UTF16ToString(buf[:n]))), strings.ToLower(name))
}

// KillPID ends a process we started earlier (only after ProcessIs confirmed what it is).
func KillPID(pid int) {
	h, err := windows.OpenProcess(windows.PROCESS_TERMINATE, false, uint32(pid))
	if err != nil {
		return
	}
	defer windows.CloseHandle(h)
	_ = windows.TerminateProcess(h, 1)
}

// OpenBrowser opens url in the default browser.
func OpenBrowser(url string) error {
	return exec.Command("rundll32", "url.dll,FileProtocolHandler", url).Start()
}

// ExeSuffix is added to helper program names.
const ExeSuffix = ".exe"

// RestrictToUser makes dir (and what's in it) readable by the current Windows user only, e.g. the
// saved YouTube Music login (os.Chmod does nothing on Windows; the folder inherits "Users: read").
func RestrictToUser(dir string) error {
	u, err := user.Current()
	if err != nil {
		return err
	}
	// The folder: only this user, inherited by what's inside. (Folder-only flags like (OI)(CI)
	// must never be applied to the files themselves: that leaves a file with no access at all.)
	if err := icacls(dir, "/inheritance:r", "/grant:r", u.Username+":(OI)(CI)F", "/Q"); err != nil {
		return err
	}
	// The files: drop their own entries and take the folder's (private) ones.
	entries, _ := os.ReadDir(dir)
	for _, e := range entries {
		if err := icacls(filepath.Join(dir, e.Name()), "/reset", "/Q"); err != nil {
			return err
		}
	}
	return nil
}

func icacls(args ...string) error {
	cmd := exec.Command("icacls", args...)
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("icacls: %v: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}
