# Coding Harness Implementation Status

This is an implementation overlay for the original BeNikk `coding-harness` learning repository. It keeps the original phase guides and official test suite, and supplies a completed JavaScript implementation.

- Required phases 0-4: implemented in `harness/index.js`.
- Optional Phase 5: subagents, `AGENTS.md`, and context compaction implemented.
- Gemini retry handling: transient HTTP errors receive bounded retries with backoff and jitter.
- Gemini thought signatures: original assistant messages and tool-call metadata are preserved for Gemini 3+ function calling.
- Terminal echo: readline is connected to `process.stdout`; `tests/terminal-echo-smoke.py` verifies interactive input echo.
- Skill restrictions: optional `allowed-tools` frontmatter is enforced both when advertising tools and when dispatching a tool request.
- Large-file review: `read_file` supports optional 1-based `start_line` and `end_line` arguments and returns line-numbered results.
- Required custom skill: `skills/code-review/SKILL.md`, with the evaluation copy at `my-skills/code-review/SKILL.md`.
- Real-model acceptance instructions: `docs/FINAL-ACCEPTANCE.md` covers `AGENTS.md`, compaction, subagents and a full practice-project task.
- Dependencies: no third-party npm packages required. Node.js 18+ and Python 3.8+ for the test runner.

Read `docs/IMPLEMENTATION-WALKTHROUGH.md`, `docs/GEMINI-THOUGHT-SIGNATURES.md`, and `docs/FINAL-ACCEPTANCE.md` before studying the source.

Permission prompts are a safety layer, not an operating-system sandbox. Use a disposable practice project for real command execution.
