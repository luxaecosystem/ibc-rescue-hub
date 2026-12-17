#!/usr/bin/env python3
"""Isolated, zero-dependency HTTP streaming backend for LUXA IBC Rescue Terminal.

Runs strictly allowlisted IBC Rescue commands (no arbitrary shell execution)
on behalf of https://rescue.luxaecosystem.xyz/.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOST = os.environ.get("IBC_TERM_HOST", "127.0.0.1")
PORT = int(os.environ.get("IBC_TERM_PORT", "8787"))
WORK_DIR = Path(__file__).resolve().parent.parent
CLI_SCRIPT = WORK_DIR / "scripts" / "ibc_rescue_cli.py"
START_TIME = time.time()

ALLOWED_ORIGINS = {
    "https://rescue.luxaecosystem.xyz",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
}

BECH32_RE = re.compile(r"^[a-z0-9]{2,20}1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{20,80}$")
CHAIN_LIST_RE = re.compile(r"^[a-z0-9_-]+(,[a-z0-9_-]+)*$")
SAFE_DENOM_RE = re.compile(r"^[a-zA-Z0-9/:._-]{1,128}$")
PREFIX_RE = re.compile(r"^[a-z0-9]{2,20}$")


def emit(wfile, tone: str, text: str) -> None:
    line = json.dumps({"tone": tone, "text": text}) + "\n"
    wfile.write(line.encode("utf-8"))
    wfile.flush()


class TerminalHandler(BaseHTTPRequestHandler):
    server_version = "LUXA-IBC-Terminal/1.0"

    def log_message(self, fmt: str, *args) -> None:  # quiet access log
        return

    def _cors_headers(self) -> None:
        origin = self.headers.get("Origin", "")
        allow = origin if origin in ALLOWED_ORIGINS else "https://rescue.luxaecosystem.xyz"
        self.send_header("Access-Control-Allow-Origin", allow)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Vary", "Origin")

    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self._cors_headers()
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        if self.path == "/api/health":
            usage = shutil.disk_usage(WORK_DIR)
            payload = json.dumps({
                "ok": True,
                "service": "luxa-ibc-terminal",
                "uptimeSec": int(time.time() - START_TIME),
                "diskFreeGB": round(usage.free / (1024**3), 2),
                "diskTotalGB": round(usage.total / (1024**3), 2),
            }).encode("utf-8")
            self.send_response(200)
            self._cors_headers()
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(payload)
            return

        self.send_response(404)
        self._cors_headers()
        self.end_headers()

    def do_POST(self) -> None:  # noqa: N802
        if self.path != "/api/exec":
            self.send_response(404)
            self._cors_headers()
            self.end_headers()
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(min(length, 4096)).decode("utf-8")
            body = json.loads(raw) if raw else {}
            cmd_str = str(body.get("command", "")).strip()
        except Exception:
            self.send_response(400)
            self._cors_headers()
            self.end_headers()
            return

        self.send_response(200)
        self._cors_headers()
        self.send_header("Content-Type", "application/x-ndjson; charset=utf-8")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()

        ok = self._dispatch(cmd_str)
        self.wfile.write((json.dumps({"done": True, "ok": ok}) + "\n").encode("utf-8"))
        self.wfile.flush()

    def _dispatch(self, cmd_str: str) -> bool:
        parts = cmd_str.split()
        if not parts:
            return True

        cmd = parts[0].lower()
        args = parts[1:]

        if cmd in ("help", "?"):
            emit(self.wfile, "live", "┌─ LUXA Server Terminal (Isolated Sandbox)")
            emit(self.wfile, "dim", "├─ scan <address> [--chains a,b,c]   Run Python ibc_rescue_cli.py on server")
            emit(self.wfile, "dim", "├─ hash <trace_path> <base_denom>    Compute ibc/<SHA256> on server")
            emit(self.wfile, "dim", "├─ status                            Show sandbox uptime & /mnt/experiments disk")
            emit(self.wfile, "dim", "└─ clear                             Clear terminal output")
            return True

        if cmd == "status":
            usage = shutil.disk_usage(WORK_DIR)
            up = int(time.time() - START_TIME)
            emit(self.wfile, "live", "┌─ Sandbox Status (/mnt/experiments)")
            emit(self.wfile, "ok", f"├─ python: {sys.version.split()[0]}")
            emit(self.wfile, "ok", f"├─ uptime: {up}s")
            emit(
                self.wfile,
                "tree",
                f"└─ disk: {usage.used / (1024**3):.2f} GB used / {usage.total / (1024**3):.2f} GB total",
            )
            return True

        if cmd == "hash":
            if len(args) < 2 or not SAFE_DENOM_RE.match(args[0]) or not SAFE_DENOM_RE.match(args[1]):
                emit(self.wfile, "bad", "Usage: hash <trace_path> <base_denom>")
                return False
            trace = f"{args[0].strip('/')}/{args[1]}"
            digest = hashlib.sha256(trace.encode("utf-8")).hexdigest().upper()
            emit(self.wfile, "dim", f"├─ trace: {trace}")
            emit(self.wfile, "ok", f"└─ denom: ibc/{digest}")
            return True

        if cmd == "scan":
            if not CLI_SCRIPT.exists():
                emit(self.wfile, "bad", "Server CLI script missing.")
                return False
            addr = None
            chains_arg = "luxa,osmosis,cosmoshub,akash"
            i = 0
            while i < len(args):
                a = args[i]
                if a == "--chains" and i + 1 < len(args):
                    if not CHAIN_LIST_RE.match(args[i + 1].lower()):
                        emit(self.wfile, "bad", "Invalid --chains format (use comma-separated lowercase names).")
                        return False
                    chains_arg = args[i + 1].lower()
                    i += 2
                    continue
                if BECH32_RE.match(a):
                    addr = a
                else:
                    emit(self.wfile, "bad", f"Invalid bech32 address: {a}")
                    return False
                i += 1

            if not addr:
                emit(self.wfile, "bad", "Usage: scan <bech32_address> [--chains luxa,osmosis,cosmoshub]")
                return False

            emit(self.wfile, "live", f"┌─ Running server CLI scan for {addr} ({chains_arg})...")
            proc = subprocess.Popen(
                [sys.executable, str(CLI_SCRIPT), addr, "--chains", chains_arg, "--timeout", "8"],
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                cwd=str(WORK_DIR),
            )
            assert proc.stdout is not None
            try:
                for raw_line in proc.stdout:
                    line = raw_line.rstrip("\r\n")
                    tone = "dim"
                    if "[READY]" in line or "READY" in line:
                        tone = "ok"
                    elif "[BLOCKED]" in line or "ERROR" in line:
                        tone = "bad"
                    elif "tx ibc-transfer" in line:
                        tone = "live"
                    emit(self.wfile, tone, line)
                rc = proc.wait(timeout=60)
                return rc == 0
            except subprocess.TimeoutExpired:
                proc.kill()
                emit(self.wfile, "bad", "└─ Scan timed out after 60s.")
                return False

        emit(self.wfile, "bad", f"Command not allowed in server sandbox: {cmd}. Type 'help'.")
        return False


def main() -> None:
    httpd = ThreadingHTTPServer((HOST, PORT), TerminalHandler)
    print(f"LUXA IBC Terminal Server listening on http://{HOST}:{PORT}", flush=True)
    httpd.serve_forever()


if __name__ == "__main__":
    main()
