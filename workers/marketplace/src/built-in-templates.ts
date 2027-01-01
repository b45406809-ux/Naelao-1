/** The templates that ship with Naelao, as Discover lists them. Kept equal to BUILT_IN_SPACE_TEMPLATES by a test. */
const BUILT_IN = [
  ["tpl_personal_assistant_v1", "Personal Assistant", "Private tasks, knowledge and reusable routines.", "personal-productivity"],
  ["tpl_software_development_v1", "Software Development", "Repository work, durable tasks and reviewable changes.", "developer-tools"],
  ["tpl_foundry_space_v1", "Naelao Foundry", "A Naelao Workspace for building, testing, and publishing Space Templates.", "developer-tools"],
  ["tpl_receptionist_v1", "Receptionist", "Answers booking questions and offers two times.", "operations"],
  ["tpl_sales_follow_up_v1", "Sales follow-up", "Keeps leads moving and drafts the next message.", "sales"],
  ["tpl_support_v1", "Customer support", "Answers from your help notes and flags what needs you.", "support"],
  ["tpl_research_v1", "Research", "Turns a question into a short, sourced brief.", "research"],
  ["tpl_content_v1", "Content", "Plans and drafts posts in your voice.", "marketing"],
  ["tpl_partner_v1", "Partner desk", "Look after your clients: one Project each, an alert when their work breaks, and limits.", "agency"],
] as const;

export function builtInListings(q: string, category: string | undefined) {
  const words = q.trim().toLowerCase();
  return BUILT_IN.filter(([, name, description, own]) => (!category || category === own) && (!words || `${name} ${description}`.toLowerCase().includes(words)))
    .map(([id, name, description, own]) => ({ id, space_type_id: id, builtin: true, author_name: "Naelao", name, description, long_description: null,
      category: own, pricing: "free", pricing_model: "freemium_tiered", price_cents: 0, tags: [] as string[] }));
}
