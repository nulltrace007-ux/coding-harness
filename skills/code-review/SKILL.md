---
name: code-review
description: Review source code for correctness, security and maintainability without changing files.
allowed-tools: read_file
---
# Code Review Skill

Review the source file or files specified by $ARGUMENTS.

This is a read-only review. The harness enforces the `allowed-tools` list above. Do not request `write_file`, `run_command`, `use_skill`, or `run_subagent`.

1. Read the requested source file with `read_file`. For large files, use `start_line` and `end_line` to inspect the file in manageable sections. Do not use shell commands to bypass file-reading limits.
2. Begin with one sentence explaining the file's purpose.
3. Report only findings supported by code you actually inspected.
4. For each finding, include severity (High, Medium, or Low), the file path, the relevant line number(s), the problem, its impact, and a practical remediation.
5. Distinguish confirmed defects from potential risks and design suggestions.
6. Do not claim that code was executed, tested, or dynamically verified.
7. If the requested file is too large to inspect completely, say which line ranges you reviewed and do not call the review comprehensive.
8. Finish with a short summary of the highest-priority finding, or state that no actionable issue was identified in the inspected sections.
