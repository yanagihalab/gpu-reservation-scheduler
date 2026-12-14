"""Read active GPU process ownership and track opt-in job progress."""

from collections import defaultdict, deque
from datetime import datetime, timezone
from pathlib import Path
import csv
import json
import pwd
import socket
import struct
import subprocess
import time

PROGRESS_SOCKET = "\0gpu-reservations-progress"
PROGRESS_FRESHNESS_SECONDS = 120
MAX_ETA_SECONDS = 30 * 24 * 60 * 60
MAX_PROCESSES = 128
PEER_CREDENTIALS = struct.Struct("3i")


def active_processes(indices):
    result = subprocess.run(
        ["nvidia-smi", "--query-compute-apps=gpu_uuid,pid", "--format=csv,noheader,nounits"],
        capture_output=True,
        text=True,
        check=True,
        timeout=3,
    )
    devices_by_pid = defaultdict(set)
    for row in csv.reader(result.stdout.splitlines(), skipinitialspace=True):
        if not row or row == ["No running processes found"]:
            continue
        uuid, pid_text = (value.strip() for value in row)
        pid = int(pid_text)
        if pid < 1 or uuid not in indices:
            raise ValueError("unrecognized GPU compute process")
        devices_by_pid[pid].add(indices[uuid])
    if len(devices_by_pid) > MAX_PROCESSES:
        raise ValueError("too many concurrent GPU processes")
    return devices_by_pid


def process_identity(pid):
    """Return kernel UID and start time so reused PIDs cannot inherit progress."""
    proc = Path("/proc") / str(pid)
    try:
        uid_line = next(line for line in (proc / "status").read_bytes().splitlines() if line.startswith(b"Uid:"))
        # stat field 2 can contain spaces and parentheses. Field 22 follows the last closing parenthesis.
        stat_fields = (proc / "stat").read_bytes().rpartition(b")")[2].split()
        return int(uid_line.split()[1]), int(stat_fields[19])
    except (OSError, IndexError, StopIteration, ValueError):
        return None


def account_name(uid):
    try:
        name = pwd.getpwuid(uid).pw_name
    except (KeyError, OSError):
        return None
    if not name or len(name) > 128 or not name.isprintable() or name != name.strip():
        return None
    return name


def utc_iso(moment):
    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


class ProgressReceiver:
    def __init__(self):
        self.history = {}
        self.listener = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
        try:
            self.listener.setsockopt(socket.SOL_SOCKET, socket.SO_PASSCRED, 1)
            self.listener.bind(PROGRESS_SOCKET)
            self.listener.setblocking(False)
        except (AttributeError, OSError):
            self.listener.close()
            raise

    def receive(self, identities):
        # Bound work per GPU sample, including when a local process sends malformed updates.
        now = time.monotonic()
        self.history = {
            identity: history
            for identity, history in self.history.items()
            if identities.get(identity[0]) == identity[1:] and now - history[-1][0] <= PROGRESS_FRESHNESS_SECONDS
        }
        for _ in range(256):
            try:
                data, ancillary, flags, _ = self.listener.recvmsg(128, socket.CMSG_SPACE(PEER_CREDENTIALS.size))
            except BlockingIOError:
                break
            if flags & (socket.MSG_TRUNC | socket.MSG_CTRUNC):
                continue
            for level, kind, credentials in ancillary:
                if level == socket.SOL_SOCKET and kind == socket.SCM_CREDENTIALS and len(credentials) == PEER_CREDENTIALS.size:
                    pid, uid, _ = PEER_CREDENTIALS.unpack(credentials)
                    identity = identities.get(pid)
                    if identity is not None and uid == identity[0]:
                        self._record((pid, *identity), data, now)

    def _record(self, identity, data, now):
        try:
            done, total = json.loads(data)
        except (UnicodeError, ValueError, TypeError):
            return
        if type(done) is not int or type(total) is not int or not 0 <= done <= total <= 10**12 or total < 1:
            return

        track = self.history.setdefault(identity, deque(maxlen=16))
        if track and (total != track[-1][2] or done < track[-1][1]):
            track.clear()
        if track and done == track[-1][1]:
            return

        point = (now, done, total)
        if track and now - track[-1][0] < 1:
            track[-1] = point
        else:
            track.append(point)
        while len(track) > 2 and now - track[0][0] > PROGRESS_FRESHNESS_SECONDS:
            track.popleft()

    def estimated_finish(self, identity):
        track = self.history.get(identity)
        if not track or len(track) < 2:
            return None
        first_at, first_done, _ = track[0]
        last_at, done, total = track[-1]
        elapsed = last_at - first_at
        if elapsed < 3 or done <= first_done or done >= total:
            return None
        since_progress = time.monotonic() - last_at
        remaining = (total - done) * elapsed / (done - first_done) - since_progress
        if since_progress > PROGRESS_FRESHNESS_SECONDS or not 0 < remaining <= MAX_ETA_SECONDS:
            return None
        return utc_iso(datetime.fromtimestamp(time.time() + remaining, tz=timezone.utc))


def process_sample(indices, progress):
    devices_by_pid = active_processes(indices)
    identities = {pid: process_identity(pid) for pid in devices_by_pid}
    if progress is not None:
        progress.receive(identities)

    processes = []
    for pid, gpus in sorted(devices_by_pid.items()):
        identity = identities[pid]
        user = account_name(identity[0]) if identity is not None else None
        eta = progress.estimated_finish((pid, *identity)) if progress is not None and identity is not None else None
        processes.append({"pid": pid, "user": user, "gpus": sorted(gpus), "eta": eta})
    return processes
