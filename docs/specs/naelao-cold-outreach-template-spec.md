# Naelao Cold Outreach template

**Product direction recorded 2026-12-28 (owner).** A Project template that lets a person run cold
email without learning domains, DNS, mailboxes, warmup or a sending tool, at a low price. The owner's
comparison is Whop Ads: the seller never opens a Meta ad account because Whop owns it.

This is product direction and design proposal, not an implementation or release authorization. The
[master spec](naelao-master-spec.md) governs wave order, security, spend, testing and deployment. No
leaf is closed, reordered or started here, and no vendor contract, purchase, flag or outward message is
approved. The $29 price in section 1 is a decided target; charging it is not yet authorized.

**Owner direction** marks the owner's decision. **Proposal** still needs the owner's review. Vendor
prices and terms were read on 2026-12-28 from the linked pages; recheck them before any commitment.

## 1. Goal and modes

**Owner direction.** One template, "Cold Outreach", with three modes. Managed is the main version; the
other two are options for advanced users:

| Mode | Who sends | What the user connects | Status |
| --- | --- | --- | --- |
| **Managed (default)** | The Naelao bot, from mailboxes Naelao buys and sets up for that customer | Nothing outside Naelao | Approved for the spec, 2026-12-28 |
| Starter | The Naelao bot, a few emails a day on a schedule | Their own business mailboxes, by OAuth | Approved for the spec |
| Scale | Instantly, through its MCP server | Their own Instantly account, by API key | Approved for the spec |

**Owner direction.** It must be easy for people who do not understand email infrastructure, and cheap.
Starter and Scale ask the user to hold accounts elsewhere, so Managed is the main version. Naelao holds
the vendor account, sets up domains and mailboxes, and charges one price on the Naelao bill. The user
answers questions about the offer and customer and approves the campaign.

**Owner decisions (2026-12-28).**

- Managed is the main version.
- Target price: **$29 per month, as an add-on to a paid Naelao plan**. It is not sold alone or on the
  free plan. AI usage comes from the plan's normal allowance.
- Launch country: **United States only**.

**Proposal.** US only applies to both sides: the customer is a US business and every recipient is in the
US. A recipient whose country is unknown is refused, not assumed to be in the US. This applies to all
three modes at launch.

## 2. What the template installs

- An outreach bot with instructions for audience, copy, campaign launch and reply sorting.
- Setup questions: offer, target customer, sender name, postal address, daily limit, countries.
- A schedule that checks replies. It stops the sequence for anyone who replies or opts out.
- Approval before each purchase and before each campaign starts. The approval shows the audience size,
  the copy, the daily limit and the cost.
- Do-not-contact and opt-out handling, on in every mode. The template cannot turn it off.

## 3. Connect button (reusable by every template)

Today a template lists `requiredCredentials` as a name, description and required flag only. Setup
fields refuse secret wording by design, so a key cannot be collected there.

**Proposal.** A template requirement names a provider and a connection method, and activation shows a
"Connect <provider>" button:

1. OAuth where the provider supports it for this use; otherwise a secure key form with a link to the
   provider's key page.
2. Naelao makes one read-only call to check the connection before showing "Connected".
3. The key goes to the existing credential vault, never to setup fields, chat, logs or model context.
4. The template stays inactive, with a plain reason, until its required connections work.

[Instantly documents API-key login only](https://developer.instantly.ai/mcp/authentication) for its MCP
server; no OAuth for outside apps was found.

## 4. Can Naelao resell?

| Vendor | Resale position found | Cost found |
| --- | --- | --- |
| Instantly | [Terms](https://instantly.ai/terms) forbid resale. Clause 4.11 allows agencies serving their own clients, but not resale as a standalone product outside its white-label features. Serving clients through an API integration without disclosing them on request needs a signed agreement. | [$47/month](https://instantly.ai/pricing.md) Growth |
| Smartlead | [Its FAQ says yes](https://www.smartlead.ai/faq/agencies-and-white-label), with white-label from Pro. Full terms not reviewed. | [$94/month Pro plus $29/month per client](https://www.smartlead.ai/pricing.md). Base ($39) has no API. |
| Infraforge | [Has a reseller program](https://www.infraforge.ai/whitelabel): white-label, 20% revenue share. Customers pay through its white-label site. | [About $4/month per mailbox, 10 minimum, domains $14/year](https://www.infraforge.ai/pricing) |
| Zapmail | [Standard terms](https://zapmail.ai/Terms-&-Conditions) do not allow it: the licence is for internal business operations, non-sublicensable (21.2), with no selling unless expressly permitted (21.3). Its owner, Outbox Labs, runs the reseller program below. | [$39/month for 10 mailboxes, $99 for 30](https://zapmail.ai/pricing), before discounts |
| Cold Mail Reseller (Outbox Labs) | **Yes, confirmed by email 2026-12-28**: under our own brand, through the API, subject to its [reseller terms](https://coldmailreseller.com/coldmail-reseller/terms). First choice; see 4.1. | $3/month per mailbox up to 1,000, then $2.70; Google mailboxes $4.50 after 12 months. Warmup $1/month per mailbox. New .com $11.99, renewal about $15. |

**Consequence.** Instantly stays bring-your-own (Scale). Smartlead resale costs at least $29 per
customer before mailboxes, so it cannot be the cheap option. The cheap Managed design is wholesale
mailboxes from a vendor that agrees in writing, with the Naelao bot doing the sending as in Starter.

**Zapmail terms to plan for.** The account holder is the sender of every message (17), so Naelao may
carry that role unless a reseller agreement says otherwise. Scraped or purchased lists without a lawful
basis are banned (17). Abuse queries must be answered within 5 business days, including list sources and
sending logs (17.1). Accounts can be ended for convenience (24.3), and refunds are discretionary (7).

**Cost against the $29 target (3 mailboxes, 1 domain, quoted 2026-12-28).** At 12 cold emails per mailbox
per weekday, this is about 790 emails a month.

| Per customer per month | First 12 months | After 12 months (Google) |
| --- | --- | --- |
| Mailboxes | $9.00 | $13.50 |
| Warmup | $3.00 | $3.00 |
| Domain | $1.00 | about $1.25 |
| **Vendor cost** | **$13.00** | **about $17.75** |
| Left from $29 | $16.00 | about $11.25 |

What is left must cover card fees, AI usage, lead data, refunds, replacement mailboxes and abuse losses.
The domain is paid for a year up front, so a customer who leaves early leaves part of it unrecovered.

### 4.1 Cold Mail Reseller: what the email and terms say

- **Wallet.** At least $300 prepaid, needed for the sandbox and kept topped up when live. Payments are
  non-refundable (5.1). A top-up is a purchase and needs owner authorization.
- **Separation.** Each customer is a separate user, and each domain has its own Google or Microsoft workspace.
- **Suspension.** Immediate and without notice, with no reactivation (8.1, 8.3). Suspended mailboxes are not
  refunded or replaced. The effect on our whole reseller account of one bad customer is not stated.
- **Responsibility.** Naelao must make sure customers comply, gives them first support and indemnifies the
  vendor. Vendor liability is capped at 30 days of fees.
- **Only Google and Microsoft** mailboxes are offered, and their policies decide suspensions.

**Unresolved conflicts between the email and the published terms (terms last updated 2025-11-20):**

1. Domains: the email allows renewal and transfer out. The terms say one year only, no renewals and no
   transfers (2.2, 4.2), and ban migrating service outside its ecosystem (7). The email says to follow the
   email, but the terms call themselves the complete agreement.
2. Mailboxes: the email prices them after 12 months. The terms give no renewal beyond one year (4.3).
3. Use: the email says the mailboxes are built for B2B outreach. The terms ban "unsolicited bulk email" (7)
   and require following Google and Microsoft policy, and Gmail's bans unsolicited commercial mail.

Get these fixed in a signed agreement or amended terms before any top-up.

## 5. Protecting Naelao (Managed mode)

**Proposal.** Each control is required before the first outside customer.

| Risk | Control |
| --- | --- |
| Complaints damage Naelao's own mail | Never send cold email from a Naelao domain, the Naelao Email worker or its Cloudflare account. Each customer gets separate domains and mailboxes, never shared or reassigned. |
| One customer harms the rest | Separate vendor workspaces where offered, and at least two mailbox vendors before scale so one ban does not stop everyone. |
| Spammers and scammers sign up | Paid plan and verified card, verified business identity and website, no free trial of sending, blocked categories, and manual review of early campaigns. |
| Volume abuse | Hard limits in code, which the bot, user and template cannot raise: a per-mailbox daily cap, a slow ramp for new mailboxes and a per-Space cap. |
| Bad lists | Verify addresses before sending and refuse lists above a set failure rate. |
| Spam complaints and bounces | Automatic pause per mailbox, then per Space. Google says to [stay below 0.10% and never reach 0.30%](https://support.google.com/a/answer/81126) spam rate. Low volumes may not show in Postmaster Tools, so bounces and opt-outs also count. |
| Legal claims | The customer is the named sender, with a real postal address and working opt-out in every email. Acceptable-use terms, customer indemnity and a country allow-list, set to the US only. Naelao may still share liability, so a lawyer reviews this first. |
| Repeat contact after opt-out | A do-not-contact list checked immediately before every send, kept after campaign deletion subject to privacy review. |
| Unpaid vendor bills | Prepay. Buy domains only after payment settles. A spend cap per customer and a platform-wide cap. |
| A bot is tricked by a reply | Replies are untrusted content. They cannot change limits, recipients or approvals, or trigger purchases. |
| An incident | One switch stops all Managed sending. Every send, approval, purchase and pause is audited. |

Limits are enforced where the send happens, not by bot instructions.

## 6. Open questions (owner decisions; do not invent answers)

Decided 2026-12-28: Managed is the default, the target is $29 per month as an add-on to a
paid Naelao plan, and launch is US only.

1. What $29 includes, and refund rules. Proposal: 3 mailboxes, 1 domain and a cap of about 790 emails a
   month once warmed up.
2. Is Cold Mail Reseller the vendor, once the section 4.1 conflicts are fixed in a signed agreement? No
   contract, sign-up or wallet top-up is approved here.
3. Who does the legal review of the terms, and when?
4. Does the customer keep the domains when they leave? Proposal: yes, by transfer, if the signed agreement
   allows it. Do not promise it before then.
5. **Gmail policy.** [Gmail's policy](https://www.google.com/gmail/about/policy/) prohibits unsolicited
   commercial mail. This also affects Managed if its vendor supplies Google mailboxes, so ask the vendor
   about it and compare non-Google mailboxes. Starter must refuse personal Gmail accounts and a customer's main company domain.
   Decide whether Starter accepts Google mailboxes at all, or only providers that allow this use. The
   connector's own terms must also allow it.

## 7. Suggested order and acceptance

1. Connect button and connection check, with model-free contract tests.
2. The template with do-not-contact, caps and approvals; synthetic recipients only.
3. Starter: a scheduled sequence against a fake mailbox stops on reply, opt-out, bounce or cap.
4. Scale: the Instantly connection, tested with a fake server and then an owner-supplied trial key.
5. Managed (the launch version; steps 1 to 4 do not have to ship first, but the do-not-contact, cap and
   approval work in step 2 does): only after section 6 is answered, vendor permission is in writing and every section 5
   control has a failing-first test.

Sending to a real person, buying a domain or mailbox, signing with a vendor and production rollout each
need separate owner authorization.
