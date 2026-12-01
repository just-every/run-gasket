"""Run a local command under a child reaper in Linux containers."""
import ctypes
import os
import signal
import subprocess
import sys


def main(argv):
    if sys.platform != "linux" or not argv:
        sys.exit("Usage on Linux: python3 scripts/reap-local.py COMMAND [ARG ...]")

    # Some development containers use a PID 1 that never waits for orphaned
    # children. Linux reparents those descendants here so we can reap them.
    set_child_subreaper = 36  # PR_SET_CHILD_SUBREAPER
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(set_child_subreaper, 1, 0, 0, 0) != 0:
        sys.exit(f"Could not become a child reaper: {os.strerror(ctypes.get_errno())}")

    child = subprocess.Popen(argv)

    def forward(signum, _frame):
        try:
            os.kill(child.pid, signum)
        except ProcessLookupError:
            pass

    signal.signal(signal.SIGTERM, forward)
    signal.signal(signal.SIGINT, forward)
    while True:
        pid, status = os.wait()
        if pid == child.pid:
            code = os.waitstatus_to_exitcode(status)
            child.returncode = code
            return code if code >= 0 else 128 - code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
