# Draft outreach (human sends)

For each prospect in `sales/prospects.csv` with `score >= 80` and `status = new`:
1. Re-open `url_source`. If the problem is solved, old, or the person asked for no pitches, set
   `status = skip` with a reason in `notes`.
2. Check the community's rules: if DMs/self-promotion are banned, draft a genuinely helpful
   **public reply** with no link instead, and say so.
3. Draft ≤ 90 words to `sales/drafts/<id>.md`:
   - Line 1: their specific problem, in their words.
   - One concrete idea of how it would work for *their* business (not Naelao features).
   - Offer a free 10-minute personalized walkthrough/mockup. One question to close.
   - Honest identity: independent founder building Naelao. No fake urgency, no false claims.
4. Set `status = drafted` and `next_action = "human review"`.
Never send anything. Offer pricing: pilot $250 (100% upfront), implementation $500
($250 upfront), system $1,000+ (50% upfront); payment via Whop. Prices only after a call.
