#!/usr/bin/env node
"use strict";

// Offline regression test for Gemini's OpenAI-compatible thought signatures.
// Uses only Node.js built-ins; never contacts Google or consumes API quota.

const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");

const harnessSource = path.resolve(__dirname, "..", "harness", "index.js");
const tempProject = fs.mkdtempSync(path.join(os.tmpdir(), "coding-harness-gemini-signature-"));
const signature = "MOCK-GEMINI-THOUGHT-SIGNATURE-DO-NOT-ALTER";
let requestCount = 0;
let signaturePreserved = false;
let toolResultsPreserved = false;

function sendJson(response, message) {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify({
    id: "mock-chat-completion",
    object: "chat.completion",
    model: "mock-model",
    choices: [{
      index: 0,
      message,
      finish_reason: Array.isArray(message.tool_calls) ? "tool_calls" : "stop",
    }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  }));
}

function cleanup() {
  fs.rmSync(tempProject, { recursive: true, force: true });
}

async function main() {
  fs.mkdirSync(path.join(tempProject, "harness"), { recursive: true });
  fs.copyFileSync(harnessSource, path.join(tempProject, "harness", "index.js"));
  fs.writeFileSync(path.join(tempProject, "README.md"), "# Signature Regression Test\n", "utf8");
  fs.writeFileSync(path.join(tempProject, "notes.txt"), "Second tool result is also present.\n", "utf8");

  const server = http.createServer((request, response) => {
    if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
      response.writeHead(404).end("Not found");
      return;
    }

    let rawBody = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => { rawBody += chunk; });
    request.on("end", () => {
      let body;
      try {
        body = JSON.parse(rawBody);
      } catch {
        response.writeHead(400).end("Invalid JSON");
        return;
      }

      if (requestCount++ === 0) {
        sendJson(response, {
          role: "assistant",
          content: null,
          tool_calls: [
            {
              id: "call_readme",
              type: "function",
              function: { name: "read_file", arguments: JSON.stringify({ path: "README.md" }) },
              extra_content: { google: { thought_signature: signature } },
            },
            {
              id: "call_notes",
              type: "function",
              function: { name: "read_file", arguments: JSON.stringify({ path: "notes.txt" }) },
            },
          ],
        });
        return;
      }

      const assistantMessage = body.messages.find(
        (message) => message.role === "assistant" && Array.isArray(message.tool_calls)
      );
      const calls = assistantMessage?.tool_calls || [];
      signaturePreserved =
        calls[0]?.extra_content?.google?.thought_signature === signature &&
        !calls[1]?.extra_content;

      const results = body.messages.filter((message) => message.role === "tool");
      toolResultsPreserved =
        results.length === 2 &&
        results[0].tool_call_id === "call_readme" &&
        results[0].content.includes("# Signature Regression Test") &&
        results[1].tool_call_id === "call_notes" &&
        results[1].content.includes("Second tool result");

      if (!signaturePreserved || !toolResultsPreserved) {
        response.writeHead(500, { "content-type": "application/json" });
        response.end(JSON.stringify({ error: { message: "Signature or tool results were not preserved." } }));
        return;
      }

      sendJson(response, {
        role: "assistant",
        content: "Gemini signature and both tool results were preserved.",
      });
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

  const child = spawn(process.execPath, ["harness/index.js", "-p", "Read both files."], {
    cwd: tempProject,
    env: {
      ...process.env,
      LLM_BASE_URL: `http://127.0.0.1:${port}/v1`,
      LLM_API_KEY: "offline-test-key",
      LLM_MODEL: "mock-model",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk; });
  child.stderr.on("data", (chunk) => { stderr += chunk; });

  const exitCode = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", resolve);
  });
  await new Promise((resolve) => server.close(resolve));
  cleanup();

  if (exitCode !== 0 || requestCount !== 2 || !signaturePreserved || !toolResultsPreserved ||
      !stdout.includes("Gemini signature and both tool results were preserved.")) {
    console.error("FAIL: Gemini thought-signature regression test");
    console.error(`exit_code=${exitCode}; requests=${requestCount}`);
    console.error(`signature_preserved=${signaturePreserved}; tool_results_preserved=${toolResultsPreserved}`);
    if (stdout) console.error(`stdout:\n${stdout}`);
    if (stderr) console.error(`stderr:\n${stderr}`);
    process.exitCode = 1;
    return;
  }

  console.log("PASS: Gemini thought signature preserved byte-for-byte.");
  console.log("PASS: Parallel tool calls and matching tool results preserved.");
  console.log("PASS: Two-request tool round trip completed using only a local mock server.");
}

main().catch((error) => {
  cleanup();
  console.error(`FAIL: ${error.message || String(error)}`);
  process.exitCode = 1;
});
