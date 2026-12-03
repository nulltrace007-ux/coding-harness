# Terminal Echo and `/clear` Safety Fix

## Terminal input echo

`createLineReader()` must pass `process.stdout` as the `output` stream to `readline.createInterface()`:

```js
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  crlfDelay: Infinity,
  terminal,
});
```

Without `output`, the program can still receive input lines, but Node's readline interface has no output stream to echo typed characters to the terminal. This made chat messages and `y`/`n` permission answers appear invisible even though they were being received.

## `/clear` safety guidance

The system prompt now explicitly tells the model:

- Never search files, Git history, shell history, the home directory, environment variables, or other unrelated locations to recover information removed by `/clear`.
- If the answer is no longer in the current conversation or explicitly supplied project files, say that it is not known.
- Use shell commands only when directly relevant to inspecting, building, testing, or running the current project.

This is model guidance, not a security sandbox. `run_command` still executes approved shell commands with the user's operating-system permissions. Deny unexpected commands, never use `--yes` on a real project, and do not approve searches of personal directories or secret-bearing files unless you intentionally requested that audit.

## Regression test

From the repository root, run:

```bash
python tests/terminal-echo-smoke.py
```

The test creates a temporary project, starts the harness in a pseudo-terminal against a local mock API, sends a line, and checks that the typed line is visibly echoed and the model response arrives. It does not call Gemini or consume API quota.
