#!/usr/bin/env python3
"""Issue reservation-page sign-in codes to verified GPU host login accounts."""

import os
from pathlib import Path
import pwd
import re
import socket
import stat
import struct
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.request import build_opener

from gpu_http import RefuseRedirect, configured_connection, post_json

SOCKET_NAME = "\0gpu-reservations-sign-in"
PEER_CREDENTIALS = struct.Struct("iII")
CODE = re.compile(r"[A-Za-z0-9_-]{27}")
SYNC_INTERVAL = 60


def configured_home_roots():
    values = os.environ.get("GPU_ACCESS_HOME_ROOTS", "").split(":")
    roots = tuple(Path(value) for value in values)
    if any(not root.is_absolute() or ".." in root.parts or root == Path("/") for root in roots):
        raise ValueError("GPU_ACCESS_HOME_ROOTS must contain colon-separated absolute account directory roots")
    return tuple(dict.fromkeys(roots))


def personal_account(uid, home_roots):
    if uid < 1000:
        return None
    try:
        account = pwd.getpwuid(uid)
        home = Path(account.pw_dir)
        if home.parent not in home_roots or home.name != account.pw_name:
            return None
        if not account.pw_shell or Path(account.pw_shell).name in {"false", "nologin"}:
            return None
        details = home.lstat()
        if not stat.S_ISDIR(details.st_mode) or details.st_uid != uid:
            return None
    except (KeyError, OSError):
        return None
    return {"uid": uid, "username": home.name}


def members(home_roots):
    accounts = {}
    for root in home_roots:
        with os.scandir(root) as entries:
            for home in entries:
                try:
                    details = home.stat(follow_symlinks=False)
                except FileNotFoundError:
                    continue
                if not stat.S_ISDIR(details.st_mode):
                    continue
                account = personal_account(details.st_uid, home_roots)
                if account and account["username"] == home.name:
                    accounts[details.st_uid] = account
    return sorted(accounts.values(), key=lambda account: account["username"])


def post(opener, origin, headers, operation, body):
    return post_json(
        opener, f"{origin}/api/access/{operation}", headers, body,
        timeout=5, response_limit=8192,
    )


def issue(connection, opener, origin, headers, home_roots, last_request):
    credentials = connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, PEER_CREDENTIALS.size)
    _, uid, _ = PEER_CREDENTIALS.unpack(credentials)
    identity = personal_account(uid, home_roots)
    if not identity:
        return "このGPUサーバーのアカウントには利用資格がありません。"
    now = time.monotonic()
    if now - last_request.get(uid, float("-inf")) < 2:
        return "数秒おいてから再度実行してください。"
    last_request[uid] = now
    try:
        code = post(opener, origin, headers, "issue", identity)["code"]
        if not isinstance(code, str) or not CODE.fullmatch(code):
            raise ValueError("invalid code payload")
        return code
    except HTTPError as error:
        return "利用資格を確認できません。" if error.code == 403 else "ログインコードを取得できませんでした。"
    except (KeyError, OSError, URLError, ValueError):
        return "ログインコードを取得できませんでした。"


def main():
    try:
        home_roots = configured_home_roots()
        origin, headers = configured_connection("GPU_ACCESS_BROKER_KEY", "X-GPU-Access-Key")
    except ValueError as error:
        print(f"GPU access broker configuration: {error}", file=sys.stderr)
        return 2
    opener = build_opener(RefuseRedirect())
    last_request = {}
    next_sync = 0
    sync_error_reported = False
    first_sync = True
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as listener:
        listener.bind(SOCKET_NAME)
        listener.listen(24)
        listener.settimeout(1)
        while True:
            now = time.monotonic()
            if now >= next_sync:
                try:
                    eligible = members(home_roots)
                    post(opener, origin, headers, "sync", {"members": eligible})
                    if first_sync or sync_error_reported:
                        print("GPU access membership synchronized.", flush=True)
                    first_sync = False
                    sync_error_reported = False
                    next_sync = now + SYNC_INTERVAL
                    last_request = {
                        uid: last_request[uid]
                        for uid in (entry["uid"] for entry in eligible)
                        if uid in last_request
                    }
                except (OSError, URLError, ValueError) as error:
                    if not sync_error_reported:
                        status = error.code if isinstance(error, HTTPError) else type(error).__name__
                        print(f"GPU access membership sync failed: {status}", file=sys.stderr, flush=True)
                    sync_error_reported = True
                    next_sync = now + 10
            try:
                connection, _ = listener.accept()
            except socket.timeout:
                continue
            with connection:
                connection.settimeout(2)
                try:
                    line = issue(connection, opener, origin, headers, home_roots, last_request)
                    connection.sendall((line + "\n").encode("utf-8"))
                except OSError:
                    continue


if __name__ == "__main__":
    raise SystemExit(main())
