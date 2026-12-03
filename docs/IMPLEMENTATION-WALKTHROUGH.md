# Completed JavaScript Implementation: Walkthrough

This guide maps the completed `harness/index.js` implementation to the six phases in the original project. It is intended to be read alongside the original `phase-0.md` through `phase-5.md` guides.

## Run it

Requirements:

- Node.js 18 or newer
- Python 3.8 or newer for the official test runner
- A Gemini API key for real-model tests

From the repository root:

```bash
cp .env.example .env
# Edit .env and paste your own Gemini API key.
node harness/index.js -p "Explain what this project does."
python tests/run.py all
```

The harness also supports interactive chat:

```bash
node harness/index.js
```

Use `/help`, `/clear`, and `/exit` in chat mode. `--yes` automatically approves writes and shell commands; only use it inside a disposable practice project.

## Phase map

| Original phase | Implementation location | Main concept |
|---|---|---|
| 0: Talk to the LLM | `loadDotEnv`, `getConfig`, `callLLM`, `parseArguments` | HTTP, JSON, API errors, rate limits and usage |
| 1: Tools | `buildToolDefinitions`, `executeToolCall`, `read_file` | The model requests an action; the harness executes it |
| 2: Agent loop | `agentLoop`, `handleInput`, `createLineReader` | Repeated tool calls and conversation history |
| 3: Write, run, stay safe | `write_file`, `run_command`, `askPermission`, `resolveProjectPath` | Controlled filesystem and shell access |
| 4: Skills | `loadSkills`, `renderSkill`, `use_skill`, `printHelp` | Reusable instructions and progressive disclosure |
| 5: Stretch goals | `runSubagent`, `AGENTS.md` loading, `compactHistory` | Delegation and context management |

## How one request travels through the program

1. `main()` reads CLI options and loads configuration.
2. `loadSkills()` discovers the project's `skills/*/SKILL.md` files.
3. `buildSystemPrompt()` creates the system message and loads `AGENTS.md` when present.
4. `handleInput()` adds the user's message to the conversation. Slash commands are handled locally.
5. `agentLoop()` sends the conversation and tool descriptions to the model.
6. If the model requests tools, `executeToolCall()` parses each tool request and dispatches it to a local function.
7. Tool results are appended as `tool` messages with the matching `tool_call_id`.
8. The agent loop sends the updated conversation again until the model returns ordinary text or reaches the step limit.

## Important implementation details

### API calls and errors

`callLLM()` sends a POST request to `<LLM_BASE_URL>/chat/completions`. It reads the response body once, parses JSON, checks the HTTP status, validates the `choices` array, and reports useful errors. HTTP 429 is retried briefly, at most twice after the first attempt. Request token counts are printed to stderr when the provider returns usage data.

### Tools and message history

Tool arguments arrive as JSON text. The harness parses that text, executes the matching local function, and sends a result message. The assistant message containing `tool_calls` is preserved with its call IDs and JSON-string arguments before tool results are appended. Multiple calls from one model response are handled in the same turn.

### Filesystem boundary

`resolveProjectPath()` resolves requested paths relative to the current project folder and rejects paths that escape it. It also checks existing path components for symlinks that resolve outside the project. This is a useful local guard, not a replacement for operating-system sandboxing.

### Permissions and commands

`read_file` does not ask for permission. `write_file` and `run_command` ask first unless `--yes` is supplied. EOF is treated as a denial. Shell commands run with the project folder as their working directory, have a timeout controlled by `LLM_COMMAND_TIMEOUT`, and have their output truncated before it is placed in conversation history.

Permission prompts are not a sandbox. A command that the user approves can still perform destructive operations. Test inside a disposable folder and keep `--yes` off during normal use.

### Skills

Only each skill's name and description are placed in the system prompt. The full Markdown body is loaded when the user types `/skill-name arguments` or the model calls `use_skill`. `$ARGUMENTS` is replaced with the supplied text.

### Subagents

`run_subagent` creates a fresh message history containing only a system message and the delegated task. The child receives normal tools but not `run_subagent`, preventing recursive delegation. Only the child's final answer returns to the parent.

### Context compaction

`compactHistory()` estimates token use as serialized message length divided by four. When it exceeds `LLM_CONTEXT_LIMIT`, older turns are summarised by the model. The newest user message is retained. Compaction happens between user turns so an assistant tool-call message is not separated from the tool results that answer it.

## Suggested study order

Do not try to memorise the whole file at once. Read the original guides and inspect these functions in order:

1. `callLLM()` and `getConfig()`
2. `buildToolDefinitions()` and `executeToolCall()`
3. `agentLoop()` and `normalizeAssistantToolMessage()`
4. `read_file`, `write_file`, `run_command`, and `askPermission()`
5. `loadSkills()` and `renderSkill()`
6. `runSubagent()` and `compactHistory()`

For each function, explain its input, output, side effects, and failure cases in your own words. Then make a small change and run the relevant tests.

## Testing strategy

Most development should use the repository's local mock server and automated test runner:

```bash
python tests/run.py 0
python tests/run.py 1
python tests/run.py 2
python tests/run.py 3
python tests/run.py 4
python tests/run.py 5
python tests/run.py all
```

The mock server returns scripted answers, so these tests do not consume Gemini quota. Use a real Gemini call only to verify model-specific behaviour such as whether the selected model chooses and formats tool calls correctly.

Passing the mock tests does not prove that every model will behave correctly or that shell execution is fully secure. Real-model testing and careful review are still required.

## Gemini-specific compatibility: preserving thought signatures

The assistant message returned by Gemini may contain provider metadata inside a tool call, for example `tool_calls[0].extra_content.google.thought_signature`. Gemini 3+ requires this value to be returned unchanged in the same tool-call object on the next request. Rebuilding the assistant message with only `id`, `type`, and `function` discards the signature and causes a 400 error when the harness sends the tool result back.

The current `normalizeAssistantToolMessage()` therefore preserves the original assistant message and each original tool-call object, while still ensuring `function.arguments` is a JSON string. The regression test `node tests/gemini-thought-signature.test.js` checks this behaviour offline, including parallel tool calls.

Read [Gemini thought signatures](GEMINI-THOUGHT-SIGNATURES.md) for the explanation and the official Google documentation links.

## Final acceptance additions

### Line-range reads

`read_file` accepts `path` plus optional 1-based `start_line` and `end_line`. Results are line-numbered and include the file-relative path and returned range. This lets the model review large files in chunks rather than trying shell commands to bypass the tool-output cap.

### Enforced skill tool restrictions

A skill may add frontmatter such as:

```yaml
allowed-tools: read_file
```

When that skill is activated with `/skill-name` or `use_skill`, `agentLoop()` advertises only the allowed tools. `executeToolCall()` also checks the allowlist before dispatching, so a model that nevertheless requests `run_command` receives a denial result without the command running. If `allowed-tools` is omitted, the skill keeps the normal tool set for backward compatibility with the repository's example skills.

The custom read-only `code-review` skill uses this feature. A copy is stored under `my-skills/code-review/SKILL.md` for the Phase 4 evaluation deliverable.

### Additional regressions

`tests/skill-restrictions-smoke.py` checks manual skill activation, model-initiated skill activation, denied disallowed tools, and line-range reads using a local fake API. It does not consume provider quota.

See `docs/FINAL-ACCEPTANCE.md` for the real-Gemini checks for `AGENTS.md`, context compaction, subagents, and a complete coding task in the disposable playground.
