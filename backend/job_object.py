"""Windows Job Object, console window hider, and .lnk shortcut resolver via ctypes."""

from __future__ import annotations

import ctypes
from ctypes import wintypes
import os
import subprocess
import time
from typing import Dict, List, Optional, Set

import psutil

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
user32 = ctypes.WinDLL("user32", use_last_error=True)
ole32 = ctypes.WinDLL("ole32", use_last_error=True)

# Win32 Constants
PROCESS_TERMINATE = 0x0001
PROCESS_SET_QUOTA = 0x0100
PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

JobObjectBasicProcessIdList = 3
JobObjectExtendedLimitInformation = 9

JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000

SW_HIDE = 0

# Processes we should NEVER kill or count if accidentally launched via ShellExecute URL
PROTECTED_PROCESS_NAMES = {
    "explorer.exe",
    "chrome.exe",
    "msedge.exe",
    "firefox.exe",
    "brave.exe",
    "opera.exe",
    "vivaldi.exe",
}


class IO_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("ReadOperationCount", ctypes.c_ulonglong),
        ("WriteOperationCount", ctypes.c_ulonglong),
        ("OtherOperationCount", ctypes.c_ulonglong),
        ("ReadTransferCount", ctypes.c_ulonglong),
        ("WriteTransferCount", ctypes.c_ulonglong),
        ("OtherTransferCount", ctypes.c_ulonglong),
    ]


class JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_longlong),
        ("PerJobUserTimeLimit", ctypes.c_longlong),
        ("LimitFlags", wintypes.DWORD),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", wintypes.DWORD),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", wintypes.DWORD),
        ("SchedulingClass", wintypes.DWORD),
    ]


class JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", JOBOBJECT_BASIC_LIMIT_INFORMATION),
        ("IoInfo", IO_COUNTERS),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


kernel32.CreateJobObjectW.argtypes = [wintypes.LPVOID, wintypes.LPCWSTR]
kernel32.CreateJobObjectW.restype = wintypes.HANDLE

kernel32.SetInformationJobObject.argtypes = [
    wintypes.HANDLE,
    ctypes.c_int,
    wintypes.LPVOID,
    wintypes.DWORD,
]
kernel32.SetInformationJobObject.restype = wintypes.BOOL

kernel32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
kernel32.AssignProcessToJobObject.restype = wintypes.BOOL

kernel32.QueryInformationJobObject.argtypes = [
    wintypes.HANDLE,
    ctypes.c_int,
    wintypes.LPVOID,
    wintypes.DWORD,
     ctypes.POINTER(wintypes.DWORD),
]
kernel32.QueryInformationJobObject.restype = wintypes.BOOL

kernel32.TerminateJobObject.argtypes = [wintypes.HANDLE, wintypes.UINT]
kernel32.TerminateJobObject.restype = wintypes.BOOL

kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel32.OpenProcess.restype = wintypes.HANDLE

kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
kernel32.CloseHandle.restype = wintypes.BOOL


class WinJobObject:
    """Wraps a Windows Job Object to track and terminate an entire process tree,
    including detached child processes spawned via `start` inside a batch script.
    """

    def __init__(self) -> None:
        self._handle: Optional[int] = kernel32.CreateJobObjectW(None, None)
        if not self._handle:
            raise ctypes.WinError(ctypes.get_last_error())

        # Ensure if the dashboard backend itself exits/crashes, managed jobs are cleaned up.
        # Notice we DO NOT enable BREAKAWAY flags so `start` children stay inside the job.
        info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        ok = kernel32.SetInformationJobObject(
            self._handle,
            JobObjectExtendedLimitInformation,
            ctypes.byref(info),
            ctypes.sizeof(info),
        )
        if not ok:
            err = ctypes.get_last_error()
            self.close()
            raise ctypes.WinError(err)

    @property
    def is_open(self) -> bool:
        return bool(self._handle)

    def assign_process_tree(self, root_pid: int) -> None:
        """Assign root_pid and any already-spawned children to this Job Object."""
        if not self._handle:
            return

        pids_to_assign: List[int] = [root_pid]
        try:
            proc = psutil.Process(root_pid)
            for child in proc.children(recursive=True):
                pids_to_assign.append(child.pid)
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            pass

        for pid in pids_to_assign:
            self._assign_single_pid(pid)

    def _assign_single_pid(self, pid: int) -> bool:
        if not self._handle:
            return False
        h_proc = kernel32.OpenProcess(
            PROCESS_SET_QUOTA | PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION,
            False,
            pid,
        )
        if not h_proc:
            return False
        try:
            return bool(kernel32.AssignProcessToJobObject(self._handle, h_proc))
        finally:
            kernel32.CloseHandle(h_proc)

    def get_raw_pids(self) -> List[int]:
        """Query the kernel for all PIDs currently associated with this Job Object."""
        if not self._handle:
            return []

        max_pids = 256
        while max_pids <= 16384:
            class _PID_LIST(ctypes.Structure):
                _fields_ = [
                    ("NumberOfAssignedProcesses", wintypes.DWORD),
                    ("NumberOfProcessIdsInList", wintypes.DWORD),
                    ("ProcessIdList", ctypes.c_size_t * max_pids),
                ]

            buf = _PID_LIST()
            ret_len = wintypes.DWORD(0)
            ok = kernel32.QueryInformationJobObject(
                self._handle,
                JobObjectBasicProcessIdList,
                ctypes.byref(buf),
                ctypes.sizeof(buf),
                ctypes.byref(ret_len),
            )
            if ok:
                count = int(buf.NumberOfProcessIdsInList)
                return [int(buf.ProcessIdList[i]) for i in range(count)]

            err = ctypes.get_last_error()
            # ERROR_MORE_DATA == 234
            if err == 234:
                max_pids *= 2
                continue
            return []
        return []

    def get_active_processes(self, exclude_SystemConhost: bool = True) -> List[psutil.Process]:
        """Return alive psutil.Process objects in this job, filtering out protected browsers
        and standalone console host helper processes if no real app processes remain.
        """
        raw_pids = self.get_raw_pids()
        if not raw_pids:
            return []

        alive: List[psutil.Process] = []
        conhosts: List[psutil.Process] = []
        for pid in raw_pids:
            try:
                p = psutil.Process(pid)
                if not p.is_running():
                    continue
                status = p.status()
                if status == psutil.STATUS_ZOMBIE:
                    continue
                name_lower = p.name().lower()
                if name_lower in PROTECTED_PROCESS_NAMES:
                    continue
                if name_lower in ("conhost.exe", "openconsole.exe"):
                    conhosts.append(p)
                else:
                    alive.append(p)
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue

        # Only include conhost in metrics if real processes are alive and caller wants all,
        # or omit conhost from liveness check so orphaned conhost doesn't fake liveness.
        if not exclude_SystemConhost and alive:
            return alive + conhosts
        return alive

    @staticmethod
    def _norm_cmd(text: str) -> str:
        return " ".join(text.strip().lower().split())

    @classmethod
    def _matches_exempt(cls, proc: psutil.Process, exempt_rules: List[str]) -> bool:
        if not exempt_rules:
            return False
        try:
            exe = os.path.normcase(os.path.normpath(proc.exe()))
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            exe = ""
        try:
            cmdline = cls._norm_cmd(" ".join(proc.cmdline() or []))
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            cmdline = ""

        for raw in exempt_rules:
            rule = raw.strip()
            if not rule:
                continue
            norm_rule_cmd = cls._norm_cmd(rule.strip('"'))
            if cmdline and cmdline == norm_rule_cmd:
                return True
            if exe and os.path.normcase(os.path.normpath(rule.strip('"'))) == exe:
                return True
        return False

    def clear_kill_on_close(self) -> None:
        """Clear JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE so surviving exempt processes
        are not killed by the kernel when this Job handle is closed.
        """
        if not self._handle:
            return
        info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
        info.BasicLimitInformation.LimitFlags = 0
        kernel32.SetInformationJobObject(
            self._handle,
            JobObjectExtendedLimitInformation,
            ctypes.byref(info),
            ctypes.sizeof(info),
        )

    def terminate_and_wait(
        self,
        timeout: float = 8.0,
        exempt_paths: Optional[List[str]] = None,
    ) -> List[int]:
        """Kill every non-exempt process in the job and block until all non-exempt
        processes are dead. Returns PIDs of surviving exempt processes.
        """
        if not self._handle:
            return []

        exempt_rules: List[str] = [
            p.strip() for p in (exempt_paths or []) if p and p.strip()
        ]

        raw_pids = self.get_raw_pids()
        has_protected_or_exempt = False
        procs_by_pid: Dict[int, psutil.Process] = {}
        direct_exempt_pids: Set[int] = set()

        for pid in raw_pids:
            try:
                p = psutil.Process(pid)
                if p.name().lower() in PROTECTED_PROCESS_NAMES:
                    has_protected_or_exempt = True
                elif self._matches_exempt(p, exempt_rules):
                    has_protected_or_exempt = True
                    direct_exempt_pids.add(pid)
                else:
                    procs_by_pid[pid] = p
            except (psutil.NoSuchProcess, psutil.AccessDenied):
                continue

        # Propagate Bypass to all descendants of directly bypassed processes
        exempt_pids_set: Set[int] = set(direct_exempt_pids)
        if direct_exempt_pids:
            changed = True
            while changed:
                changed = False
                for pid, p in list(procs_by_pid.items()):
                    try:
                        if p.ppid() in exempt_pids_set and pid not in exempt_pids_set:
                            exempt_pids_set.add(pid)
                            procs_by_pid.pop(pid, None)
                            changed = True
                    except (psutil.NoSuchProcess, psutil.AccessDenied):
                        continue

        exempt_pids = sorted(exempt_pids_set)
        procs_to_kill = procs_by_pid

        if not has_protected_or_exempt:
            # Atomic kernel-level termination of the entire Job Object
            kernel32.TerminateJobObject(self._handle, 1)
        else:
            # Disarm KILL_ON_JOB_CLOSE so Bypass/protected processes survive handle close
            self.clear_kill_on_close()
            for p in procs_to_kill.values():
                try:
                    p.kill()
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    pass

        # Strictly wait until all non-protected, non-bypassed processes in this job are gone
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            remaining = []
            for p in self.get_active_processes(exclude_SystemConhost=False):
                if p.pid in exempt_pids_set or self._matches_exempt(p, exempt_rules):
                    continue
                try:
                    if p.ppid() in exempt_pids_set:
                        exempt_pids_set.add(p.pid)
                        continue
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    pass
                remaining.append(p)
            if not remaining:
                break
            for p in remaining:
                try:
                    p.kill()
                except (psutil.NoSuchProcess, psutil.AccessDenied):
                    pass
            time.sleep(0.05)

        return exempt_pids

    def close(self) -> None:
        if self._handle:
            kernel32.CloseHandle(self._handle)
            self._handle = None

    def __del__(self) -> None:
        try:
            self.close()
        except Exception:
            pass


# ── Console Window Hider for `start` Child Processes ──────────────────────

WNDENUMPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
user32.EnumWindows.argtypes = [WNDENUMPROC, wintypes.LPARAM]
user32.EnumWindows.restype = wintypes.BOOL
user32.IsWindowVisible.argtypes = [wintypes.HWND]
user32.IsWindowVisible.restype = wintypes.BOOL
user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
user32.GetWindowThreadProcessId.restype = wintypes.DWORD
user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
user32.GetClassNameW.restype = ctypes.c_int
user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
user32.ShowWindow.restype = wintypes.BOOL

CONSOLE_WINDOW_CLASSES = {"ConsoleWindowClass", "PseudoConsoleWindow"}


def hide_console_windows_for_pids(target_pids: Set[int]) -> int:
    """Hide any visible classic console windows owned by PIDs in target_pids.
    Never touches GUI windows or browsers.
    """
    if not target_pids:
        return 0

    hidden_count = 0

    @WNDENUMPROC
    def _enum_cb(hwnd: int, _lparam: int) -> bool:
        nonlocal hidden_count
        if not user32.IsWindowVisible(hwnd):
            return True
        pid = wintypes.DWORD(0)
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value not in target_pids:
            return True

        cls_buf = ctypes.create_unicode_buffer(64)
        n = user32.GetClassNameW(hwnd, cls_buf, 64)
        if n > 0 and cls_buf.value in CONSOLE_WINDOW_CLASSES:
            user32.ShowWindow(hwnd, SW_HIDE)
            hidden_count += 1
        return True

    user32.EnumWindows(_enum_cb, 0)
    return hidden_count


# ── Windows .lnk Shortcut Resolver ────────────────────────────────────────

def resolve_lnk_batch(lnk_paths: List[str]) -> Dict[str, Dict[str, str]]:
    """Resolve one or more .lnk shortcut files into TargetPath, WorkingDirectory, Arguments.
    Uses a single fast hidden PowerShell WScript.Shell invocation for 100% Unicode compatibility.
    """
    if not lnk_paths:
        return {}

    ps_script = (
        "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
        "$sh = New-Object -ComObject WScript.Shell; "
        "$res = @{}; "
        "$input | ForEach-Object { "
        "  $p = $_.Trim(); "
        "  if ($p -and (Test-Path -LiteralPath $p)) { "
        "    try { "
        "      $s = $sh.CreateShortcut($p); "
        "      $res[$p] = @{ target = $s.TargetPath; cwd = $s.WorkingDirectory; args = $s.Arguments } "
        "    } catch {} "
        "  } "
        "}; "
        "$res | ConvertTo-Json -Compress"
    )
    try:
        startupinfo = subprocess.STARTUPINFO()
        startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        startupinfo.wShowWindow = SW_HIDE
        proc = subprocess.run(
            ["powershell.exe", "-NoProfile", "-NonInteractive", "-Command", ps_script],
            input="\n".join(lnk_paths),
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=5,
            startupinfo=startupinfo,
            creationflags=subprocess.CREATE_NO_WINDOW,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            import json

            data = json.loads(proc.stdout.strip())
            if isinstance(data, dict):
                return data
    except Exception:
        pass
    return {}


def build_clean_child_env() -> str:
    """Build a null-terminated environment block for winpty.PTY.spawn,
    stripping the dashboard's own Python virtualenv so managed batch files use
    the system's real Python/PATH just as if launched from Explorer.
    """
    env = dict(os.environ)
    venv_dir = env.pop("VIRTUAL_ENV", None)
    env.pop("VIRTUAL_ENV_PROMPT", None)
    env.pop("PYTHONHOME", None)

    if venv_dir and "PATH" in env:
        venv_scripts = os.path.normcase(os.path.normpath(os.path.join(venv_dir, "Scripts")))
        cleaned_parts = []
        for part in env["PATH"].split(os.pathsep):
            norm = os.path.normcase(os.path.normpath(part.strip('"')))
            if norm != venv_scripts:
                cleaned_parts.append(part)
        env["PATH"] = os.pathsep.join(cleaned_parts)

    # Sort keys case-insensitively as required by Windows CreateProcessW environment blocks
    items = sorted(env.items(), key=lambda kv: kv[0].upper())
    return "\0".join(f"{k}={v}" for k, v in items if k) + "\0\0"
