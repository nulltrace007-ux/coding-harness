# Gemini tool-call thought signatures

## Why the first text prompt worked but `read_file` failed

Gemini returned a normal text response for the first request. When the next prompt triggered a tool call, Gemini returned provider-specific metadata alongside the tool call:

```json
{
  "extra_content": {
    "google": {
      "thought_signature": "...opaque provider value..."
    }
  }
}
```

For Gemini 3 and later, this signature is required when the assistant tool-call message is sent back in the next request. If the harness rebuilds the tool call from only `id`, `type`, and `function`, it silently drops `extra_content.google.thought_signature`. Gemini then rejects the follow-up request with HTTP 400:

```text
Function call is missing a thought_signature in functionCall parts.
```

## The fix in this harness

`normalizeAssistantToolMessage()` now preserves the complete assistant message and each complete tool-call object using object spread. It still normalizes the required OpenAI-compatible fields and keeps `function.arguments` as a JSON string, but it no longer discards provider-specific metadata such as Gemini's `extra_content`.

Do not decode, edit, truncate, or regenerate the signature. Treat it as opaque data and pass it back unchanged with the tool-call object that originally contained it.

Google's documentation specifically says that the OpenAI Chat Completions workflow should append the complete assistant response to `messages`, including its thought signatures:

- [Gemini thought signatures](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking/thought-signatures)
- [Gemini 3 OpenAI compatibility example](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/start/get-started-with-gemini-3)

## Verify the fix without spending Gemini quota

Run the local regression test:

```bash
node tests/gemini-thought-signature.test.js
```

It starts a local fake Chat Completions server. The fake server attaches a mock Gemini signature to the first tool call, then checks that the harness sends the exact signature back along with the assistant tool-call message and all tool results. It does not contact Google and does not need an API key.

Then rerun the repository's original suite:

```bash
python tests/run.py all
python tests/run.py 5
```

Finally, verify with your real Gemini model:

```bash
node harness/index.js -p "Read README.md and tell me its first heading."
```

The real-model check is necessary because the local mock tests verify the serialization behaviour, not Google's live service.
