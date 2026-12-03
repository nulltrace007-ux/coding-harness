# Coding Harness v3 - Gemini thought-signature fix

This is an overlay update for the existing `BeNikk/coding-harness` clone. It does not include or replace `.env`.

## Apply

From a terminal:

```bash
unzip -o coding-harness-completed-overlay-v3.zip -d ~/coding-harness
cd ~/coding-harness
```

## Verify

```bash
node --check harness/index.js
node tests/gemini-thought-signature.test.js
python tests/run.py all
python tests/run.py 5
```

The new focused test uses a local mock API, not Gemini. It checks that `extra_content.google.thought_signature` is preserved byte-for-byte when the assistant's tool-call message is replayed to the API.

Then test the real Gemini connection:

```bash
node harness/index.js -p "Read README.md and tell me its first heading."
```

If that succeeds, test a two-tool operation:

```bash
node harness/index.js -p "Read README.md and docs/setup.md. Give me the first heading from each file."
```

Do not use `--yes` for these read-only tests. Keep `.env` out of Git.
