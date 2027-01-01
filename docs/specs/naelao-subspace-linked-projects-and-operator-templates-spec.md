# Naelao subspace-linked Projects, Project promotion and operator templates

**Product direction recorded 2026-12-19 (owner), revised the same day.** This addendum records two
things. First, a platform capability for every Space: a piece of work can be held as a Project or a
subspace, a subspace is linked to a Project through which the parent Space operates it, and a
Project can be promoted to a subspace. Second, **operator templates**, one category of template
among many, for people who use Naelao to run a service business for clients.

It is product direction and design proposal, not an implementation or release authorization. The
[master spec](naelao-master-spec.md) governs wave order, security, spend, testing and deployment.
Part 24 (Shared Projects and reusable Bots) governs Project identity, membership and isolation;
nothing here relaxes it. No leaf is closed, reordered or started by this addendum, and no schema,
flag, price or payout is approved by it.

Text marked **Owner direction** is the owner's decision. Text marked **Proposal** is a suggested
design that still needs owner review before implementation. Section 8 lists open questions; an
executor records a `Ruling` against them only where Part 9 allows and never invents pricing,
payment or legal decisions.

## 1. Scope: one capability, many uses

**Owner direction.** The operator model is one template among many. Many users will keep using
Naelao as a tool for their own work, and startups can start a business on Naelao and grow on it.
Nothing in this addendum changes that or makes operators the default way to use Naelao.

| Use | Example | What it uses from this addendum |
| --- | --- | --- |
| Own work, as a tool | A founder runs research and marketing Projects for their own company. | Project or subspace, linking and promotion (sections 3 to 5). |
| Growing team or company | A startup's single Project becomes a Sales subspace with its own people. | The same. |
| Operator serving clients | An operator gives each restaurant client its own Project, later a subspace. | The same, plus an operator template (section 7). |

Sections 3 to 5 apply to every Space, whatever template or no template created it. Section 6 applies
to every template. Section 7 is specific to operator templates.

## 2. Words used here

- **Project**: a Part 24 shared Project (`entity_type = shared_project`) in a Space. It holds shared
  work for a team, a workstream, a department or a client.
- **Subspace**: a depth-1 subspace of a root Space ("department" in code and in the shell UI).
- **Linked Project**: the Project that a subspace is linked to and through which the parent Space
  operates the subspace (section 4).
- **Promotion**: turning a Project into a subspace whose Linked Project it becomes (section 5).
- **Naelao operator** (short: operator): a person or small team that uses an operator template to
  run a Bot-staffed service business for clients. Not the same as a *platform operator* (Naelao staff
  who approve images, secrets and providers), the meaning "operator" has elsewhere in the repo, for
  example in `docs/template-runtime-profiles.md`.
- **Client**: a business an operator serves.

## 3. Work is held as a Project or a subspace

**Owner direction.** Work can be a Project rather than a subspace, depending on how big it is and
similar factors. For an operator, that work is a client.

**Proposal: default and guidance.** New work starts as a Project. A Space owner or admin promotes it
to a subspace when one or more of these holds; Naelao never promotes automatically:

| Signal | A Project is enough | A subspace fits better |
| --- | --- | --- |
| People | The Space's own members, or a few invited reviewers | Several people who need their own roles there |
| Workstreams | One body of work | Several Projects (for example guest care and marketing) |
| Coordination | The Space's Bots and chats | Its own subspace assistant and routed blackboard messages |
| Administration | Space admins administer everything | A subspace manager administers members within limits |
| Reporting | One view | Results rolled up across several Projects |

Both forms live inside the root Space's SpaceDO. A subspace shares the root's SQLite and is isolated
by `space_id` (SpaceDO migration 10 comment; `docs/product-space-subspace.md`). Work that needs its
own tenant boundary, plan or administrators outside the root Space's control is neither form; see
section 8, Q3.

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

1. A subspace created by promotion has exactly one Linked Project, recorded as the primary
   association (`projects.subspace_id`). Other Projects may also belong to the subspace through
   `project_subspaces`; they are not the link. Whether a subspace created directly also gets a
   Linked Project is Q2.
2. The Linked Project is a Part 24 shared Project in the root Space. Root-Space people and Bots act
   in the subspace through their accepted membership in the Linked Project (P24.04 to P24.06), not
   through broad root-Space roles. The intersection rule in P24.06 applies unchanged; the link adds
   no authority.
3. People added only to the subspace (for an operator, the client's staff) see the subspace and the
   Projects in it that they are granted, never other subspaces, private Bots or the root Space.
4. Root owner and admin oversight of subspaces continues through the existing hierarchy check
   (`/hierarchy-authorize`); this addendum neither widens nor narrows it. Verify the actual root
   admin behaviour before building on it (see D02.M2.9 and D02.W4).
5. Removing the link (return to parent) leaves the subspace, its other Projects and its members in
   place and paused for owner action; it never deletes data.

## 5. Promoting a Project to a subspace

**Proposal.** Promotion reuses the existing graduation route and keeps its in-place, reversible
design. After promotion the Project becomes the subspace's Linked Project.

| Item | Carries over | How |
| --- | --- | --- |
| Project identity | Yes, unchanged | Project ID, parent SpaceDO, agent actor IDs, workflow and channel references, extension instances and container workspace paths stay (preflight `preservation`). |
| Data and files | Yes, in place | Nothing is copied; files, knowledge, workflows, schedules and receipts keep their Project keys. |
| Chats and history | Yes, in place | Chat and message IDs stay; the promotion is recorded in `project_subspace_migrations` and the audit log. |
| Bots | Memberships only | Accepted Bot memberships in the Project continue. Bots are never moved or copied, and their private chats, memory and keys stay with the Bot (Part 24). |
| Root-Space people | Memberships only | Their Project grants continue and become their route into the subspace (section 4). |
| People invited to the Project from outside the root Space's core team | Yes, re-granted | Each becomes a subspace member at a role no wider than their Project grant. Pending invitations stay pending. |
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
4. Return to parent must restore the same grants and refuse when subspace-only people would lose
   access to work they still need, or ask the owner to resolve it first (Q5).

Required evidence follows Part 24.9 style: provider-free fixtures with two Projects, identical file
names and markers, promotion of one, and checks that no marker crosses Projects or subspaces, no
grant widens, history and balances are unchanged, and return to parent restores the prior state.
Run the fixtures in an ordinary Space and in a Space installed from an operator template.

## 6. Templates can target a Project or a subspace

**Proposal.** Any Space Template blueprint (D17, schema 2.0) that defines a Project may declare an
install target of `project`, `subspace` or both, so the same definition installs as a Project now
and still fits after promotion. It keeps the existing install rules: setup schema and owner-reviewed
setup drafts, resource proposals, runtime profiles and cost estimate, and templates never create
spend. Subspace installs may use the existing symbolic `subspaceRoles` and route proposals;
activation still never creates active routes. A template never copies another Project's memory or
credentials (P24.09d).

Today's `ProjectTemplate` in `packages/agent-sdk/src/project-templates.ts` is Bot-shaped
(`agentName`, `systemPrompt`). Templates that install a Part 24 Project with zero or more invited
Bots need the Part 24 shape; see Q6.

## 7. Operator templates (one template category)

**Owner direction.** Operator templates are one category of template, next to templates for
people using Naelao as a tool for their own work. A user can create a business on Naelao that is
staffed by Bots and, instead of reselling templates or tools to businesses, sell **outcomes** to
clients. Each client gets a Project or subspace built from an operator template, priced typically as
a setup fee plus a monthly retainer.

Worked example (illustration, not a release plan): an operator runs a restaurant guest-care
service. Each restaurant gets a Project or subspace staffed by Host, Guest care, Waitlist and
Reviews Bots. The restaurant pays for results such as fewer missed bookings and answered reviews.

**Proposal.** On top of section 6, an operator template declares:

- **Crew:** the Bot roles an engagement needs. Under Part 24 these are reusable operator Bots
  invited into each client Project, or Bots created for the client where the template says so.
- **Client setup questions:** the client facts the operator must collect.
- **Outcome measures:** the results the engagement is sold on, how each is measured from verified
  records, and the baseline. Proposed, pending and realized results are kept separate, and nothing
  promises income, as in the
  [Autonomous Media and Marketing specification](naelao-autonomous-media-marketing-spec.md).
- **Mandate:** which actions run inside an approved plan and which need client or operator
  approval, enforced by D14 approvals, not by the template text.

Naelao shows the operator, per client: outcome measures against baseline, work done, pending
approvals, Naelao cost (model, compute and tools from D10 metering, attributed per Part 24 P24.12)
and contribution margin. The client sees a results view for its own Project or subspace only.
Until Q8 is decided, operators bill clients outside Naelao and Naelao reports cost only.

This matches Part 24's motivating case ("a consultant creates a Project for each client and invites
the same Bot to five clients") and the operator-led templates in the media addendum.

## 8. Open questions (owner decisions; do not invent answers)

For every Space:

1. **Which rows can be promoted?** Proposal: shared Projects only. Confirm, and decide what happens
   to existing graduated rows that are Bots.
2. **Directly created subspaces.** Does every subspace get a Linked Project, or only promoted ones?
3. **Work that needs its own Space.** Large or regulated work (or an operator's large client) may
   need its own root Space and plan, joined through membership or cross-Space grants. Is that a
   third form, and can a subspace later become its own Space (export and transfer)?
4. **Thresholds.** Is the section 3 guidance enough, or are subspaces limited by plan?
5. **Return to parent with subspace-only people.** Allowed, refused, or allowed only after the
   owner removes or re-grants them?
6. **Template format.** Extend the blueprint schema with a Part 24 Project shape and an install
   target, or keep separate template kinds?
7. **Product wording.** The shell says "departments" for subspaces. Should the label depend on the
   template (for example "Clients" in an operator Space)?

For operator templates only (master spec Part 33 proposes answers to 8 and 9 for the partner program,
where the customer owns the Space; they stay open for operators who work inside their own Space):

8. **Who pays and who invoices.** Is a client's usage paid by the operator's plan or pool (Part 1.2
   rule 5), the client's own plan, or passed through? Does Naelao invoice clients and pay operators
   (checkout, payouts, refunds, tax, contracts), or do operators bill outside Naelao? Needs owner
   and legal review; nothing here approves payments.
9. **How Naelao earns from operators.** Platform fee, usage margin or a share of operator billing;
   no economics are validated here.
10. **Client offboarding.** When a client leaves, what does it take with it (export, handover of
    accounts the client owns) and what stays with the operator (templates, Bots, skills)?

## 9. Release gates

- Sequence after Part 24 (W3): shared Project registry, membership and scoped execution must exist
  first. Promotion work starts with the section 5 gaps, one numbered step and checkpoint at a time.
- First proof of linking and promotion: an ordinary Space with model-free fixtures, then staging.
- First proof of an operator template: the owner acts as the first operator for one consenting
  client. A demo is not proof of client demand.
- No production deploy, rollout flag, purchase, payment flow, outward message or spend is
  authorized by this addendum; the existing gates in the master spec and repo instructions apply.
