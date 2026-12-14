"""Report completed work from a running Python GPU process on the GPU host."""

import json
import socket

PROGRESS_SOCKET = "\0gpu-reservations-progress"


def report_progress(completed, total):
    """Report integer step counts. Returns False if the collector is unavailable."""
    if type(completed) is not int or type(total) is not int or not 1 <= total <= 10**12 or not 0 <= completed <= total:
        return False
    payload = json.dumps([completed, total]).encode("ascii")
    try:
        with socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM) as client:
            client.setblocking(False)
            client.sendto(payload, PROGRESS_SOCKET)
    except OSError:
        return False
    return True
