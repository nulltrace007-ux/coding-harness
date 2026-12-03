# Completed JavaScript Coding Harness Overlay (v3)

This archive contains the completed JavaScript harness, implementation walkthrough, and an offline regression test for Gemini 3+ thought-signature preservation. Extract it **over your existing clone** of `BeNikk/coding-harness`, keeping the original phase guides and official tests.

## Install

```bash
unzip -o coding-harness-completed-overlay-v3.zip -d ~/coding-harness
cd ~/coding-harness
```

The archive does not contain `.env`; your local API key file will not be overwritten.

## Verify without spending Gemini quota

```bash
node --check harness/index.js
node tests/gemini-thought-signature.test.js
python tests/run.py all
python tests/run.py 5
```

## Verify with Gemini

```bash
node harness/index.js -p "Read README.md and tell me its first heading."
```

Read `docs/GEMINI-THOUGHT-SIGNATURES.md` to understand why Gemini 3+ requires this metadata to be returned unchanged with the assistant tool-call message.

Keep `.env` out of Git. Do not use `--yes` outside a disposable practice project.
