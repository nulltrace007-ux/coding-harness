# Final Acceptance Checklist

This guide separates the repository's automated checks from real-provider acceptance checks. The mock tests do not use Gemini quota. Real-provider checks are short and should be run only after the local suite passes.

## 1. Required Phase 4 deliverable: custom skill copy

The custom `code-review` skill is installed for use at `skills/code-review/SKILL.md` and duplicated for evaluation/submission at `my-skills/code-review/SKILL.md`.

It declares `allowed-tools: read_file`. The harness enforces that list: tools outside the list are not advertised for the active skill, and a provider that nevertheless requests one receives a denial result without the operation being executed.

## 2. Local regression tests (no Gemini quota)

Run from the repository root:

```bash
node --check harness/index.js
python tests/run.py all
python tests/run.py 5
python tests/terminal-echo-smoke.py
python tests/skill-restrictions-smoke.py
node tests/gemini-thought-signature.test.js
```

The official phases 0-4 and optional phase 5 tests should all pass. The two added smoke tests verify terminal echo and skill tool restrictions/line-range reads.

## 3. Real Gemini: AGENTS.md loading

The sample acceptance project includes `examples/acceptance/AGENTS.md` and `examples/acceptance/README.md`.

From the repository root, run:

```bash
cd examples/acceptance
node ../../harness/index.js -p "Read README.md, summarize it in one sentence, and follow the project instructions."
```

Expected: the response summarizes the README and includes the exact marker `AGENTS_FILE_LOADED_7429`. It should not request shell execution or file writes.

The harness reads `AGENTS.md` from its current working directory, so the working directory must be `examples/acceptance` for this test.

## 4. Real Gemini: context compaction

From the repository root:

```bash
LLM_CONTEXT_LIMIT=700 node harness/index.js
```

In the interactive session, enter these prompts one at a time and wait for each answer:

```text
Read README.md and list the project phases in order.
Explain Phase 2 in three bullet points using the document you just read.
What were the phase names you listed in your first answer?
Summarize the conversation so far in two sentences.
/exit
```

Expected: after the history estimate crosses 700 tokens, stderr displays a `[context] ... compacting` message. The harness makes a separate summary request and retains the newest user prompt. Gemini should continue answering from the summary. The exact turn at which compaction occurs depends on the actual responses and tool output sizes.

## 5. Real Gemini: subagent

The main agent should call `run_subagent`, and the child should begin with a fresh history containing only its system instructions and delegated task. Only the child's final answer should return to the parent. The child is not offered `run_subagent`.

A short test prompt:

```bash
node harness/index.js -p "Use run_subagent once. Ask it to read docs/phase-2.md and report the heading that explains conversation memory plus a two-sentence explanation. The subagent must use read_file only."
```

Deny any unexpected `write_file` or `run_command` request.

## 6. Full end-to-end coding demonstration

Use a disposable copy of the supplied playground rather than the repository root:

```bash
HARNESS_ENTRY="$(realpath harness/index.js)"
rm -rf /tmp/coding-harness-demo
cp -r examples/playground /tmp/coding-harness-demo
cp -r examples/skills /tmp/coding-harness-demo/skills
cp -r skills/code-review /tmp/coding-harness-demo/skills/code-review
cd /tmp/coding-harness-demo
node "$HARNESS_ENTRY"
```

Replace `/absolute/path/to/coding-harness` with the actual repository path. Then ask:

```text
Inspect calc.py, test_calc.py, utils.py and test_utils.py. Fix the implementation bugs so the existing tests pass. Do not modify the test files unless you explain why they are incorrect. Run the full unittest suite and report the exact result. Ask permission before every file write and shell command.
```

Approve only the expected writes to `calc.py` and `utils.py`, and the test command `python -m unittest -v`. Deny unrelated commands. Review the proposed changes before approving them.

## 7. Git hygiene before pushing

```bash
git check-ignore -v .env
git ls-files .env

git status --short
```

The first command should show `.env` is ignored. The second should print nothing. Never commit or share `.env`; keep `.env.example` as the template. Push the final changes on a feature branch and merge only after review.
