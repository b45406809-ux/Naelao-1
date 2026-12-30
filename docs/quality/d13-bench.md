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

Owner decision (2026-12-29): a Space without its own key uses Naelao's key, within plan limits (`voice/platform-audio-key.ts`). No provider call was made up to here, so no spend.

### B14 baseline (2026-12-29, `1d0001536`, staging): target missed

4 calls of 5 turns after the payer change: 20 of 20 utterances heard and answered with audio. Time from the end of
speech to the first sound: **p50 5.6 s, p95 7.8 s** (targets 1.2 s and 2.0 s). Key balance change about $0.04.

Read it with care:

- The utterances are LibriSpeech book sentences, not the "no-tool turns" the spec asks for. The planner treated
  several as tasks (6 script runs, median 27 s), so the first sound was often the "Let me check that" filler and a
  later turn met a still-running task. It measures time to first sound, not time to the answer.
- The floor today is the 650 ms end-silence, batch speech recognition of the whole utterance, a 1.5 s filler delay
  and one synthesis request, so 1.2 s is out of reach without streaming recognition or a shorter path.

Next: time each stage in the voice worker, and repeat with short spoken questions that need no tool.

### B14 short questions with stage timing (2026-12-29, `4b0267b45`, staging): target missed

4 calls of 5 turns of short general questions: 20 of 20 answered. End of speech to first sound: **p50 7.5 s,
p95 11.0 s** (worse than the 5.6 / 7.8 s baseline, which used other utterances an evening earlier). Median per stage from
the `voice timing:` log lines: end-of-turn silence 0.65 s (preset), recognition 2.3 s (n=19), planner first text 1.1 s
(n=2), speech first audio 2.3 s (n=21). Recognition and speech are each one request-at-a-time OpenRouter call and are
together most of the delay. The 1.2 / 2.0 s targets are not reachable this way; they need a streaming recognition and
speech provider, which is an owner decision. Key balance change about $0.04.

## D13.M1.1 voice activity detection (2026-12-30, model-free): target met

`scripts/qa/vad-bench.mjs`: 200 LibriSpeech test-clean recordings with pink noise (MUSAN not used), 20 ms frames,
speech segments with pauses under 500 ms filled, one second of noise before the speaker starts.

| Noise | F1 before | F1 after | Target |
|---|---|---|---|
| 20 dB | 0.952 | 0.968 | — |
| 10 dB | 0.821 | **0.903** | 0.9 |
| 5 dB | 0.546 | 0.781 | — |

The miss was recall: quieter parts of words fell under three times the noise floor. Speech still starts at that ratio;
for 300 ms after speech it is held at 1.8 times the floor, on the mean of the last three frames. Figures with real call
noise and soft speakers are unmeasured.

## Where the time went, and speech model timings (2026-12-30)

Staging logs of the B14 run: each access check 0.2–0.5 s (made three times before a reply's first sound), a billing
reservation 0.25 s, a billing settlement 0.7 s that recognition waited for. Called directly, the same models answer
far sooner than inside the product (`scripts/qa/speech-latency-bench.mjs`, 8 short recordings):

| Recognition | p50 | | Speech, first audio | p50 |
|---|---|---|---|---|
| `openai/whisper-large-v3-turbo` (current) | 0.95 s | | `x-ai/grok-voice-tts-1.0` (current) | 0.31 s |
| `qwen/qwen3-asr-0.6b` | 0.59 s | | `microsoft/mai-voice-2.1-flash` | 0.32 s |
| `x-ai/grok-stt-2.0` (8× price) | 0.30 s | | `google/gemini-3.8-flash-lite-tts` | 0.41 s |

Changed: one access check per step runs alongside the others and the speech request, and recognition returns before
billing settles. Models kept: on 6 utterances each from Multilingual LibriSpeech, `qwen3-asr-0.6b` made more errors
than Whisper (French 8.5% vs 3.0%, Spanish 3.6% vs 2.2%, German 19.5% vs 11.2%, Italian 17.7% vs 12.2%).

### B14 after the waits were removed (2026-12-30, `216b4ec12`, staging)

4 calls of 5 short turns, 20 of 20 answered. **p50 4.5 s (was 7.5), p95 7.4 s (was 11.0).** Stage medians: speech
first audio 0.75 s (was 2.3), recognition 1.5 s (was 2.3), planner first text 1.3 s, plus 0.65 s end-of-turn silence.
The 1.2 s target is still missed. Next levers: recognition that starts while the caller speaks, and a faster first
reply from the planner. Key balance change about $0.04.

