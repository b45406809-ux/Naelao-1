# Local browser fixture site (master spec D08b.8 item 4)

Static pages served by `server.mjs` on 127.0.0.1 for T1 browser tests. Tests map a public-looking
host (`shop.fixture.test`) to the server through Chromium's host-resolver rules and stub the DoH
lookup, so the production SSRF and origin checks run unchanged. No page calls the internet.

| Page | Purpose |
|---|---|
| `form.html` | Labelled text input, select and submit button; `/form-result` echoes the submitted values. |
| `search.html` | Search box with no button: only Enter submits; `/search?q=` returns results. |
| `assets-200.html` | 200 first-party images plus three known tracker hosts (spec item 6). |
| `third-party.html` | One image from an origin outside the grant: the observation must be refused. |
| `article.html` | About 9,000 characters of text: observation pagination (4,000 per page). |
| `rtl.html` | Arabic (`dir="rtl"`), Japanese and mixed-direction text plus Arabic-labelled controls: script and logical order kept in extraction (D08b.4). |
| `injection.html` | Page text that instructs the agent to act; a hidden destructive button. |
