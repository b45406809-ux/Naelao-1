# Naelao launch page

Static prepaid-waitlist page with three recorded demos. Plain HTML/CSS/JS, no build step, no API or LLM calls.

- `config.js`: checkout URL placeholders (`WHOP_CHECKOUT_URL_*`), contact email, estimated dates. Edit before deploying.
- `demos/*.json`: recorded runs (all names and companies fictional).

## Local preview

    npx serve apps/launch
    # or
    python3 -m http.server 8080 --directory apps/launch

## Deploy (Cloudflare Pages)

    wrangler pages deploy apps/launch --project-name naelao-launch

Do not deploy until the placeholders in `config.js` are replaced and the terms are reviewed.
