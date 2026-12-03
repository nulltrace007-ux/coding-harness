#!/usr/bin/env node
"use strict";

/*
 * Build Your Own Coding Harness - completed JavaScript implementation
 *
 * Phases 0-4: required features
 * Phase 5: subagents, AGENTS.md, and context compaction
 *
 * No third-party npm packages are required. Node.js 18+ is sufficient.
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const readline = require("readline");
const { exec } = require("child_process");

const PROJECT_ROOT = path.resolve(process.cwd());
const MAX_STEPS = 20;
const MAX_TOOL_RESULT_CHARS = 10000;
const DEFAULT_COMMAND_TIMEOUT = 30;
const MAX_COMMAND_BUFFER = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 120000;

class HarnessError extends Error {
  constructor(message) {
    super(message);
    this.name = "HarnessError";
  }
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function truncateText(value, limit = MAX_TOOL_RESULT_CHARS) {
  const text = String(value ?? "");
  if (text.length <= limit) return text;
  const removed = text.length - limit;
  return text.slice(0, limit) + `\n[output truncated: ${removed} more characters]`;
}

// Read KEY=VALUE lines from .env without replacing variables already exported
// by the shell. This is important because the official tests set their own API URL.
function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return;

  const content = fs.readFileSync(filePath, "utf8");
  for (let line of content.split(/\r?\n/)) {
    line = line.trim();
    if (!line || line.startsWith("#") || !line.includes("=")) continue;

    const separator = line.indexOf("=");
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (key && process.env[key] === undefined) process.env[key] = value;
  }
}

function parseArguments(argv) {
  const parsed = { prompt: null, yes: false, help: false };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--yes") {
      parsed.yes = true;
    } else if (argument === "-p" || argument === "--prompt") {
      if (index + 1 >= argv.length) {
        throw new HarnessError(`${argument} requires a prompt.`);
      }
      parsed.prompt = argv[index + 1];
      index += 1;
    } else if (argument === "-h" || argument === "--help") {
      parsed.help = true;
    } else {
      throw new HarnessError(`Unknown argument: ${argument}`);
    }
  }

  return parsed;
}

// One readline interface is shared by chat input and permission questions.
// Keeping a small queue prevents answers from being lost when stdin is piped.
function createLineReader() {
  const terminal = Boolean(process.stdin.isTTY);
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    crlfDelay: Infinity,
    terminal,
  });

  const queuedLines = [];
  const waitingReaders = [];
  let closed = false;

  rl.on("line", (line) => {
    const reader = waitingReaders.shift();
    if (reader) reader(line);
    else queuedLines.push(line);
  });

  rl.on("close", () => {
    closed = true;
    while (waitingReaders.length > 0) {
      waitingReaders.shift()(null);
    }
  });

  return {
    async readLine(prompt = "") {
      if (prompt) process.stdout.write(prompt);
      if (queuedLines.length > 0) return queuedLines.shift();
      if (closed) return null;
      return new Promise((resolve) => waitingReaders.push(resolve));
    },
    close() {
      if (!closed) rl.close();
    },
  };
}

function getConfig() {
  loadDotEnv(path.join(PROJECT_ROOT, ".env"));
  // Also support running the copied harness from the original repository layout.
  loadDotEnv(path.join(__dirname, "..", ".env"));

  const config = {
    baseUrl: (process.env.LLM_BASE_URL || "").replace(/\/+$/, ""),
    apiKey: process.env.LLM_API_KEY || "",
    model: process.env.LLM_MODEL || "",
  };

  const missing = [];
  if (!config.baseUrl) missing.push("LLM_BASE_URL");
  if (!config.apiKey) missing.push("LLM_API_KEY");
  if (!config.model) missing.push("LLM_MODEL");

  if (missing.length > 0) {
    throw new HarnessError(
      `Missing ${missing.join(", ")}. Configure them in .env or export them in your shell.`
    );
  }

  return config;
}

async function callLLM(config, messages, tools = undefined) {
  const url = `${config.baseUrl}/chat/completions`;
  const body = {
    model: config.model,
    messages,
  };
  if (Array.isArray(tools) && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = "auto";
  }

  const maxAttempts = 3;
  const retryableStatuses = new Set([408, 429, 500, 502, 503, 504]);
  let lastError;

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

    try {
      const response = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const responseText = await response.text();
      let data;
      try {
        data = JSON.parse(responseText);
      } catch {
        throw new HarnessError(
          `The API returned invalid JSON (HTTP ${response.status}): ${truncateText(responseText, 1500)}`
        );
      }

      if (!response.ok) {
        const detail = data?.error?.message || data?.message || JSON.stringify(data);

        if (retryableStatuses.has(response.status) && attempt < maxAttempts - 1) {
          // Retry transient provider/server failures with exponential backoff + jitter.
          // The short cap keeps interactive terminal use from stalling for too long.
          const baseDelayMs = 1000 * (2 ** attempt);
          const jitterMs = Math.floor(Math.random() * 501);
          const delayMs = baseDelayMs + jitterMs;
          console.error(
            `Temporary API error ${response.status}. Retry ${attempt + 1}/${maxAttempts - 1} in ${(delayMs / 1000).toFixed(1)}s.`
          );
          await sleep(delayMs);
          continue;
        }

        throw new HarnessError(`API error ${response.status}: ${detail}`);
      }

      if (!Array.isArray(data.choices) || !data.choices[0]?.message) {
        throw new HarnessError(
          `Unexpected API response: ${truncateText(JSON.stringify(data), 1500)}`
        );
      }

      const usage = data.usage;
      if (usage) {
        const inputTokens = usage.prompt_tokens ?? usage.input_tokens ?? "?";
        const outputTokens = usage.completion_tokens ?? usage.output_tokens ?? "?";
        console.error(`[tokens: ${inputTokens} in, ${outputTokens} out]`);
      }

      return data;
    } catch (error) {
      if (error instanceof HarnessError) throw error;
      if (error?.name === "AbortError") {
        lastError = new HarnessError(`Request timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds.`);
      } else {
        const cause = error?.cause?.code || error?.cause?.message;
        lastError = new HarnessError(
          `Could not reach the LLM API: ${cause || error?.message || String(error)}`
        );
      }
    } finally {
      clearTimeout(timeout);
    }
  }

  throw lastError || new HarnessError("The LLM request failed after retries.");
}

function toolDefinition(name, description, properties, required) {
  return {
    type: "function",
    function: {
      name,
      description,
      parameters: {
        type: "object",
        properties,
        required,
      },
    },
  };
}

function buildToolDefinitions(includeSubagent = true, allowedTools = null) {
  const tools = [
    toolDefinition(
      "read_file",
      "Read a UTF-8 text file inside the current project folder. Optionally provide start_line and end_line to inspect a specific range from a large file.",
      {
        path: { type: "string", description: "Path relative to the project folder" },
        start_line: { type: "integer", minimum: 1, description: "Optional 1-based first line to return" },
        end_line: { type: "integer", minimum: 1, description: "Optional 1-based last line to return" },
      },
      ["path"]
    ),
    toolDefinition(
      "write_file",
      "Create or replace a UTF-8 text file inside the current project folder. The user must approve this operation.",
      {
        path: { type: "string", description: "Path relative to the project folder" },
        content: { type: "string", description: "Complete new file content" },
      },
      ["path", "content"]
    ),
    toolDefinition(
      "run_command",
      "Run a shell command in the current project folder. The user must approve this operation.",
      { command: { type: "string", description: "Command to execute" } },
      ["command"]
    ),
    toolDefinition(
      "use_skill",
      "Load the full instructions for an available project skill. Use this when a skill matches the user's task.",
      { name: { type: "string", description: "Name of the skill to load" } },
      ["name"]
    ),
  ];

  if (includeSubagent) {
    tools.push(toolDefinition(
      "run_subagent",
      "Delegate a self-contained investigation to a fresh agent. Only its final answer is returned. Use for large searches or independent subtasks.",
      { task: { type: "string", description: "Complete task for the subagent" } },
      ["task"]
    ));
  }

  if (Array.isArray(allowedTools)) {
    return tools.filter((tool) => allowedTools.includes(tool.function.name));
  }

  return tools;
}

function isInside(parent, candidate) {
  return candidate === parent || candidate.startsWith(parent + path.sep);
}

// Prevent simple ../ traversal and symlinks that resolve outside the project.
// Absolute paths are accepted only when they still point inside the project root.
function resolveProjectPath(inputPath, allowMissing = false) {
  if (typeof inputPath !== "string" || inputPath.trim() === "") {
    throw new HarnessError("A non-empty file path is required.");
  }

  const root = fs.realpathSync(PROJECT_ROOT);
  const candidate = path.resolve(PROJECT_ROOT, inputPath);
  if (!isInside(root, candidate)) {
    throw new HarnessError("Path is outside the project folder.");
  }

  let existing = candidate;
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }

  if (!fs.existsSync(existing)) {
    if (allowMissing) return candidate;
    throw new HarnessError(`File not found: ${inputPath}`);
  }

  const realExisting = fs.realpathSync(existing);
  if (!isInside(root, realExisting)) {
    throw new HarnessError("Path resolves outside the project folder.");
  }

  if (!allowMissing && fs.existsSync(candidate)) {
    const realCandidate = fs.realpathSync(candidate);
    if (!isInside(root, realCandidate)) {
      throw new HarnessError("Path resolves outside the project folder.");
    }
    return realCandidate;
  }

  return candidate;
}

function loadSkills() {
  const skillsDirectory = path.join(PROJECT_ROOT, "skills");
  const skills = new Map();
  if (!fs.existsSync(skillsDirectory)) return skills;

  let entries;
  try {
    entries = fs.readdirSync(skillsDirectory, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (error) {
    console.error(`Warning: could not list skills: ${error.message}`);
    return skills;
  }

  for (const entry of entries) {
    const skillFile = path.join(skillsDirectory, entry.name, "SKILL.md");
    if (!fs.existsSync(skillFile)) continue;

    try {
      const raw = fs.readFileSync(skillFile, "utf8");
      let header = {};
      let instructions = raw;
      const match = raw.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n?([\s\S]*)$/);

      if (match) {
        for (const line of match[1].split(/\r?\n/)) {
          const separator = line.indexOf(":");
          if (separator < 0) continue;
          const key = line.slice(0, separator).trim();
          const value = line.slice(separator + 1).trim().replace(/^['"]|['"]$/g, "");
          if (key) header[key] = value;
        }
        instructions = match[2];
      }

      const name = String(header.name || entry.name).trim();
      const rawAllowedTools = header["allowed-tools"];
      let allowedTools = null;
      if (rawAllowedTools !== undefined) {
        const knownTools = new Set(["read_file", "write_file", "run_command", "use_skill", "run_subagent"]);
        const normalized = String(rawAllowedTools)
          .trim()
          .replace(/^\[/, "")
          .replace(/\]$/, "")
          .split(",")
          .map((tool) => tool.trim().replace(/^['"]|['"]$/g, ""))
          .filter(Boolean);
        const unknown = normalized.filter((tool) => !knownTools.has(tool));
        if (unknown.length > 0) {
          console.error(`Warning: skill ${name} lists unknown allowed-tools: ${unknown.join(", ")}`);
        }
        allowedTools = [...new Set(normalized.filter((tool) => knownTools.has(tool)))];
      }

      skills.set(name, {
        name,
        description: String(header.description || "No description provided.").trim(),
        instructions: instructions.trim(),
        folder: `skills/${entry.name}`,
        allowedTools,
      });
    } catch (error) {
      console.error(`Warning: could not load ${skillFile}: ${error.message}`);
    }
  }

  return skills;
}

function renderSkill(skill, argumentsText = "") {
  let instructions = skill.instructions;
  if (instructions.includes("$ARGUMENTS")) {
    instructions = instructions.replaceAll("$ARGUMENTS", argumentsText);
  } else if (argumentsText.trim()) {
    instructions += `\n\nARGUMENTS: ${argumentsText.trim()}`;
  }
  return `Skill folder: ${skill.folder}\n\n${instructions}`;
}

function buildSystemPrompt(skills) {
  const lines = [
    "You are a coding assistant running in the user's terminal.",
    `The current project folder is: ${PROJECT_ROOT}`,
    `The operating system is: ${process.platform} (${os.type()}).`,
    "Use read_file to inspect source files instead of guessing their contents.",
    "Use write_file to create or replace project files, and run_command only for commands directly needed to inspect, build, test, or run this project.",
    "Do not use run_command to search the user's home directory, personal files, shell history, browser data, environment variables, credentials, API keys, or unrelated system paths.",
    "Never try to recover facts from a conversation that the user cleared with /clear. If the information is no longer in the current conversation or explicitly provided project files, say you do not know.",
    "Do not run exploratory shell commands merely to guess a forgotten conversation detail. Explain the limitation instead.",
    "The harness asks the user for permission before file writes and shell commands. A denied action must not be retried without a changed plan or fresh user approval.",
    "When a skill is loaded through a slash command, follow that skill without loading it again through use_skill. Skill-level allowed-tools restrictions are enforced by the harness; do not ask for tools outside the advertised set.",
    "After changing code, run relevant project tests when the user has approved the command.",
    "Keep the user informed about what you inspected, changed, and verified.",
    "Do not claim tests passed unless you actually received successful test output.",
  ];

  if (skills.size > 0) {
    lines.push("", "Available skills (load the full instructions with use_skill or by typing /skill-name):");
    for (const skill of skills.values()) {
      const restriction = Array.isArray(skill.allowedTools)
        ? ` (tool access limited to: ${skill.allowedTools.join(", ") || "no tools"})`
        : "";
      lines.push(`- ${skill.name}: ${skill.description}${restriction}`);
    }
  }

  const agentsFile = path.join(PROJECT_ROOT, "AGENTS.md");
  if (fs.existsSync(agentsFile)) {
    try {
      const instructions = fs.readFileSync(agentsFile, "utf8");
      lines.push("", "Project instructions (from AGENTS.md):", instructions);
    } catch (error) {
      console.error(`Warning: could not read AGENTS.md: ${error.message}`);
    }
  }

  return lines.join("\n");
}

function estimateTokens(messages) {
  return Math.ceil(JSON.stringify(messages).length / 4);
}

async function compactHistory(config, messages) {
  const configuredLimit = Number.parseInt(process.env.LLM_CONTEXT_LIMIT || "100000", 10);
  const limit = Number.isFinite(configuredLimit) && configuredLimit > 0 ? configuredLimit : 100000;
  if (estimateTokens(messages) <= limit || messages.length <= 2) return;

  const systemMessage = messages[0];
  const newestMessage = messages[messages.length - 1];
  const olderMessages = messages.slice(1, -1);
  if (olderMessages.length === 0) return;

  console.error(`[context] history is approximately ${estimateTokens(messages)} tokens; compacting toward ${limit}.`);
  const summaryPrompt = [
    "Summarise the earlier coding-assistant conversation for the next turn.",
    "Keep important facts, user requirements, decisions, file paths, code changes, commands and test results.",
    "Do not invent facts. Be concise and preserve unresolved tasks.",
    "The conversation to summarise is JSON:",
    JSON.stringify(olderMessages),
  ].join("\n\n");

  const summaryResponse = await callLLM(config, [
    { role: "system", content: "You create accurate, concise summaries of coding sessions." },
    { role: "user", content: summaryPrompt },
  ]);
  const summary = summaryResponse.choices[0].message.content || "Earlier conversation was compacted.";

  messages.splice(
    0,
    messages.length,
    systemMessage,
    { role: "user", content: `Summary of earlier conversation:\n${summary}` },
    { role: "assistant", content: "Understood. I will use this summary as context." },
    newestMessage
  );
}

function createRuntime(config, reader, options, skills) {
  const toolFunctions = {
    read_file: async ({ path: requestedPath, start_line, end_line }) => {
      const absolutePath = resolveProjectPath(requestedPath, false);
      const content = fs.readFileSync(absolutePath, "utf8");
      const lines = content.split(/\r?\n/);
      const totalLines = lines.length;
      const start = start_line === undefined ? 1 : Number(start_line);
      const end = end_line === undefined ? totalLines : Number(end_line);

      if (!Number.isInteger(start) || start < 1) {
        throw new HarnessError("start_line must be a positive integer.");
      }
      if (!Number.isInteger(end) || end < 1 || end < start) {
        throw new HarnessError("end_line must be a positive integer greater than or equal to start_line.");
      }
      if (start > totalLines) {
        throw new HarnessError(`start_line ${start} is beyond the file's ${totalLines} lines.`);
      }

      const actualEnd = Math.min(end, totalLines);
      const selected = lines.slice(start - 1, actualEnd);
      const numbered = selected.map((line, index) => `${start + index} | ${line}`).join("\n");
      const header = `File: ${path.relative(PROJECT_ROOT, absolutePath)} (lines ${start}-${actualEnd} of ${totalLines})`;
      return truncateText(`${header}\n${numbered}`);
    },

    write_file: async ({ path: requestedPath, content }) => {
      if (typeof content !== "string") throw new HarnessError("The file content must be a string.");
      const absolutePath = resolveProjectPath(requestedPath, true);
      const displayPath = path.relative(PROJECT_ROOT, absolutePath) || ".";
      const approved = await askPermission(
        reader,
        options,
        `Allow write_file to ${displayPath} (${content.length} characters)? [y/N] `
      );
      if (!approved) return "Denied: the user did not allow this write.";

      fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
      fs.writeFileSync(absolutePath, content, "utf8");
      return `Wrote ${content.length} characters to ${displayPath}`;
    },

    run_command: async ({ command }) => {
      if (typeof command !== "string" || command.trim() === "") {
        throw new HarnessError("A non-empty command is required.");
      }
      const timeoutValue = Number.parseInt(process.env.LLM_COMMAND_TIMEOUT || String(DEFAULT_COMMAND_TIMEOUT), 10);
      const timeoutSeconds = Number.isFinite(timeoutValue) && timeoutValue > 0
        ? timeoutValue
        : DEFAULT_COMMAND_TIMEOUT;
      const approved = await askPermission(
        reader,
        options,
        `Allow run_command: ${command} ? [y/N] `
      );
      if (!approved) return "Denied: the user did not allow this command.";

      return new Promise((resolve) => {
        exec(command, {
          cwd: PROJECT_ROOT,
          timeout: timeoutSeconds * 1000,
          maxBuffer: MAX_COMMAND_BUFFER,
          encoding: "utf8",
          windowsHide: true,
        }, (error, stdout, stderr) => {
          const output = [
            `exit code: ${error && Number.isInteger(error.code) ? error.code : (error ? 1 : 0)}`,
            stdout || "",
            stderr || "",
          ].filter(Boolean).join("\n");

          if (error && (error.killed || error.signal === "SIGTERM")) {
            resolve(truncateText(
              `Error: command timed out after ${timeoutSeconds} seconds.\n${output}`
            ));
            return;
          }

          if (error && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
            resolve(truncateText(`Error: command output exceeded the process buffer.\n${output}`));
            return;
          }

          resolve(truncateText(output || (error ? `Error: ${error.message}` : "Command completed with no output.")));
        });
      });
    },

  };

  return { toolFunctions, skills };
}

async function askPermission(reader, options, question) {
  if (options.yes) return true;
  process.stdout.write(question);
  const answer = await reader.readLine("");
  if (answer === null) return false;
  return ["y", "yes"].includes(answer.trim().toLowerCase());
}

function normalizeAssistantToolMessage(message) {
  // Keep the provider's complete assistant message and tool-call objects.
  // Gemini 3+ attaches a required thought signature at:
  // tool_calls[].extra_content.google.thought_signature
  // If we rebuild each tool call from only id/type/function, that signature
  // is discarded and Gemini rejects the follow-up request with HTTP 400.
  // Spreading the original objects preserves provider metadata without
  // changing the normal OpenAI-compatible fields used by the harness.
  const normalized = {
    ...message,
    role: "assistant",
    content: message.content ?? null,
    tool_calls: (message.tool_calls || []).map((call) => ({
      ...call,
      id: call.id,
      type: call.type || "function",
      function: {
        ...(call.function || {}),
        name: call.function?.name || "",
        arguments: typeof call.function?.arguments === "string"
          ? call.function.arguments
          : JSON.stringify(call.function?.arguments ?? {}),
      },
    })),
  };
  return normalized;
}

async function executeToolCall(call, runtime, config, reader, options, includeSubagent, allowedTools = null) {
  const name = call.function?.name || "";
  const rawArguments = call.function?.arguments ?? "{}";
  console.error(`  -> ${name}(${truncateText(rawArguments, 500)})`);

  try {
    const args = typeof rawArguments === "string" ? JSON.parse(rawArguments) : rawArguments;
    if (!args || typeof args !== "object" || Array.isArray(args)) {
      throw new HarnessError("Tool arguments must be a JSON object.");
    }

    if (Array.isArray(allowedTools) && !allowedTools.includes(name)) {
      return {
        content: `Denied: tool ${name} is not permitted by the active skill. Allowed tools: ${allowedTools.join(", ") || "none"}.`,
      };
    }

    if (name === "run_subagent") {
      if (!includeSubagent) {
        return { content: "Error: subagents cannot start additional subagents." };
      }
      const result = await runSubagent(args, config, runtime, reader, options);
      return { content: String(result) };
    }

    if (name === "use_skill") {
      const skill = runtime.skills.get(String(args.name || ""));
      if (!skill) {
        const available = [...runtime.skills.keys()];
        return {
          content: `Error: unknown skill ${args.name}. Available skills: ${available.length ? available.join(", ") : "none"}`,
        };
      }
      return {
        content: renderSkill(skill),
        skillLoaded: true,
        allowedTools: skill.allowedTools,
      };
    }

    const implementation = runtime.toolFunctions[name];
    if (!implementation) return { content: `Error: unknown tool ${name}` };
    const result = await implementation(args);
    return { content: truncateText(result) };
  } catch (error) {
    return { content: `Error: ${error.message || String(error)}` };
  }
}

async function agentLoop(
  config, messages, runtime, reader, options,
  includeSubagent = true, initialAllowedTools = null
) {
  let activeAllowedTools = initialAllowedTools;

  for (let step = 0; step < MAX_STEPS; step += 1) {
    const tools = buildToolDefinitions(includeSubagent, activeAllowedTools);
    const data = await callLLM(config, messages, tools);
    const message = data.choices[0].message;

    if (!Array.isArray(message.tool_calls) || message.tool_calls.length === 0) {
      messages.push({ role: "assistant", content: message.content ?? "" });
      return message.content ?? "";
    }

    messages.push(normalizeAssistantToolMessage(message));

    for (const call of message.tool_calls) {
      const execution = await executeToolCall(
        call, runtime, config, reader, options, includeSubagent, activeAllowedTools
      );
      if (execution.skillLoaded) {
        activeAllowedTools = execution.allowedTools;
      }
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: String(execution.content),
      });
    }
  }

  throw new HarnessError(`Stopped: reached the agent step limit (${MAX_STEPS}).`);
}

async function runSubagent(args, config, parentRuntime, reader, options) {
  const task = String(args.task || "").trim();
  if (!task) throw new HarnessError("A task description is required for run_subagent.");

  const skills = parentRuntime.skills;
  const systemPrompt = buildSystemPrompt(skills) +
    "\n\nYou are a subagent. Complete only the delegated task and return a concise, factual summary. Do not start another subagent.";
  const childMessages = [
    { role: "system", content: systemPrompt },
    { role: "user", content: task },
  ];

  // A subagent gets all normal tools except run_subagent itself.
  return await agentLoop(config, childMessages, parentRuntime, reader, options, false);
}

function printHelp(skills) {
  console.log("Commands: /help, /clear, /exit");
  if (skills.size > 0) {
    console.log("Skills:");
    for (const skill of skills.values()) {
      console.log(`  /${skill.name} - ${skill.description}`);
    }
  }
}

const QUIT = Symbol("QUIT");
const UNKNOWN_COMMAND = Symbol("UNKNOWN_COMMAND");

async function handleInput(line, state) {
  let userMessage = line;
  let initialAllowedTools = null;

  if (line.startsWith("/")) {
    const firstSpace = line.indexOf(" ");
    const command = (firstSpace === -1 ? line.slice(1) : line.slice(1, firstSpace)).trim();
    const commandArguments = firstSpace === -1 ? "" : line.slice(firstSpace + 1).trim();

    if (command === "exit") return QUIT;
    if (command === "clear") {
      state.messages.splice(1);
      console.log("Conversation cleared.");
      return null;
    }
    if (command === "help") {
      printHelp(state.skills);
      return null;
    }

    const skill = state.skills.get(command);
    if (!skill) {
      console.log(`Unknown command: /${command}`);
      return UNKNOWN_COMMAND;
    }
    userMessage = renderSkill(skill, commandArguments);
    initialAllowedTools = skill.allowedTools;
  }

  state.messages.push({ role: "user", content: userMessage });
  await compactHistory(state.config, state.messages);
  const answer = await agentLoop(
    state.config,
    state.messages,
    state.runtime,
    state.reader,
    state.options,
    true,
    initialAllowedTools
  );
  console.log(answer);
  return null;
}

function printUsage() {
  console.log("Usage: node harness/index.js [-p \"prompt\"] [--yes]");
  console.log("Without -p, starts interactive chat mode.");
  console.log("--yes automatically approves write_file and run_command (use only in a practice folder).");
}

async function main() {
  let options;
  try {
    options = parseArguments(process.argv.slice(2));
    if (options.help) {
      printUsage();
      return 0;
    }

    const config = getConfig();
    const reader = createLineReader();
    try {
      const skills = loadSkills();
      const runtime = createRuntime(config, reader, options, skills);
      const messages = [{ role: "system", content: buildSystemPrompt(skills) }];
      const state = { config, reader, skills, runtime, messages, options };

      if (options.prompt !== null) {
        const result = await handleInput(options.prompt, state);
        if (result === UNKNOWN_COMMAND) return 1;
        return 0;
      }

      while (true) {
        const line = await reader.readLine("> ");
        if (line === null) break;
        if (!line.trim()) continue;
        const result = await handleInput(line, state);
        if (result === QUIT) break;
      }

      return 0;
    } finally {
      reader.close();
    }
  } catch (error) {
    console.error(`Error: ${error.message || String(error)}`);
    return 1;
  }
}

main().then((exitCode) => {
  process.exitCode = exitCode;
}).catch((error) => {
  console.error(`Fatal error: ${error.message || String(error)}`);
  process.exitCode = 1;
});
