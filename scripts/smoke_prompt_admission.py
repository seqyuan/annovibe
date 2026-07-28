#!/usr/bin/env python3
import json
import os
import sys
from urllib.request import Request, urlopen


def main() -> int:
    base_url = os.environ.get("ANNOVIBE_SMOKE_URL", "http://localhost:30141")
    auth_token = os.environ.get("ANNOVIBE_SMOKE_AUTH_TOKEN")
    cookie_name = os.environ.get("ANNOVIBE_SMOKE_AUTH_COOKIE", "annovibe-auth-30141")
    headers = {"Cookie": f"{cookie_name}={auth_token}"} if auth_token else {}
    request = Request(f"{base_url}/api/smoke/prompt-admission", headers=headers)
    with urlopen(request, timeout=30) as response:
        body = json.loads(response.read().decode("utf-8"))
        if response.status != 200:
            raise AssertionError(f"prompt admission smoke failed: HTTP {response.status}: {body}")
    if not body.get("passed"):
        raise AssertionError(f"prompt admission assertions failed: {body}")
    print("prompt admission smoke passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
