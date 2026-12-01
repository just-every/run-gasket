"""Run a local command under a subreaper in a Linux container without an init."""

import ctypes
import os
import signal
import sys


def main(command):
    if not sys.platform.startswith("linux") or not command:
        sys.exit("Usage on Linux: python3 scripts/with-linux-subreaper.py COMMAND [ARGS...]")

    pr_set_child_subreaper = 36  # linux/prctl.h
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(pr_set_child_subreaper, 1, 0, 0, 0) == -1:
        sys.exit(f"Could not become a child subreaper: {os.strerror(ctypes.get_errno())}")

    child = os.fork()
    if child == 0:
        try:
            os.execvp(command[0], command)
        except OSError as error:
            sys.exit(f"Could not start {command[0]}: {error.strerror}")

    def forward(signum, _frame):
        try:
            os.kill(child, signum)
        except ProcessLookupError:
            pass

    signal.signal(signal.SIGINT, forward)
    signal.signal(signal.SIGTERM, forward)
    while True:
        pid, status = os.wait()
        if pid == child:
            code = os.waitstatus_to_exitcode(status)
            return code if code >= 0 else 128 - code


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
