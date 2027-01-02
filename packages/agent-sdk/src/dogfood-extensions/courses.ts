/** A course business built only with what any extension can use (master spec Part 35): three add-ons in one Project.
 * "Store" sells and keeps who bought. "Courses" and "Members chat" add pages behind its sign-in and read its products. */
import type { ExtensionMemberPages, ExtensionSite } from "../extension-site.js";

const base = { schemaVersion: "1.0", version: "1.0.0", permissions: [], lifecycle: {} } as const;

const PRODUCTS = "CREATE TABLE products (id TEXT PRIMARY KEY, name TEXT, description TEXT, price_cents INTEGER, billing TEXT)";
const MEMBERS = "CREATE TABLE members (id TEXT PRIMARY KEY, email TEXT, product_id TEXT, status TEXT, outside_content TEXT)";
const LESSONS = "CREATE TABLE lessons (id INTEGER PRIMARY KEY, product_id TEXT, section TEXT, position INTEGER, title TEXT, body TEXT, video_url TEXT)";
const PROGRESS = "CREATE TABLE progress (id TEXT PRIMARY KEY, member TEXT, lesson_id INTEGER, outside_content TEXT)";
const CHAT = "CREATE TABLE chat (id INTEGER PRIMARY KEY, product_id TEXT, author TEXT, body TEXT, outside_content TEXT)";

/** What every screen here needs: asking the host for rows, and drawing them as text. */
const HELPERS = `const waiting = new Map();
addEventListener("message", (event) => {
  const data = event.data;
  if (event.source !== parent || data?.type !== "naelao.extension.rpc.result" || !waiting.has(data.id)) return;
  waiting.get(data.id)(data); waiting.delete(data.id);
});
const ask = (message) => new Promise((done) => { const id = crypto.randomUUID(); waiting.set(id, done); parent.postMessage({ ...message, id }, "*"); });
const note = (text) => { document.getElementById("note").textContent = text || ""; };
async function read(gadgetId, table, newestFirst) {
  const answer = await ask({ type: "naelao.extension.gadget.read", operation: "list", gadgetId, table, limit: 200, ...(newestFirst ? { newestFirst } : {}) });
  if (!answer.ok) { note(answer.error); return []; }
  return answer.result?.result?.structuredContent ?? [];
}
async function save(operation, gadgetId, table, record, recordId) {
  const answer = await ask({ type: "naelao.extension.gadget.write", operation, gadgetId, table, record, recordId });
  note(answer.ok ? "" : answer.error);
  return answer.ok;
}
// Every value is set as text: members wrote some of them.
function list(id, rows, words, remove) {
  const box = document.getElementById(id);
  box.textContent = rows.length ? "" : "None yet.";
  for (const row of rows) {
    const line = document.createElement("div"), text = document.createElement("span");
    line.className = "row"; text.textContent = words(row); line.append(text);
    if (remove) { const button = document.createElement("button"); button.textContent = "Remove"; button.onclick = () => remove(row); line.append(button); }
    box.append(line);
  }
}
function offer(products) {
  for (const select of document.querySelectorAll("select[name=product_id]")) {
    const picked = select.value; select.textContent = "";
    for (const product of products) select.add(new Option(product.name, product.id));
    if (picked) select.value = picked;
  }
}
const submit = (id, work) => document.getElementById(id).addEventListener("submit", async (event) => {
  event.preventDefault(); const form = event.target;
  if (await work(Object.fromEntries(new FormData(form)))) { form.reset(); show(); }
});`;

const screen = (title: string, body: string, script: string) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>:root{color-scheme:light dark}body{font:15px/1.45 system-ui,sans-serif;margin:0;padding:1rem;max-width:40rem}
h2{font-size:1rem;margin:1.5rem 0 .5rem}input,select,textarea,button{font:inherit;padding:.4rem;border:1px solid #8888;border-radius:8px;background:transparent;color:inherit}
input,select,textarea{box-sizing:border-box;width:100%;margin:.2rem 0}option{color:#000}.row{display:flex;gap:.5rem;align-items:center;justify-content:space-between;border-bottom:1px solid #8883;padding:.4rem 0;overflow-wrap:anywhere}
.row button{flex:none}#note{color:#c33}</style>
<p id="note" role="status"></p>
${body}
<script>
${HELPERS}
${script}
show();
</script>`;

const STORE_SCREEN = screen("Store", `<h2>Products</h2><div id="products">Loading…</div>
<form id="product"><input name="name" placeholder="Product name" aria-label="Product name" required maxlength="80">
<textarea name="description" placeholder="What the buyer gets" aria-label="Description" maxlength="600"></textarea>
<input name="price" type="number" min="1" max="10000" step="0.01" placeholder="Price in US dollars" aria-label="Price in US dollars" required>
<select name="billing" aria-label="Billing"><option value="once">Paid once</option><option value="monthly">Every month</option></select><button>Add product</button></form>
<h2>Members</h2><div id="members"></div>`, `async function show() {
  const [products, members] = await Promise.all([read("store", "products"), read("store", "members", true)]);
  const name = (id) => products.find((product) => product.id === id)?.name ?? "Removed product";
  list("products", products, (p) => p.name + " · $" + (p.price_cents / 100).toFixed(2) + (p.billing === "monthly" ? " a month" : ""), async (p) => { if (await save("delete", "store", "products", undefined, p.id)) show(); });
  list("members", members, (m) => m.email + " · " + name(m.product_id) + " · " + m.status);
}
submit("product", (v) => save("insert", "store", "products", { id: crypto.randomUUID().slice(0, 12), name: v.name, description: v.description, price_cents: Math.round(Number(v.price) * 100), billing: v.billing }));`);

const COURSES_SCREEN = screen("Courses", `<h2>Lessons</h2><div id="lessons">Loading…</div>
<form id="lesson"><select name="product_id" aria-label="Product" required></select><input name="section" placeholder="Section, for example Week 1" aria-label="Section" maxlength="80">
<input name="title" placeholder="Lesson title" aria-label="Lesson title" required maxlength="120"><textarea name="body" rows="5" placeholder="Lesson text" aria-label="Lesson text" maxlength="20000"></textarea>
<input name="video_url" type="url" placeholder="Video address (https), optional" aria-label="Video address"><button>Add lesson</button></form>`, `async function show() {
  const [products, lessons] = await Promise.all([read("store", "products"), read("classroom", "lessons")]);
  const name = (id) => products.find((product) => product.id === id)?.name ?? "Removed product";
  lessons.sort((a, b) => a.position - b.position || a.id - b.id);
  list("lessons", lessons, (l) => name(l.product_id) + " · " + (l.section ? l.section + " · " : "") + l.title, async (l) => { if (await save("delete", "classroom", "lessons", undefined, l.id)) show(); });
  offer(products);
}
submit("lesson", async (v) => save("insert", "classroom", "lessons", { ...v, position: (await read("classroom", "lessons")).length + 1 }));`);

const CHAT_SCREEN = screen("Members chat", `<h2>Members' chat</h2><div id="chat">Loading…</div>
<form id="say"><select name="product_id" aria-label="Product" required></select><input name="body" placeholder="Reply as the team" aria-label="Reply" required maxlength="1000"><button>Send</button></form>`, `async function show() {
  const [products, chat] = await Promise.all([read("store", "products"), read("lounge", "chat", true)]);
  const name = (id) => products.find((product) => product.id === id)?.name ?? "Removed product";
  list("chat", chat.slice(0, 30).reverse(), (m) => name(m.product_id) + " · " + m.author + (m.outside_content || m.author === "Team" ? "" : " (team)") + ": " + m.body, async (m) => { if (await save("delete", "lounge", "chat", undefined, m.id)) show(); });
  offer(products);
}
submit("say", (v) => save("insert", "lounge", "chat", { product_id: v.product_id, author: "Team", body: v.body }));`);

interface Part { id: string; gadget: string; schema: string[]; extra: { site?: ExtensionSite; memberPages?: ExtensionMemberPages; shared?: string[] }; html: string; screen: string; tables: string[]; writes: string[]; capability: string }

function addOn(part: Part) {
  const reads = [{ gadgetId: part.gadget, tables: part.tables },
    ...(part.gadget === "store" ? [] : [{ gadgetId: "store", tables: ["products"], from: "ext_store" }])];
  return {
    manifest: {
      id: part.id, type: "extension", declaredPermissions: [],
      capabilityRequirements: ["extension.project_canvas", "extension.gadget.read", "extension.gadget.write", part.capability],
      gadgets: [], daemons: [], commands: [],
      bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: part.id, version: "1.0.0", primitives: [
        { ...base, kind: "gadget", id: part.gadget, scope: "PROJECT_BOUND", capabilityRequirements: [], schemaSql: part.schema.join(";\n") + ";", ...part.extra },
        { ...base, kind: "canvas", id: part.screen, component: "./screen.html", layout: "CanvasMount", dynamicPage: false,
          capabilityRequirements: ["extension.gadget.read", "extension.gadget.write"], gadgetReads: reads,
          gadgetWrites: [{ gadgetId: part.gadget, tables: part.writes, operations: ["insert", "update", "delete"] }] },
      ] },
    },
    artifacts: { "./screen.html": part.html },
  };
}

/** In the order a person adds them: the store first, since the others read its products. */
export const COURSE_BUSINESS_EXTENSIONS = [
  addOn({ id: "ext_store", gadget: "store", schema: [PRODUCTS, MEMBERS], screen: "shop", html: STORE_SCREEN, tables: ["products", "members"], writes: ["products"], capability: "extension.member.site",
    extra: { shared: ["products"], site: { title: "My store", intro: "What you can buy here.", tables: { products: "products", members: "members" } } } }),
  addOn({ id: "ext_courses", gadget: "classroom", schema: [LESSONS, PROGRESS], screen: "courses", html: COURSES_SCREEN, tables: ["lessons", "progress"], writes: ["lessons"], capability: "extension.member.pages",
    extra: { memberPages: { lessons: { lessons: "lessons", progress: "progress" } } } }),
  addOn({ id: "ext_members_chat", gadget: "lounge", schema: [CHAT], screen: "chat", html: CHAT_SCREEN, tables: ["chat"], writes: ["chat"], capability: "extension.member.pages",
    extra: { memberPages: { chat: { chat: "chat" } } } }),
] as const;
