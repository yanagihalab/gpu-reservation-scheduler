"""Configure outbound HTTPS and JSON requests for GPU host services."""

import json
import os
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request


class RefuseRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, file, code, message, headers, new_url):
        return None


def configured_connection(key_variable, key_header):
    origin_variable = "GPU_SCHEDULER_ORIGIN"
    if origin_variable not in os.environ:
        origin_variable = "GPU_TELEMETRY_SITE_URL"
    url = os.environ.get(origin_variable, "")
    try:
        origin = urlsplit(url)
        port = origin.port
    except ValueError as error:
        raise ValueError(f"{origin_variable} must be an HTTPS origin") from error
    if (
        any(char.isspace() for char in url)
        or origin.scheme != "https"
        or not origin.hostname
        or port == 0
        or origin.username is not None
        or origin.password is not None
        or origin.path not in ("", "/")
        or "?" in url
        or "#" in url
    ):
        raise ValueError(f"{origin_variable} must be an HTTPS origin")

    key = os.environ.get(key_variable)
    if not key:
        raise ValueError(f"{key_variable} is required")

    headers = {"Content-Type": "application/json", key_header: key}
    return url.rstrip("/"), headers


def post_json(opener, url, headers, data, *, timeout, response_limit):
    body = json.dumps(data).encode("utf-8")
    request = Request(url, data=body, headers=headers, method="POST")
    with opener.open(request, timeout=timeout) as response:
        received = response.read(response_limit + 1)
    if len(received) > response_limit:
        raise ValueError("scheduler response exceeded the size limit")
    payload = json.loads(received)
    if not isinstance(payload, dict):
        raise ValueError("scheduler response must be a JSON object")
    return payload
