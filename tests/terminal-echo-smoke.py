#!/usr/bin/env python3
"""Check that interactive input is echoed in a real pseudo-terminal.

Uses only the Python standard library and a local mock Chat Completions server.
It does not contact an LLM provider or consume API quota.
"""

import http.server
import json
import os
import pty
import select
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[1]
HARNESS_SOURCE = REPO_ROOT / "harness" / "index.js"
INPUT_MARKER = "VISIBLE_CHAT_INPUT_123"
RESPONSE_MARKER = "CHAT_RESPONSE_OK"


class MockHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        json.loads(self.rfile.read(length))
        payload = json.dumps({
            "choices": [{
                "message": {"role": "assistant", "content": RESPONSE_MARKER},
                "finish_reason": "stop",
            }],
            "usage": {"prompt_tokens": 1, "completion_tokens": 1},
        }).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def main():
    server = http.server.HTTPServer(("127.0.0.1", 0), MockHandler)
    server_thread = threading.Thread(target=server.serve_forever, daemon=True)
    server_thread.start()

    output = bytearray()
    process = None
    master_fd = None

    try:
        with tempfile.TemporaryDirectory(prefix="harness-echo-test-") as temp_dir:
            project = Path(temp_dir)
            harness_dir = project / "harness"
            harness_dir.mkdir()
            shutil.copy2(HARNESS_SOURCE, harness_dir / "index.js")

            master_fd, slave_fd = pty.openpty()
            env = os.environ.copy()
            env.update({
                "LLM_BASE_URL": f"http://127.0.0.1:{server.server_port}/v1",
                "LLM_API_KEY": "local-test-key",
                "LLM_MODEL": "local-mock-model",
            })

            process = subprocess.Popen(
                ["node", "harness/index.js"],
                cwd=project,
                env=env,
                stdin=slave_fd,
                stdout=slave_fd,
                stderr=slave_fd,
                close_fds=True,
            )
            os.close(slave_fd)

            def collect(seconds):
                deadline = time.monotonic() + seconds
                while time.monotonic() < deadline:
                    ready, _, _ = select.select([master_fd], [], [], 0.1)
                    if not ready:
                        continue
                    try:
                        output.extend(os.read(master_fd, 4096))
                    except OSError:
                        break

            collect(0.3)
            os.write(master_fd, (INPUT_MARKER + "\n").encode("utf-8"))
            collect(0.6)
            os.write(master_fd, b"/exit\n")
            collect(0.3)

            text = output.decode("utf-8", errors="replace")
            if INPUT_MARKER not in text:
                raise AssertionError("Typed chat input was not echoed by the terminal.")
            if RESPONSE_MARKER not in text:
                raise AssertionError("The local mock model response was not received.")
            print("PASS: typed chat input is visibly echoed.")
            print("PASS: interactive chat receives and displays the mock response.")
    finally:
        if process is not None and process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait(timeout=3)
        if master_fd is not None:
            os.close(master_fd)
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(f"FAIL: {error}")
        raise SystemExit(1)
