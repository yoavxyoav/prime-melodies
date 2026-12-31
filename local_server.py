"""Local static server and ChatGPT-powered natural-language controls."""
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib import request, error, parse
from chatgpt_auth import Connection, load, save
from primus_service import configured, health, run_turn, validate_turn
import json
import os
import re
import select
import socket
import secrets
import subprocess
import sys
import threading
import time
import webbrowser

PORTS = (8765, 8247)
HEALTH = "prime-melodies-local-v2"


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        # The callback URL contains a short-lived authorization code.
        if self.path.startswith(("/auth/callback", "/api/voice/")):
            return
        super().log_message(format, *args)

    def json_reply(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = parse.urlsplit(self.path).path
        if path == "/.prime-melodies-health":
            body = HEALTH.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        elif path == "/api/ai-health":
            auth = self.server.auth
            self.json_reply(200, health(load("primus.json"), auth))
        elif path == "/auth/callback":
            try:
                self.server.auth.finish(parse.parse_qs(parse.urlsplit(self.path).query))
                with self.server.connection_lock:
                    save({**load("primus.json"), "provider": "subscription"}, "primus.json")
            except (error.HTTPError, error.URLError, ValueError, KeyError, TypeError, OSError):
                self.server.auth.error = "Could not complete ChatGPT sign-in. Try again."
            self.send_response(303)
            self.send_header("Location", "/?ask-ai=1")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
        else:
            super().do_GET()

    def do_POST(self):
        if self.path not in ("/api/auth/start", "/api/ai-connection", "/api/ai-command", "/api/voice/open", "/api/voice/read", "/api/voice/finish", "/api/voice/cancel"):
            return self.json_reply(404, {"error": "Unknown endpoint."})
        host = self.headers.get("Host")
        allowed_hosts = {f"{name}:{self.server.server_port}" for name in ("127.0.0.1", "localhost")}
        if host not in allowed_hosts or self.headers.get("Origin") != f"http://{host}":
            return self.json_reply(403, {"error": "Open Prime Melodies through its local launcher."})
        if self.path == "/api/auth/start":
            try:
                return self.json_reply(200, {"url": self.server.auth.start(self.server.server_port)})
            except OSError:
                return self.json_reply(500, {"error": "Could not save the local ChatGPT connection."})
        if not self.headers.get("Content-Type", "").startswith("application/json"):
            return self.json_reply(415, {"error": "Expected JSON."})
        if self.path.startswith("/api/voice/"):
            return self.voice_handoff()
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 250000:
                raise ValueError()
            data = json.loads(self.rfile.read(length))
            if self.path == "/api/ai-connection":
                try:
                    with self.server.connection_lock:
                        settings = configured(load("primus.json"), data, self.server.auth)
                        save(settings, "primus.json")
                    return self.json_reply(200, health(settings, self.server.auth))
                except (ValueError, OSError) as exc:
                    return self.json_reply(400, {"error": str(exc) if isinstance(exc, ValueError) else "Could not save the connection. Try again."})
            turn = validate_turn(data)
        except (ValueError, KeyError, TypeError):
            return self.json_reply(400, {"error": "Invalid request."})

        stream = "application/x-ndjson" in self.headers.get("Accept", "")
        if stream:
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Connection", "close")
            self.end_headers()
            self.close_connection = True

        def emit(event):
            self.wfile.write((json.dumps(event) + "\n").encode())
            self.wfile.flush()

        def progress(message):
            if stream:
                emit({"type": "progress", "message": message})

        def check_connection():
            # A steering message aborts the previous fetch. Close its model stream on
            # the next event, before spending more time on a superseded proposal.
            if stream and select.select([self.connection], [], [], 0)[0]:
                if not self.connection.recv(1, socket.MSG_PEEK):
                    raise ConnectionAbortedError()

        def reply(status, data):
            if stream:
                emit({"type": "error" if status >= 400 else "result", **data})
            else:
                self.json_reply(status, data)

        try:
            reply(200, run_turn(turn, load("primus.json"), self.server.auth, progress, check_connection))
        except (ConnectionAbortedError, BrokenPipeError, ConnectionResetError):
            return
        except (error.URLError, TimeoutError):
            reply(502, {"error": "Could not reach the model. Check the connection and try again."})
        except (ValueError, KeyError, TypeError) as exc:
            reply(502, {"error": str(exc)})


    def voice_handoff(self):
        try:
            length = int(self.headers.get("Content-Length", 0))
            if not 0 < length <= 8192:
                raise ValueError()
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError()
        except (ValueError, TypeError):
            return self.json_reply(400, {"error": "Invalid dictation request."})
        now = time.monotonic()
        sessions = self.server.voice_sessions
        with self.server.voice_lock:
            for key in list(sessions):
                if sessions[key]["expires"] <= now:
                    del sessions[key]
            if self.path == "/api/voice/open":
                if sys.platform != "darwin":
                    return self.json_reply(400, {"error": "Safari handoff requires a Mac."})
                if len(sessions) >= 12:
                    return self.json_reply(429, {"error": "Finish an open dictation first."})
                key = secrets.token_urlsafe(32)
                url = f"http://127.0.0.1:{self.server.server_port}/?primus-voice=1#{key}"
                try:
                    subprocess.run(["/usr/bin/open", "-a", "Safari", url], check=True, timeout=5)
                except (OSError, subprocess.SubprocessError):
                    return self.json_reply(503, {"error": "Safari could not open on this Mac."})
                sessions[key] = {"expires": now + 300, "result": None}
                return self.json_reply(200, {"ticket": key})
            key = data.get("ticket")
            entry = sessions.get(key) if isinstance(key, str) else None
            if not entry:
                return self.json_reply(410, {"error": "This dictation session has ended."})
            if self.path == "/api/voice/cancel":
                del sessions[key]
            elif self.path == "/api/voice/read":
                return self.json_reply(200, {"result": entry["result"]})
            else:
                words, action = data.get("text"), data.get("action")
                if not isinstance(words, str) or len(words) > 1000 or action not in ("edit", "send", "cancel"):
                    return self.json_reply(400, {"error": "Invalid dictation result."})
                if entry["result"] is None:
                    entry["result"] = {"text": words, "action": action}
            return self.json_reply(200, {})


def main():
    for port in PORTS:
        try:
            server = ThreadingHTTPServer(("127.0.0.1", port), Handler)
            break
        except OSError:
            continue
    else:
        raise SystemExit(f"Ports {', '.join(map(str, PORTS))} are unavailable.")
    url = f"http://127.0.0.1:{server.server_port}/"
    server.auth = Connection()
    server.connection_lock = threading.Lock()
    server.voice_sessions = {}
    server.voice_lock = threading.Lock()
    print(f"Prime Melodies is running at {url}", flush=True)
    print("Open Primus to connect your ChatGPT account.", flush=True)
    print("Keep this window open. Press Ctrl+C to stop the local server.", flush=True)
    if os.environ.get("PRIME_NO_BROWSER") != "1":
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
