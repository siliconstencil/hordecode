# Hordecode models and providers

Read this whenever a request involves a provider, model, API key, base URL or an OpenAI-/Anthropic-compatible
endpoint. Adapted from MiMo Code 0.1.18 `mimocode-docs/reference/providers.md`; every path and key below is checked
against Hordecode's code.

## Sign in

- `/connect` in the TUI (or `horde providers login`) signs in to a catalog provider with an API key or OAuth. Credentials are
  stored by Hordecode itself; never read, print or copy the credential store.
- `horde models [provider]` lists the models a provider exposes after sign-in.

## Choose the target config

- Use `.hordecode/hordecode.jsonc` (or `.json`) in the project only when the user wants project-local behavior.
- Otherwise use the global config directory (`~/.config/hordecode/`, or under `HORDECODE_HOME`). Global files merge in
  this order: `config.json`, `opencode.json`, `opencode.jsonc`, `hordecode.json`, `hordecode.jsonc`; later files win.
  Edit the highest-precedence file that exists, or create `hordecode.jsonc`.
- Open these exact candidates; do not search the home directory.
- A saved config edit applies from the next turn without a restart (the session status names changed keys).

## Custom OpenAI-compatible endpoint

```jsonc
{
  "model": "custom/MODEL_ID",
  "provider": {
    "custom": {
      "name": "Custom",
      "npm": "@ai-sdk/openai-compatible",
      "only_configured_models": true,
      "models": { "MODEL_ID": { "name": "MODEL_ID" } },
      "options": { "baseURL": "BASE_URL", "apiKey": "{env:CUSTOM_API_KEY}" }
    }
  }
}
```

- The package is `@ai-sdk/openai-compatible` exactly. Option names are camel case: `baseURL`, `apiKey`.
- The key under `models` is the exact id sent upstream; `name` is only the label. The selection is
  `<provider-id>/<model-id>`; only the first `/` separates them, so a model id may contain `/`.
- `only_configured_models: true` with a non-empty `models` map hides the provider's other catalog models.
- Keep the base URL exactly as given (do not add or drop `/v1`). A different wire protocol needs its own adapter: for an
  Anthropic Messages API endpoint use `"npm": "@ai-sdk/anthropic"`.

## Reuse or create a provider

- Options (credential, base URL) are shared by every model under a provider. Reuse a provider only when endpoint and
  credential match; otherwise create a new short lowercase provider id rather than overwrite one.
- If `enabled_providers` is set, add the new id; if `disabled_providers` lists it and the user wants it, remove only
  that entry.
- Set the top-level `model` only when the user asks to use, select or make the model default.

## Do not invent model metadata

The display name is enough to register a model. Do not guess `limit.context`, `limit.output`, `reasoning`,
`tool_call`, modalities or cost from the model name; add them only when the user or an authoritative source gives them.
Reasoning levels come from the catalog; add a `variants` map on the model only when the endpoint documents the levels.

## Credentials

- A pasted key is a secret: never repeat it in replies, summaries or diffs, and never print a whole config file.
- Prefer `"apiKey": "{env:NAME}"` (the variable must exist in Hordecode's environment; environment changes need a
  restart). Store a literal key only when the user asks for it. Recommend rotating a key that was pasted into a chat.

## Recent models (TUI model cycle)

The TUI keeps recent models in `model.json` under the state directory (`~/.local/state/hordecode/model.json`, or
`$HORDECODE_HOME/state/model.json`). To make a new model show up in the model cycle, read the JSON, keep every field,
prepend `{ "providerID": "...", "modelID": "..." }` to `recent` (drop a later duplicate, at most 10). A running TUI can
overwrite the file, so tell the user to restart it or pick the model once with the model picker instead.

## Verify locally

Do not make a paid request just to test. Run `horde models PROVIDER_ID` in the user's working directory and confirm
`PROVIDER_ID/MODEL_ID` is listed. That proves the config parsed; it does not prove the remote endpoint or key works.
Report the config file edited, the selected `provider/model`, whether it was made default, and the local check.
