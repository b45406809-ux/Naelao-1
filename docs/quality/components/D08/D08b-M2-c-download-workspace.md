id: D08b.M2.c          catalog: C0648      owner-domain: D08b Browser and web access
contract: Downloads reject payloads above the configured cap, normalize content type, sanitize filenames, publish bytes through checked workspace CAS, and return path/metadata instead of bytes.
callers: Knowledge `/internal/web-search/download` → bounded streaming/base64 response → Agents `web-search.download_file` → workspace CAS.
stores: checked Project workspace prefix; only bounded payload bytes reach storage.
tests: Knowledge `web-fetch.test.ts` provides an 18 MiB streamed PDF and verifies early refusal/cancellation at 12 MB configured cap; Agents `prebuilt/web-search.test.ts` verifies binary bytes, MIME resolution, CAS branch revision, `../secret.txt` sanitized to `downloads/secret.txt`, no content in tool result, and filename upper bound.
cost classes used: T0 local Vitest
metrics: Knowledge download/fetch suite 18/18; Agents download suite 6/6; both worker typechecks and `git diff --check` pass.
defects: none opened in this slice.
rulings: keep the current 12 MB binary cap, below the spec's 17 MiB ceiling — cost if wrong: larger files require a separate approved transfer path.
competitors read: none in this leaf.
claims: none recorded.
optimizations tried: stream/cancel above the cap and store decoded bytes without returning them to the model.
status: open — local size, normalization, CAS and no-context contract verified; no live download performed.
