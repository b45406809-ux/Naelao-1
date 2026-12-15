# OpenRouter model catalog and per-plan top ten (2026-11-30)

Status: research snapshot taken 2026-11-30. Generated data lives in
`packages/billing-core/src/openrouter-plan-catalog.data.ts`; rebuild with
`node infra/scripts/build-openrouter-plan-catalog.mjs --write`. Anything marked **UNVERIFIED** was
not confirmed against a primary source.

## 1. GLM 5.3 Flash

- OpenRouter model id: **`z-ai/glm-5.3-flash`** (canonical slug `z-ai/glm-5.3-flash-20260826`,
  Hugging Face `zai-org/GLM-5.3-Flash`). Naelao stores it as `openrouter/z-ai/glm-5.3-flash`.
  Source: live `GET https://openrouter.ai/api/v1/models` on 2026-11-30 (no key). Created
  2026-08-26 (epoch 1787752741), 1,048,576 context, 131,072 max completion, text+image+video input,
  `tools`, `tool_choice`, `parallel_tool_calls`, `structured_outputs`, `reasoning` supported.
- Related ids that are NOT the same model: `z-ai/glm-5.3-flashx` and `-flashx-legal` ($0.37/$1.25),
  `z-ai/glm-5.3-flash:batch`, the alias `~z-ai/glm-flash-latest`, `z-ai/glm-5.3` (flagship).
- Catalog headline price: $0.105 in / $0.34 out per 1M, cached input $0.02.
- Per provider (from `GET /api/v1/models/z-ai/glm-5.3-flash/endpoints`, USD per 1M in/out, 1-day
  uptime), cheapest first:

| Provider | Quant | In | Out | tool_choice `required` | Uptime 1d |
|---|---|---|---|---|---|
| Relace | fp4 | 0.0356 | 0.0815 | no | 99.9% |
| Pareto Inference | nvfp4 | 0.0375 | 0.125 | yes | 100% |
| Wafer | nvfp4 | 0.042 | 0.184 | yes | 100% |
| Darkbloom | fp4 | 0.065 | 0.18 | yes | 100% |
| Fireworks | n/a | 0.075 | 0.25 | yes | 99.9% |
| OpenInference | fp4 | 0.04 | 0.40 | yes | 100% |
| DeepInfra | fp4 | 0.09 | 0.30 | yes | 100% |
| Cohere | nvfp4 | 0.105 | 0.34 | yes | 99.9% |
| Z.AI (first party) | fp8 | 0.15 | 0.50 | no | 99.7% |

  About 40 endpoints in total; the full list is in the endpoints API. Prices move; the generated
  data file stores the build-time floor.
- Secondary sources (blogs; they disagree with each other and with the live catalog, so treat as
  **UNVERIFIED**): release 2026-08-26, 320B total / 18B active MoE, MIT weights, list price
  $0.15/$0.50 from Z.ai directly (this matches the Z.AI row above). Artificial Analysis Intelligence
  Index quoted as 27.8 (consistent with the catalog's embedded 27.7) and, elsewhere, as 57
  (inconsistent; ignore). Sources: datacamp.com/blog/glm-5-3-flash, buildfastwithai.com,
  designforonline.com, tensorfeed.ai, themodelgap.com (found by web search 2026-11-30).

## 2. Forcing the cheapest provider

Source: <https://openrouter.ai/docs/features/provider-routing> (fetched 2026-11-30; the last ~32k
characters of that page were not read, so `max_price` details are UNVERIFIED).

- `provider.sort = "price"` in the request body: OpenRouter tries endpoints cheapest first. Either
  the string form or `{ "by": "price", "partition": "model" | "none" }`.
- `:floor` model suffix (for example `z-ai/glm-5.3-flash:floor`) is the documented shorthand and,
  per the docs, "makes flex service tier endpoints eligible for the request, so it is a superset of
  setting `provider.sort` to `price`". Setting `sort`, `:floor`, `:nitro` or `order` bypasses
  default (uptime/load-balanced) routing.
- `provider.require_parameters = true` limits routing to endpoints that support every parameter in
  the request. `allow_fallbacks` defaults to true (a failing cheap endpoint falls back to dearer
  ones); set it false with `order` to pin providers.
- **Naelao choice:** send `provider: { sort: "price", require_parameters: true }` in the body
  (`OPENROUTER_CHEAPEST_PROVIDER_ROUTING`, `openRouterProviderRouting()` in billing-core, merged by
  `buildUniversalBody({ providerRouting })` and applied at the three OpenRouter call sites in
  `workers/agents/src/script-engine/reasoner.ts`). The body field keeps the stored model id
  unchanged, which other validation depends on. `:floor` is not used because it also admits flex
  tiers.
- Caveat: Relace, the cheapest GLM 5.3 Flash endpoint, advertises `tool_choice` but reports
  `required: false`; the agent loop mostly sends `tool_choice: "auto"`, but a forced-tool call could
  be served without enforcement. Whether `require_parameters` excludes such an endpoint is
  **UNVERIFIED** (the docs describe parameter names, not tool_choice values).
- Caveat: Naelao reaches OpenRouter through the Cloudflare AI Gateway compat route or directly. That
  the gateway forwards the `provider` object unchanged is **UNVERIFIED** (no live request was made;
  no OpenRouter key was available). The direct path (`https://openrouter.ai/api/v1/chat/completions`)
  sends the body as is.

## 3. Ranking method and its limits

Data: the public catalog already embeds Artificial Analysis (AA) benchmark fields per model
(`benchmarks.artificial_analysis.intelligence_index`, plus domain indexes) and Design Arena ELO.
In the 2026-11-30 snapshot the **`agentic_index` and `coding_index` are null for every model**, so
no tool-calling-specific number was available from the catalog. Ranking therefore uses the AA
Intelligence Index (general capability), constrained by hard tool-calling requirements, and bounded
by price. This is a proxy, not a tool-use benchmark. **UNVERIFIED:** per-model tool-calling success
rates; OpenRouter's `collections/tool-calling-models` page and third-party ranking posts
(tokenmaxxing.com/openrouter-rankings, teamday.ai) were returned by search but could not be
confirmed and disagree on model names and dates. A free-model benchmark post reports 44 of 44
answered tool calls correct across nine free models (small, short window; **UNVERIFIED**).

Rules (implemented in `infra/scripts/build-openrouter-plan-catalog.mjs`):

1. Candidates: id without `:` or `~`; `tools` in supported parameters; output modality text only;
   context at least 128k; released on or after 2026-03-01; no expiration date; headline price above
   zero (no `:free` variants); AA intelligence index at least 10 in the catalog.
2. Floor price: cheapest endpoint that supports `tools` with at least 95% 1-day uptime. Blend =
   (3 x input + output) / 4 per 1M tokens.
3. Plan bands by floor blend: free at most $0.30, growth at most $1.50, business at most $4.00,
   enterprise unbounded. Top ten by AA index within the band. Free must contain GLM 5.3 Flash.
4. Default: cheapest floor blend of the ten, except free = GLM 5.3 Flash (also the cheapest of the
   free ten, $0.047 blend).
5. Out-of-ten selection (`PLAN_EXTRA_MODEL_BLEND_CAP_USD_PER_1M`): free none, growth 1.5, business 4,
   enterprise unbounded, judged on the catalog list price blend; unknown price fails closed.

Sources and dates: OpenRouter `GET /api/v1/models` and `/api/v1/models/{id}/endpoints`, fetched
2026-11-30 (475 models in the catalog, 54 candidates after rule 1). AA values are those embedded by
OpenRouter, not re-fetched from artificialanalysis.ai (**UNVERIFIED** against the AA site).

## 4. Top ten per plan (snapshot 2026-11-30)

Columns: AA index, floor price (USD per 1M in/out, provider), list price.

### free (default: GLM 5.3 Flash)

1. Claude Haiku 5.5, `anthropic/claude-haiku-5.5`, AA 36.5, floor 0.10/0.50 (Google), list 0.10/0.50
2. Muse Ember, `meta/muse-ember`, 36.1, 0.10/0.50 (Google), list 0.10/0.50
3. DeepSeek V4.1 Flash 1017, `deepseek/deepseek-v4.1-flash-1017`, 32.4, 0.04/0.10 (Sail Research), list 0.30/1.20
4. Inkling 2 Small, `thinkingmachines/inkling-2-small`, 30.7, 0.075/0.25 (PrimeIntellect), list 0.15/0.50
5. Ling 3.1 Flash, `inclusionai/ling-3.1-flash`, 29.7, 0.075/0.225, list same
6. MiniMax M3.1 Flash, `minimax/minimax-m3.1-flash`, 29.1, 0.075/0.30 (Inferact vLLM), list 0.15/0.60
7. Qwen3.8 Flash, `qwen/qwen3.8-flash`, 28.5, 0.15/0.47, list same
8. GPT-6 Luna, `openai/gpt-6-luna`, 27.9, 0.05/0.25 (OpenAI), list 0.10/0.50
9. GLM 5.3 Flash, `z-ai/glm-5.3-flash`, 27.7, 0.0356/0.0815 (Relace), list 0.105/0.34
10. MiMo-V2.6-Flash, `xiaomi/mimo-v2.6-flash`, 26.8, 0.10/0.28 (Darkbloom), list 0.14/0.28

### growth (default: DeepSeek V4.1 Flash 1017)

1. Gemini 4 Hydrogen, `google/gemini-4-hydrogen`, 54.1, 0.75/3.75, list 1.50/7.50
2. GPT-6.1 Terra, `openai/gpt-6.1-terra`, 51.4, 0.50/2.50, list 1/5
3. Claude Haiku 5.5, 36.5, 0.10/0.50
4. Muse Ember, 36.1, 0.10/0.50
5. Hy4, `tencent/hy4`, 34.6, 0.417/1.25
6. DeepSeek V4.1 Flash 1017, 32.4, 0.04/0.10
7. GLM 5.3, `z-ai/glm-5.3`, 31.6, 0.07/1.32 (Relace), list 0.07/1.40
8. Inkling 2 Small, 30.7, 0.075/0.25
9. Gemini 3.8 Flash, `google/gemini-3.8-flash`, 30.7, 0.375/1.875, list 0.825/4.125
10. MiMo-V2.6-Pro, `xiaomi/mimo-v2.6-pro`, 29.9, 0.387/0.783

### business (default: GPT-6.1 Terra)

1. Gemini 4 Neon, `google/gemini-4-neon`, 61.5, 1.50/7.50, list 3/15
2. Gemini 4 Carbon, `google/gemini-4-carbon`, 60.1, 1/5, list 2/10
3. GPT-6.2 Sol, `openai/gpt-6.2-sol`, 57.3, 2/10
4. GPT-6.1 Sol, `openai/gpt-6.1-sol`, 54.7, 1/5, list 2/10
5. Claude Sonnet 5.5, `anthropic/claude-sonnet-5.5`, 54.7, 2/10
6. Gemini 4 Hydrogen, 54.1, 0.75/3.75
7. GPT-6.1 Terra, 51.4, 0.50/2.50
8. Gemini 4 Argon, `google/gemini-4-argon`, 50.5, 1/5, list 2/10
9. Kimi K3.1 Pro, `moonshotai/kimi-k3.1-pro`, 46.6, 0.881/5.769, list 0.253/8.80
10. GPT-6 Sol, `openai/gpt-6-sol`, 44.1, 1/5, list 2/10

### enterprise (default: Gemini 4 Hydrogen)

1. Claude Fable 5.2, `anthropic/claude-fable-5.2`, 64.8, 8/40
2. GPT-6.2 Astra, `openai/gpt-6.2-astra`, 62.2, 8/40
3. Gemini 4 Neon, 61.5, 1.50/7.50
4. Gemini 4 Carbon, 60.1, 1/5
5. Claude Opus 5.5, `anthropic/claude-opus-5.5`, 59.1, 4/20
6. GPT-6.2 Sol, 57.3, 2/10
7. GPT-6 Astra, `openai/gpt-6-astra`, 56.9, 5/25 (OpenAI), list 10/50
8. GPT-6.1 Sol, 54.7, 1/5
9. Claude Sonnet 5.5, 54.7, 2/10
10. Gemini 4 Hydrogen, 54.1, 0.75/3.75

Notes: the same model can appear in several plans. Floor prices are cheapest-endpoint prices and can
be below the headline price (for example GPT-6 Astra 5/25 against 10/50), which is why requests use
cheapest-provider routing. Entries whose floor sits at a reseller (for example "Google" serving a
Claude or OpenAI model) are as reported by the endpoints API; availability for a given Space key is
confirmed by OpenRouter only at request time.

## 5. Runtime caveats

- OpenRouter models still require an authorized OpenRouter key on the Space (existing BYOK rule;
  the platform `OPENROUTER_API_KEY` is deliberately not used for `openrouter/` models). The plan
  default therefore labels the picker and the Spaces list; it does not change the Workers AI
  fallback (`DEFAULT_WORKING_MODEL`) used when a Space has no OpenRouter key.
- Plan policy is enforced when a model is saved (`PATCH /spaces/:id/model-config`) and on every
  agent run that names an `openrouter/` model (`model_not_in_plan`, HTTP 403, with `upgrade_to`).
- The keyless catalog route is `GET /v1/models/catalog` (router to agents), cached in the
  `AGENT_CACHE` KV for six hours, serving the last copy for up to seven days if OpenRouter fails.


## 6. Speech-to-text (STT) models, snapshot 2026-11-30

Added for the dictation (mic) work. Everything here was read from OpenRouter on 2026-11-30 unless marked unverified.

Sources:
- Public catalog filtered by output modality: `GET https://openrouter.ai/api/v1/models?output_modalities=transcription` (30 models). The default `GET /api/v1/models` (474 models) does NOT list STT models; only `voxtral-small-24b-2507` appears there as a chat model with an `audio` input price.
- Per-model endpoints: `GET https://openrouter.ai/api/v1/models/<id>/endpoints` (provider list and per-endpoint price).
- API reference: https://openrouter.ai/docs/guides/overview/multimodal/stt.md and https://openrouter.ai/docs/guides/overview/multimodal/audio ; skill README https://github.com/OpenRouterTeam/skills/tree/main/skills/openrouter-stt ; model page https://openrouter.ai/x-ai/grok-stt-2.0 .

### 6.1 Does `x-ai/grok-stt-2.0` exist?

Yes. The exact id is `x-ai/grok-stt-2.0` (name "SpaceXSI: Grok STT 2.0", successor to `x-ai/grok-stt-1.0`, listed 2026-11-10 by search results; one endpoint, provider xAI, tag `xai`, endpoint `x-ai/grok-stt-2.0-20260918`, uptime 100% over 1d/30m/5m at fetch time). Price $0.0000277778 per second input audio ($0.0017/min, $0.10/h). The ids `x-ai/grok-stt` and `x-ai/grok-stt-1.0` are not in the transcription catalog on this date (a search result for the 1.0 page says no provider has served it since 2026-11-15; unverified). `supports_diarization` is reported false on the endpoint although the model description mentions optional diarization (conflict, unverified).

### 6.2 All 30 STT models (sorted by price)

| id | price | endpoints (provider, price/s) | notes |
|---|---|---|---|
| `openai/gpt-4o-mini-transcribe` | $1.25/1M in, $5.00/1M out | OpenAI 1.25e-06 | |
| `google/gemini-3.5-transcribe` | $2.00/1M in, $12.00/1M out | Google AI Studio 2e-06 | |
| `openai/gpt-4o-transcribe` | $2.50/1M in, $10.00/1M out | OpenAI 2.5e-06 | |
| `nvidia/nemotron-3.5-asr-streaming-multilingual-0.6b` | $3.33e-06/s ($0.0002/min, $0.01/h) | DeepInfra 3.33e-06 | |
| `qwen/qwen3-asr-0.6b` | $3.33e-06/s ($0.0002/min, $0.01/h) | PrimeIntellect 3.33e-06, DeepInfra 3.33e-06 | |
| `openai/whisper-large-v3-turbo` | $3.33e-06/s ($0.0002/min, $0.01/h) | DeepInfra 3.33e-06, PrimeIntellect 1.11e-05, Groq 1.11e-05 | |
| `qwen/qwen3-asr-1.7b` | $7.5e-06/s ($0.0004/min, $0.03/h) | PrimeIntellect 7.5e-06, DeepInfra 7.5e-06 | |
| `openai/whisper-large-v3` | $7.5e-06/s ($0.0004/min, $0.03/h) | DeepInfra 7.5e-06, Together 2.5e-05, Groq 3.08e-05 | |
| `moondream/parakeet-ultra` | $1.67e-05/s ($0.0010/min, $0.06/h) | PrimeIntellect 1.67e-05 | |
| `nvidia/nemotron-3.5-transcribe` | $1.67e-05/s ($0.0010/min, $0.06/h) | PrimeIntellect 1.67e-05, DeepInfra 3.33e-05 | |
| `mistralai/voxtral-mini-3b-2507` | $1.67e-05/s ($0.0010/min, $0.06/h) | DeepInfra 1.67e-05 | |
| `nvidia/parakeet-tdt-0.6b-v3` | $1.67e-05/s ($0.0010/min, $0.06/h) | PrimeIntellect 1.67e-05, Together 2.5e-05 | |
| `x-ai/grok-stt-2.0` | $2.78e-05/s ($0.0017/min, $0.10/h) | xAI 2.78e-05 | |
| `meta/muse-voice-transcribe-1.0` | $5e-05/s ($0.0030/min, $0.18/h) | Meta 5e-05 | |
| `mistralai/voxtral-small-24b-2507-stt` | $5e-05/s ($0.0030/min, $0.18/h) | DeepInfra 5e-05 | |
| `mistralai/voxtral-mini-transcribe` | $5e-05/s ($0.0030/min, $0.18/h) | Mistral 5e-05 | |
| `mistralai/voxtral-mini-transcribe-3-0` | $5.83e-05/s ($0.0035/min, $0.21/h) | Mistral 5.83e-05 | |
| `elevenlabs/scribe-v2` | $6.11e-05/s ($0.0037/min, $0.22/h) | ElevenLabs 6.11e-05 | |
| `elevenlabs/scribe-v2-medical` | $6.11e-05/s ($0.0037/min, $0.22/h) | ElevenLabs 6.11e-05 | |
| `mistralai/voxtral-small-transcribe-3-0` | $6.67e-05/s ($0.0040/min, $0.24/h) | Mistral 6.67e-05 | |
| `deepgram/nova-3` | $7.17e-05/s ($0.0043/min, $0.26/h) | Deepgram 7.17e-05 | |
| `openai/gpt-transcribe` | $7.5e-05/s ($0.0045/min, $0.27/h) | OpenAI 7.5e-05 | |
| `assemblyai/universal-3-6-pro` | $8.33e-05/s ($0.0050/min, $0.30/h) | AssemblyAI 8.33e-05 | |
| `assemblyai/universal-3-5-pro` | $8.33e-05/s ($0.0050/min, $0.30/h) | AssemblyAI 8.33e-05 | |
| `fish-audio/transcribe-1-pro` | $0.0001/s ($0.0060/min, $0.36/h) | Fish Audio 0.0001 | |
| `fish-audio/transcribe-1` | $0.0001/s ($0.0060/min, $0.36/h) | Fish Audio 0.0001 | |
| `openai/whisper-1` | $0.0001/s ($0.0060/min, $0.36/h) | OpenAI 0.0001 | |
| `google/chirp-3` | $0.000267/s ($0.0160/min, $0.96/h) | Google 0.000267 | |
| `microsoft/mai-transcribe-2` | $0.1/s ($6.0000/min, $360.00/h) | Azure 0.1 | price field looks like a unit error, treat as unverified; |
| `microsoft/mai-transcribe-1.5` | $0.36/s ($21.6000/min, $1296.00/h) | Azure 0.36 | price field looks like a unit error, treat as unverified; expires 2026-12-22; |

Token-priced models (`google/gemini-3.5-transcribe`, `openai/gpt-4o-transcribe`, `openai/gpt-4o-mini-transcribe`) bill input and output tokens, so their per-minute cost depends on the audio and transcript length; Naelao reserves with an estimated per-second rate and settles from the response `usage.cost`.

### 6.3 API shape

- Dedicated endpoint, not chat: `POST https://openrouter.ai/api/v1/audio/transcriptions`. It is NOT OpenAI compatible for JSON bodies: send `{"model": "...", "input_audio": {"data": "<base64 raw bytes, not a data URI>", "format": "webm"}, "language": "en"}`. An OpenAI-style `multipart/form-data` (`file`, `model`, ...) is also accepted.
- Optional fields: `language` (ISO-639-1, auto-detected when omitted), `prompt`, `temperature`, `response_format` (`json` | `verbose_json`), `timestamp_granularities`, `diarize`, `keyterms`, `provider`, `user`, `session_id`, `trace`.
- Formats: wav, mp3, flac, m4a, ogg, webm, aac; support varies by provider and a format that does not match the bytes fails. Multipart cap 25 MB; upstream timeout 60 s per request.
- Response: `{"text": "...", "usage": {"seconds": 9.2, "total_tokens": 113, "input_tokens": 83, "output_tokens": 30, "cost": 0.000508}}` plus header `X-Generation-Id`.
- Billing: per second of input audio or per token depending on the model. BYOK requests are billed only the OpenRouter platform fee.
- Chat with `input_audio` (Responses/Chat Completions) is a separate feature for audio-capable chat models and is not used for dictation.

### 6.4 Cheapest-provider routing for STT

The docs say `provider.order`, `only` and `ignore` are not applied to transcription requests; `provider.zdr` and `data_collection` are. Whether `provider.sort = "price"` is honoured for STT is not documented (unverified). Most STT models have one endpoint, so routing rarely matters; multi-provider cases (cheapest first): `openai/whisper-large-v3-turbo` DeepInfra 3.33e-6 < PrimeIntellect/Groq 1.11e-5; `openai/whisper-large-v3` DeepInfra 7.5e-6 < Together 2.5e-5 < Groq 3.08e-5; `qwen/qwen3-asr-0.6b` and `1.7b` tie. No `provider` block is sent for STT: OpenRouter's default routing already prefers the lowest price among healthy endpoints, `require_parameters` is meaningless without `supported_parameters` (all STT endpoints report an empty list) and an unknown routing field could be rejected. Metering uses the receipt (`usage.seconds`, `usage.cost`) so a dearer fallback endpoint is billed at what it really cost. Whether `sort: "price"` would be honoured for STT remains unverified.

### 6.5 Why the old mic was wrong (summary; code facts in section 7)

The dictation route used Workers AI `@cf/openai/whisper` (the original Whisper binding (not Whisper large v3; its language handling and accuracy are well below the OpenRouter STT models)) and fed it the browser's `audio/webm;codecs=opus` container bytes as a plain byte array, which that binding does not decode. Details and the fix are in section 7.

### 6.6 Chosen default

`x-ai/grok-stt-2.0` (the owner's choice; verified to exist, one live endpoint, $0.10/h). Cheapest verified alternatives for the free plan: `openai/whisper-large-v3-turbo` (DeepInfra, $0.012/h), `qwen/qwen3-asr-0.6b` ($0.012/h).

## 7. Dictation: root cause, fix, live result (2026-11-30)

Root cause, from code (not guessed): the shell mic (`ComposerDock` -> `transcribeVoice`) recorded `audio/webm;codecs=opus` with `MediaRecorder` and POSTed the container bytes to the router's unauthenticated `/api/voice/transcribe`, which ran Workers AI `@cf/openai/whisper` with `{ audio: [...bytes] }`. That binding was given a WebM container it does not decode (the route decoded only Ogg to WAV, and even that path is skipped inside workerd), so the model transcribed noise and returned plausible but wrong text. No `language` was passed and no duration or confidence was returned. Second defect: the recorder fell back to `new MediaRecorder(stream, { mimeType: "audio/webm" })`, which throws on Safari/iOS (they record `audio/mp4`), so dictation was unavailable there. Third: no authentication, plan, billing or per-Space model, so the model could not be chosen or metered.

Fix: the mic records in the first format the browser really supports (`audio/webm;codecs=opus`, `audio/webm`, `audio/ogg;codecs=opus`, `audio/mp4`), uploads the bytes untouched with their real content type to `POST /v1/spaces/:spaceId/voice/transcribe` (agents worker), which sends them as `input_audio` with the matching OpenRouter `format` (`webm`, `ogg`, `m4a`) to `x-ai/grok-stt-2.0` (plan default) via the platform key or the Space's own key, metered through the billing worker's STT reservation. The old router route and its Workers AI binding are left in place but unused by the shell.

Evidence level (be exact): catalog, ids, prices and API shape are LIVE reads of OpenRouter's public endpoints on 2026-11-30 (the response shape and usage fields come from OpenRouter's STT guide, not from a request Naelao made). Unit tests (mock) cover the catalog, payer table, hour/day/week caps against real SQLite, the billing routes, template validation and activation fallback, and the capture encoding. Staging deploys: billing `769f9f3d`, spaces `3b2e9c0e`, router `730a17e8`, agents `daa8bae0`, shell Pages `naelao-shell-staging`; unauthenticated calls to both new routes return 401 through the staging router (routes are wired). NOT done: a live transcription of a clip (a flite-generated 3.5 s phrase, `ffmpeg flite` -> webm/opus, 12 KB, was prepared) and the usage-row check, because they need a staging account session and creating a test account was not authorized in this run. Resume: with a staging session token and Space id, `POST $ROUTER/v1/spaces/$SPACE/voice/transcribe` with `content-type: audio/webm;codecs=opus` and the clip; expect `{ok:true,text,model:"x-ai/grok-stt-2.0",payer:"platform"}`, then `GET .../voice/stt-models` usage shows >0 seconds and `usage_events` has an `stt_seconds` row. Production deploys were held until that check passes.

### Owner model change — 2026-11-30

The owner selected `openai/whisper-large-v3-turbo` as the plan default. Qwen3 ASR 0.6B remains
selectable on Free and above; Qwen3 ASR 1.7B remains selectable on Growth and above. Grok is no
longer the default. The default/fallback, template activation and request tests now expect Whisper
Turbo, with estimated catalog cost about $0.012/hour at the 2026-11-30 snapshot; settled billing
continues to use the provider usage receipt's actual cost.

The owner authorized production deployment. The authenticated staging transcription and usage-row
check is still a pre-production acceptance gate: staging's unauthenticated 401 route probe does not
prove provider transcription or billing. Resume with a staging session and Space ID, run the
transcription and verify the corresponding `stt_seconds` usage row, then deploy this model change to
production under the approved workflow. Do not claim production deployed before that gate passes.
