#!/usr/bin/env python3
"""Get a one-time login code from the reservation service on this Linux GPU host."""

import argparse
import pwd
import re
import socket
import struct
import sys

SOCKET_NAME = "\0gpu-reservations-sign-in"
PEER_CREDENTIALS = struct.Struct("iII")
CODE = re.compile(r"[A-Za-z0-9_-]{27}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--broker-user", default="gpu-reservations", help="trusted service account on this host")
    options = parser.parse_args()

    if not hasattr(socket, "SO_PEERCRED"):
        print("このコマンドは予約サービスを導入した Linux GPU サーバー上で実行してください。", file=sys.stderr)
        return 1

    try:
        broker_uid = pwd.getpwnam(options.broker_user).pw_uid
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
            client.settimeout(15)
            client.connect(SOCKET_NAME)
            credentials = client.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, PEER_CREDENTIALS.size)
            _, peer_uid, _ = PEER_CREDENTIALS.unpack(credentials)
            if peer_uid != broker_uid:
                print("予約サービスの実行アカウントを確認できませんでした。", file=sys.stderr)
                return 1
            with client.makefile("rb") as response:
                line = response.readline(256)
        if not line.endswith(b"\n"):
            raise ValueError("incomplete response")
        message = line[:-1].decode("utf-8")
    except (KeyError, OSError, ValueError, struct.error):
        print("ログインコードを取得できませんでした。", file=sys.stderr)
        return 1

    if CODE.fullmatch(message):
        print(message)
        return 0
    if message.isprintable():
        print(message, file=sys.stderr)
    else:
        print("ログインコードを取得できませんでした。", file=sys.stderr)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
