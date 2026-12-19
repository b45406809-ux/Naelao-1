# Naelao operators, operator templates and client Projects

**Product direction recorded 2026-12-19 (owner).** This addendum records the Naelao operator model,
operator templates, and how an operator's client is held as a Project or a subspace, including
promotion from one to the other. It is product direction and design proposal, not an implementation
or release authorization. The [master spec](naelao-master-spec.md) governs wave order, security,
spend, testing and deployment. Part 24 (Shared Projects and reusable Bots) governs Project identity,
membership and isolation; nothing here relaxes it. No leaf is closed, reordered or started by this
addendum, and no schema, flag, price or payout is approved by it.

Text marked **Owner direction** is the owner's decision. Text marked **Proposal** is a suggested
design that still needs owner review before implementation. Section 8 lists open questions; an
executor records a `Ruling` against them only where Part 9 allows and never invents pricing,
payment or legal decisions.

## 1. Words used here

- **Naelao operator** (short: operator): a person or small team that runs a service business on
  Naelao, staffed by Bots, and sells results to its own clients. Not the same as a *platform
  operator* (Naelao staff who approve images, secrets and providers), the meaning "operator" has
  elsewhere in the repo, for example in `docs/template-runtime-profiles.md`.
- **Client**: a business the operator serves. A client does not need to learn or log in to Naelao.
- **Operator Space**: the operator's root Space (depth 0). It holds the operator's Bots, its
  shared Projects and its client subspaces.
- **Client Project**: a Part 24 shared Project (`entity_type = shared_project`) that holds one
  client's work inside the Operator Space.
- **Client subspace**: a depth-1 subspace ("department" in code and shell UI) of the Operator Space
  that holds one larger client.
- **Linked Project**: the Client Project that a client subspace is linked to and through which the
  Operator Space operates it (section 4).
- **Operator template**: a template for a client engagement, installed per client (section 5).

## 2. The operator model

**Owner direction.** Naelao's growth path for existing businesses is delivery, not selling them
another AI tool. One person can create a business on Naelao that is staffed by a workforce of Bots
by default. Instead of reselling templates or tools to businesses, that operator sells **outcomes**
to clients and delivers them from client Projects or subspaces built from operator templates.
Templates remain important as the operator's delivery kit, not as the product the client buys.

Worked example (illustration, not a release plan): an operator runs a restaurant guest-care
service. Each restaurant gets a client Project or subspace staffed by Host, Guest care, Waitlist
and Reviews Bots. The restaurant pays for results such as fewer missed bookings and answered
reviews; the operator charges a setup fee plus a monthly retainer.

| Party | Gets | Pays |
| --- | --- | --- |
| Operator | An Operator Space, operator templates, reusable Bots, a client results view, and billing support for setup plus retainer (section 6). | Naelao (section 6 open questions). |
| Client | The agreed outcome, a read-mostly results view, and approval of actions that need it. | The operator; how model and compute usage is funded is open (section 8, Q4). |
| Naelao | Operators who bring clients onto the platform. | — |

This is consistent with Part 24's motivating case ("a consultant creates a Project for each client
and invites the same Bot to five clients") and with the operator-led templates in the
[Autonomous Media and Marketing specification](naelao-autonomous-media-marketing-spec.md). That
addendum's operator view, mandate and verified-outcome rules apply to operator engagements in
general; this addendum adds the client container and promotion rules.

## 3. A client is a Project or a subspace

**Owner direction.** A client can be held as a Project rather than a subspace, depending on how
big the client is and similar factors.

**Proposal: default and guidance.** Every new client starts as a Client Project. The operator
promotes it to a client subspace when one or more of these holds; Naelao never promotes
automatically:

| Signal | Client Project is enough | Client subspace fits better |
| --- | --- | --- |
| Client people | None, or a few reviewers | Several client staff with their own roles |
| Workstreams | One engagement | Several Projects (for example guest care and marketing) |
| Coordination | Operator's own Bots and chats | Its own subspace assistant and routed blackboard messages |
| Administration | Operator administers everything | A client-side manager administers members within limits |
| Reporting | One results view | Results rolled up across several Projects |

Both forms live inside the Operator Space's SpaceDO. A subspace shares the root's SQLite and is
isolated by `space_id` (SpaceDO migration 10 comment; `docs/product-space-subspace.md`). A client
that needs its own tenant boundary, its own plan or its own administrators outside the operator's
control is neither form; see section 8, Q3.

## 4. A subspace linked to a Project

**Owner direction.** A subspace is linked to a Project so that the parent Space operates the
subspace via that Project. This makes it easy to promote a Project to a subspace.

**Existing code this builds on (current state, not yet reconciled with Part 24):**

- SpaceDO migration 81 adds `projects.subspace_id`, `graduated_at`, `graduated_by` and the
  `project_subspace_migrations` audit table; migration 82 adds the many-to-many
  `project_subspaces` table, with `projects.subspace_id` kept as the primary association.
- `POST /spaces/:spaceId/projects/:projectId/graduate-to-subspace` (root admin) creates a depth-1
  subspace with a `DEPARTMENT_LEAD` assistant, keeps the Project ID and runtime identity
  (`strategy: in_place_logical_reparent`), and records the migration.
  `GET .../subspace-migration-preflight` inventories Project-scoped rows and blockers first;
  `POST .../return-to-parent` reverses it without deleting the subspace.
- `/spaces/:spaceId/projects/:projectId/sub-spaces` lists, attaches and detaches extra subspace
  associations.

**Proposal: the link contract.**

1. A client subspace has exactly one Linked Project, recorded as the primary association
   (`projects.subspace_id`). Other Projects may also belong to the subspace through
   `project_subspaces`; they are not the link.
2. The Linked Project is a Part 24 shared Project in the Operator Space. Operator people and
   operator Bots act in the client subspace through their accepted membership in the Linked Project
   (P24.04 to P24.06), not through broad root-Space roles. The intersection rule in P24.06 applies
   unchanged; the link adds no authority.
3. Client people are subspace members. They see the subspace and the Projects in it that they are
   granted, never other clients, the operator's private Bots or the root Space.
4. Root owner and admin oversight of subspaces continues through the existing hierarchy check
   (`/hierarchy-authorize`); this addendum neither widens nor narrows it. Verify the actual root
   admin behaviour before building on it (see D02.M2.9 and D02.W4).
5. Removing the link (return to parent) leaves the subspace, its other Projects and its members in
   place and paused for operator action; it never deletes client data.

## 5. Operator templates

**Owner direction.** Naelao offers operator templates for client engagements.

**Proposal.** An operator template is one Space Template blueprint (D17, schema 2.0) whose
engagement can be installed either as a Client Project or as a client subspace, from the same
definition. It declares:

- **Crew:** the Bot roles the engagement needs (for example Host, Guest care, Waitlist, Reviews).
  Under Part 24 these are reusable operator Bots invited into the client Project, or Bots created
  for the client where the template says so; a template never copies another client's memory or
  credentials (P24.09d).
- **Setup questions:** the client facts the operator must collect, using the existing setup schema
  and owner-reviewed setup drafts.
- **Outcome measures:** the results the engagement is sold on, how each is measured from verified
  records, and the baseline. Measures follow the media addendum: proposed, pending and realized
  results are kept separate, and nothing promises income.
- **Mandate:** which actions run inside an approved plan and which need client or operator
  approval, enforced by D14 approvals, not by the template text.
- **Resources:** workflows, schedules, knowledge, skills, extensions, connectors and runtime
  profiles, each admitted at install as today (template resource proposals, runtime profiles,
  cost estimate). Templates never create spend.
- **Subspace roles (subspace installs only):** the existing symbolic `subspaceRoles` and route
  proposals; activation still never creates active routes.

Today's `ProjectTemplate` in `packages/agent-sdk/src/project-templates.ts` is Bot-shaped
(`agentName`, `systemPrompt`). Operator templates need the Part 24 shape (a Project with zero or
more invited Bots); see Q7.

## 6. Selling outcomes: setup plus retainer

**Owner direction.** Operators charge clients for outcomes, typically a setup fee plus a monthly
retainer.

**Proposal.** Naelao shows the operator, per client: outcome measures against baseline, work done,
pending approvals, Naelao cost (model, compute and tools from D10 metering, attributed per Part
24 P24.12) and contribution margin. The client sees a results view for its own Project or subspace
only. Whether Naelao invoices the client, collects payment or pays out to the operator is not
decided (Q5); until it is, operators bill clients outside Naelao and Naelao reports cost only.

## 7. Promoting a Project to a subspace

**Proposal.** Promotion reuses the existing graduation route and keeps its in-place, reversible
design. After promotion the Project becomes the subspace's Linked Project.

| Item | Carries over | How |
| --- | --- | --- |
| Project identity | Yes, unchanged | Project ID, parent SpaceDO, agent actor IDs, workflow and channel references, extension instances and container workspace paths stay (preflight `preservation`). |
| Data and files | Yes, in place | Nothing is copied; files, knowledge, workflows, schedules and receipts keep their Project keys. |
| Chats and history | Yes, in place | Chat and message IDs stay; the promotion is recorded in `project_subspace_migrations` and the audit log. |
| Bots | Memberships only | Accepted Bot memberships in the Project continue. Bots are never moved or copied, and their private chats, memory and keys stay with the Bot (Part 24). |
| Operator people | Memberships only | Their Project grants continue and become their route into the subspace (section 4). |
| Client people | Yes, re-granted | Each client person becomes a subspace member at a role no wider than their Project grant. Pending invitations stay pending. |
| Billing | Yes, unchanged | Pools, reservations and ledger references keep their Project IDs; no balance moves. |
| Lead Bot | Yes | The Project's lead Bot stays its lead; the subspace gets its own `DEPARTMENT_LEAD` assistant. |

Gaps to close before this works as proposed:

1. Graduation predates Part 24's `entity_type` (P24.02). It should accept only shared Projects;
   promoting a private Bot to a subspace should be refused (Q1).
2. Graduation copies `project_members` into subspace members only while legacy sharing is not
   retired (`isLegacySharingRetired`), and those member writes are retired (D03.W3). It must map
   the P24.04 membership store instead, with the role ceiling above.
3. The preflight counts Project-scoped tables but does not yet check Part 24 memberships, pending
   approvals, running jobs or pool state; it should, and promotion should fence writers per P24.17.
4. Return to parent must restore the same grants and refuse when client people would lose access
   to work they still need, or ask the operator to resolve it first (Q6).

Required evidence follows Part 24.9 style: provider-free fixtures with two clients, identical file
names and markers, promotion of one, and checks that no marker crosses clients, no grant widens,
history and balances are unchanged, and return to parent restores the prior state.

## 8. Open questions (owner decisions; do not invent answers)

1. **Which rows can be promoted?** Proposal: shared Projects only. Confirm, and decide what happens
   to existing graduated rows that are Bots.
2. **Size thresholds.** Is the section 3 guidance enough, or does the owner want plan limits (for
   example client subspaces only on higher operator plans)?
3. **Clients that need their own Space.** Large or regulated clients may need their own root Space
   and plan, with the operator joining through membership or cross-Space grants. Is that a third
   form, and can a client subspace later become its own Space (export and transfer)?
4. **Who pays for usage.** Options: the operator's plan or a funded pool (Part 1.2 rule 5), the
   client's own plan, or a pass-through. Subspaces have no separate plan in code today.
5. **Client invoicing and payouts.** Does Naelao invoice clients and pay operators (managed checkout,
   payouts, refunds, tax, contracts), or do operators bill outside Naelao? Needs owner and legal
   review; nothing in this addendum approves payments.
6. **Return to parent with client people.** Allowed, refused, or allowed only after the operator
   removes or re-grants them?
7. **Template format.** Extend the blueprint schema with a Part 24 Project shape and an install
   target (`project` or `subspace`), or keep two template kinds?
8. **How Naelao earns from operators.** Platform fee, usage margin or a share of operator billing;
   no economics are validated here.
9. **Product wording.** The shell says "departments" for subspaces. Should client subspaces show
   as "Clients" in an Operator Space, and should "operator" be the user-facing name?
10. **Offboarding.** When a client leaves, what does it take with it (export, handover of
    accounts the client owns) and what stays with the operator (templates, Bots, skills)?

## 9. Release gates

- Sequence after Part 24 (W3): shared Project registry, membership and scoped execution must exist
  first. Promotion work starts with the section 7 gaps, one numbered step and checkpoint at a time.
- First proof: the owner acts as operator number one for one consenting client, model-free fixtures
  first, then staging. A demo is not proof of client demand.
- No production deploy, rollout flag, purchase, payment flow, outward message or spend is
  authorized by this addendum; the existing gates in the master spec and repo instructions apply.
