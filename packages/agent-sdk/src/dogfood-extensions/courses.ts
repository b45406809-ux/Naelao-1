/** "Courses": a course business built only with what any extension can use (master spec Part 35). Tables for products,
 * lessons, chat, progress and members, one screen for the seller, and a members' site Naelao draws from them. */

const base = { schemaVersion: "1.0", version: "1.0.0", permissions: [], lifecycle: {} } as const;

const SCHEMA = [
  "CREATE TABLE products (id TEXT PRIMARY KEY, name TEXT, description TEXT, price_cents INTEGER, billing TEXT)",
  "CREATE TABLE lessons (id INTEGER PRIMARY KEY, product_id TEXT, section TEXT, position INTEGER, title TEXT, body TEXT, video_url TEXT)",
  "CREATE TABLE chat (id INTEGER PRIMARY KEY, product_id TEXT, author TEXT, body TEXT, outside_content TEXT)",
  "CREATE TABLE progress (id TEXT PRIMARY KEY, member TEXT, lesson_id INTEGER, outside_content TEXT)",
  "CREATE TABLE members (id TEXT PRIMARY KEY, email TEXT, product_id TEXT, status TEXT, outside_content TEXT)",
].join(";\n") + ";";

const SCREEN = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Courses</title>
<style>:root{color-scheme:light dark}body{font:15px/1.45 system-ui,sans-serif;margin:0;padding:1rem;max-width:40rem}
h2{font-size:1rem;margin:1.5rem 0 .5rem}input,select,textarea,button{font:inherit;padding:.4rem;border:1px solid #8888;border-radius:8px;background:transparent;color:inherit}
input,select,textarea{box-sizing:border-box;width:100%;margin:.2rem 0}option{color:#000}.row{display:flex;gap:.5rem;align-items:center;justify-content:space-between;border-bottom:1px solid #8883;padding:.4rem 0;overflow-wrap:anywhere}
.row button{flex:none}#note{color:#c33}</style>
<p id="note" role="status"></p>
<h2>Products</h2><div id="products">Loading…</div>
<form id="product"><input name="name" placeholder="Course name" aria-label="Course name" required maxlength="80">
<textarea name="description" placeholder="What the buyer gets" aria-label="Description" maxlength="600"></textarea>
<input name="price" type="number" min="1" max="10000" step="0.01" placeholder="Price in US dollars" aria-label="Price in US dollars" required>
<select name="billing" aria-label="Billing"><option value="once">Paid once</option><option value="monthly">Every month</option></select><button>Add product</button></form>
<h2>Lessons</h2><div id="lessons"></div>
<form id="lesson"><select name="product_id" aria-label="Course" required></select><input name="section" placeholder="Section, for example Week 1" aria-label="Section" maxlength="80">
<input name="title" placeholder="Lesson title" aria-label="Lesson title" required maxlength="120"><textarea name="body" rows="5" placeholder="Lesson text" aria-label="Lesson text" maxlength="20000"></textarea>
<input name="video_url" type="url" placeholder="Video address (https), optional" aria-label="Video address"><button>Add lesson</button></form>
<h2>Members' chat</h2><div id="chat"></div>
<form id="say"><select name="product_id" aria-label="Course" required></select><input name="body" placeholder="Reply as the team" aria-label="Reply" required maxlength="1000"><button>Send</button></form>
<h2>Members</h2><div id="members"></div>
<script>
const waiting = new Map();
addEventListener("message", (event) => {
  const data = event.data;
  if (event.source !== parent || data?.type !== "naelao.extension.rpc.result" || !waiting.has(data.id)) return;
  waiting.get(data.id)(data); waiting.delete(data.id);
});
const ask = (message) => new Promise((done) => { const id = crypto.randomUUID(); waiting.set(id, done); parent.postMessage({ ...message, id, gadgetId: "school" }, "*"); });
const note = (text) => { document.getElementById("note").textContent = text || ""; };
async function read(table) {
  const answer = await ask({ type: "naelao.extension.gadget.read", operation: "list", table, limit: 200, ...(table === "chat" || table === "members" ? { newestFirst: true } : {}) });
  if (!answer.ok) { note(answer.error); return []; }
  return answer.result?.result?.structuredContent ?? [];
}
async function save(operation, table, record, recordId) {
  const answer = await ask({ type: "naelao.extension.gadget.write", operation, table, record, recordId });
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
async function show() {
  const [products, lessons, chat, members] = await Promise.all(["products", "lessons", "chat", "members"].map(read));
  const name = (id) => products.find((product) => product.id === id)?.name ?? "Removed course";
  list("products", products, (p) => p.name + " · $" + (p.price_cents / 100).toFixed(2) + (p.billing === "monthly" ? " a month" : ""), async (p) => { if (await save("delete", "products", undefined, p.id)) show(); });
  lessons.sort((a, b) => a.position - b.position || a.id - b.id);
  list("lessons", lessons, (l) => name(l.product_id) + " · " + (l.section ? l.section + " · " : "") + l.title, async (l) => { if (await save("delete", "lessons", undefined, l.id)) show(); });
  list("chat", chat.slice(0, 30).reverse(), (m) => name(m.product_id) + " · " + m.author + (m.outside_content || m.author === "Team" ? "" : " (team)") + ": " + m.body, async (m) => { if (await save("delete", "chat", undefined, m.id)) show(); });
  list("members", members, (m) => m.email + " · " + name(m.product_id) + " · " + m.status);
  for (const select of document.querySelectorAll("select[name=product_id]")) {
    const picked = select.value; select.textContent = "";
    for (const product of products) select.add(new Option(product.name, product.id));
    if (picked) select.value = picked;
  }
  return lessons;
}
const submit = (id, work) => document.getElementById(id).addEventListener("submit", async (event) => {
  event.preventDefault(); const form = event.target;
  if (await work(Object.fromEntries(new FormData(form)))) { form.reset(); show(); }
});
submit("product", (v) => save("insert", "products", { id: crypto.randomUUID().slice(0, 12), name: v.name, description: v.description, price_cents: Math.round(Number(v.price) * 100), billing: v.billing }));
submit("lesson", async (v) => save("insert", "lessons", { ...v, position: (await read("lessons")).length + 1 }));
submit("say", (v) => save("insert", "chat", { product_id: v.product_id, author: "Team", body: v.body }));
show();
</script>`;

export const COURSES_EXTENSION = {
  manifest: {
    id: "ext_courses", type: "extension", declaredPermissions: [],
    capabilityRequirements: ["extension.project_canvas", "extension.gadget.read", "extension.gadget.write", "extension.member.site"],
    gadgets: [], daemons: [], commands: [],
    bundle: { schemaVersion: "1.0", kind: "extension_bundle", id: "ext_courses", version: "1.0.0", primitives: [
      { ...base, kind: "gadget", id: "school", scope: "PROJECT_BOUND", capabilityRequirements: [], schemaSql: SCHEMA,
        site: { title: "My course", intro: "Learn at your own pace, with a members' chat.",
          tables: { products: "products", lessons: "lessons", chat: "chat", progress: "progress", members: "members" } } },
      { ...base, kind: "canvas", id: "courses", component: "./courses.html", layout: "CanvasMount", dynamicPage: false,
        capabilityRequirements: ["extension.gadget.read", "extension.gadget.write"],
        gadgetReads: [{ gadgetId: "school", tables: ["products", "lessons", "chat", "progress", "members"] }],
        gadgetWrites: [{ gadgetId: "school", tables: ["products", "lessons", "chat"], operations: ["insert", "update", "delete"] }] },
    ] },
  },
  artifacts: { "./courses.html": SCREEN },
} as const;
