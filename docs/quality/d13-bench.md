# D13 voice benchmarks

## B16 transcription accuracy (2026-12-29)

200 LibriSpeech test-clean utterances (English only) through OpenRouter (`scripts/qa/stt-accuracy-bench.mjs`).
Word error rate, 0 failed requests, $0.036 in total:

| Model | Clean (target 10%) | Noise 10 dB (18%) | 8 kHz telephone (20%) | Cost, three runs |
|---|---|---|---|---|
| `openai/whisper-large-v3-turbo` (current default) | 3.4% | 6.3% | 3.4% | $0.022 |
| `qwen/qwen3-asr-0.6b` (current fallback) | 2.6% | 3.5% | 2.9% | $0.015 |

All targets met. Qwen was more accurate and cheaper here; its latency and other languages were not measured, so the
default is unchanged until B14.

## B15 barge-in (2026-12-29)

`workers/agents/src/voice/telnyx-media-bridge.test.ts`, 50 interruptions, model-free.

- Phone: the carrier's audio is cleared after 60 ms of caller speech (three 20 ms frames), 50 of 50. Target p95
  300 ms: met in the bridge; the network leg to the carrier is not included.
- Browser: the voice library stops playback after two loud 100 ms chunks, so 100–300 ms by its own constants
  (`agents` 0.28.1 `voice/client.js`). Calculated, not measured.

## B17 cost per minute (2026-12-29)

Estimate from list prices, one US phone minute with the bot speaking about half of it.

| Part | Per minute |
|---|---|
| Transcription (whisper-large-v3-turbo, B16 cost) | $0.0002 |
| Replies (DeepSeek V4.1 Flash 1214, about six turns) | $0.0003 |
| Speech (`openai/gpt-audio-mini` $2.40/M audio tokens, or a $15/M-character voice) | $0.004–0.007 |
| **AI part** | **about $0.005–0.008** (target $0.05 or less: met) |
| Telnyx US line, call control and media streaming | $0.009 inbound, $0.011 outbound |
| **All in** | **about $0.014–0.019** |

Comparison: Vapi charges $0.05 a minute before model, voice and line; Retell about $0.07–0.31. Sources:
<https://telnyx.com/pricing/voice-api.md>, <https://zeeg.me/en/blog/post/vapi-ai-pricing>,
<https://www.cloudtalk.io/blog/retell-ai-pricing/> (read through search summaries; the Vapi and Retell figures are
third-party). The audio-token count per second is an assumption; no real call was billed.

## B14 owner voice latency (2026-12-29): blocked, not measured

`scripts/qa/voice-latency-bench.mjs` against staging found three faults before any timing:

- the web voice socket returned 404 at the router (fixed, `3e676b256`);
- a Space with no `openrouter.ai` egress grant refused recognition (fixed, `4c5cb7e42`);
- a call needs the Space's own OpenRouter key (`llm_byok_active::openrouter`); without one it starts and then says
  "Speech recognition connection was lost". No staging Space has such a key.

Resume when the owner decides who pays for calls (Naelao's key within plan limits, as dictation does, or the
Space's own key) or adds a key to a test Space. No provider call was made, so no spend.

