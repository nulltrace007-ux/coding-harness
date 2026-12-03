#!/usr/bin/env python3
"""Offline regression checks for enforceable skill tool permissions and ranged reads."""
import json
import os
import shutil
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
HARNESS = ROOT / "harness" / "index.js"


def assistant_tool(name, arguments, call_id):
    return {
        "role": "assistant",
        "content": None,
        "tool_calls": [{
            "id": call_id,
            "type": "function",
            "function": {"name": name, "arguments": json.dumps(arguments)},
        }],
    }


def assistant_text(text):
    return {"role": "assistant", "content": text}


class MockServer:
    def __init__(self, replies):
        self.replies = list(replies)
        self.requests = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(length).decode("utf-8"))
                outer.requests.append(body)
                index = len(outer.requests) - 1
                message = outer.replies[index] if index < len(outer.replies) else assistant_text("MOCK_DEFAULT")
                response = {
                    "choices": [{
                        "index": 0,
                        "message": message,
                        "finish_reason": "tool_calls" if message.get("tool_calls") else "stop",
                    }],
                    "usage": {"prompt_tokens": 10, "completion_tokens": 5},
                }
                raw = json.dumps(response).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.base_url = f"http://127.0.0.1:{self.server.server_address[1]}/v1"

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)


def run_case(replies, prompt, files=None):
    with tempfile.TemporaryDirectory(prefix="harness-skill-test-") as directory:
        work = Path(directory)
        for relative, content in (files or {}).items():
            target = work / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

        mock = MockServer(replies)
        env = os.environ.copy()
        env.update({
            "LLM_BASE_URL": mock.base_url,
            "LLM_API_KEY": "offline-test-key",
            "LLM_MODEL": "offline-test-model",
        })
        try:
            completed = subprocess.run(
                ["node", str(HARNESS), "-p", prompt],
                cwd=work,
                env=env,
                text=True,
                capture_output=True,
                timeout=20,
            )
            return completed, mock.requests, work
        finally:
            mock.close()


review_skill = """---
name: code-review
description: Read-only source code review.
allowed-tools: read_file
---
Review $ARGUMENTS. Use read_file only.
"""

# 1) Manual slash loading advertises only read_file and enforces that policy.
completed, requests, work = run_case(
    [
        assistant_tool("read_file", {"path": "sample.txt"}, "read-ok"),
        assistant_tool("run_command", {"command": "touch SHOULD_NOT_EXIST"}, "run-denied"),
        assistant_text("MANUAL_SKILL_DONE"),
    ],
    "/code-review sample.txt",
    {
        "skills/code-review/SKILL.md": review_skill,
        "sample.txt": "alpha\nbeta\ngamma\n",
    },
)
assert completed.returncode == 0, completed.stderr
first_tools = [item["function"]["name"] for item in requests[0].get("tools", [])]
assert first_tools == ["read_file"], first_tools
second_tool_result = next(m for m in requests[2]["messages"] if m.get("tool_call_id") == "run-denied")
assert "not permitted" in second_tool_result["content"].lower(), second_tool_result
assert not (work / "SHOULD_NOT_EXIST").exists()
assert "MANUAL_SKILL_DONE" in completed.stdout
print("PASS: manual skill advertises only allowed tools and blocks a disallowed command")

# 2) Model-initiated use_skill changes the tool set on the next model request.
completed, requests, work = run_case(
    [
        assistant_tool("use_skill", {"name": "code-review"}, "load-skill"),
        assistant_tool("run_command", {"command": "touch AUTO_SHOULD_NOT_EXIST"}, "auto-run-denied"),
        assistant_text("AUTO_SKILL_DONE"),
    ],
    "Please use the code-review skill to inspect sample.txt.",
    {
        "skills/code-review/SKILL.md": review_skill,
        "sample.txt": "source line\n",
    },
)
assert completed.returncode == 0, completed.stderr
first_tools = [item["function"]["name"] for item in requests[0].get("tools", [])]
second_tools = [item["function"]["name"] for item in requests[1].get("tools", [])]
assert "use_skill" in first_tools, first_tools
assert second_tools == ["read_file"], second_tools
result = next(m for m in requests[2]["messages"] if m.get("tool_call_id") == "auto-run-denied")
assert "not permitted" in result["content"].lower(), result
assert not (work / "AUTO_SHOULD_NOT_EXIST").exists()
assert "AUTO_SKILL_DONE" in completed.stdout
print("PASS: automatic skill loading restricts tools for the subsequent agent turn")

# 3) read_file line ranges return only the requested numbered lines.
completed, requests, _work = run_case(
    [
        assistant_tool("read_file", {"path": "sample.txt", "start_line": 2, "end_line": 3}, "range-read"),
        assistant_text("RANGE_DONE"),
    ],
    "Read lines 2-3 from sample.txt.",
    {"sample.txt": "one\ntwo\nthree\nfour\n"},
)
assert completed.returncode == 0, completed.stderr
result = next(m for m in requests[1]["messages"] if m.get("tool_call_id") == "range-read")["content"]
assert "2 | two" in result and "3 | three" in result, result
assert "1 | one" not in result and "4 | four" not in result, result
print("PASS: read_file supports numbered line-range reads")
