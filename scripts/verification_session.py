"""Cookie and CSRF handling for Chat2Flow HTTP acceptance scripts."""
from http.cookiejar import CookieJar
import json
from urllib.parse import urlencode
from urllib.request import build_opener, HTTPCookieProcessor, ProxyHandler, Request


def session():
    return build_opener(ProxyHandler({}), HTTPCookieProcessor(CookieJar()))


def session_info(client, base):
    with client.open(base + "/api/session", timeout=15) as response:
        return json.load(response)


def post_headers(client, base, content_type):
    return {"Origin": base.rstrip("/"), "X-CSRF-TOKEN": session_info(client, base)["csrf"], "Content-Type": content_type}


def sign_in(client, base, username, password, *, register=False):
    credentials = {"username": username, "password": password}
    if register:
        request = Request(base + "/api/session/register", data=json.dumps(credentials).encode(),
                          headers=post_headers(client, base, "application/json"))
        with client.open(request, timeout=15) as response:
            if response.status != 201:
                raise AssertionError(f"Registration returned HTTP {response.status}")
    request = Request(base + "/api/session/login", data=urlencode(credentials).encode(),
                      headers=post_headers(client, base, "application/x-www-form-urlencoded"))
    with client.open(request, timeout=15) as response:
        if response.status != 204:
            raise AssertionError(f"Login returned HTTP {response.status}")
    if session_info(client, base).get("username") != username:
        raise AssertionError("Login did not establish the expected reader session")
