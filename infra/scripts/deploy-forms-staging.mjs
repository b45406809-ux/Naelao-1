// Public forms (staging only): makes sure the forms Pages project and its Turnstile widget exist, hands the widget's
// keys to the spaces Worker, and deploys apps/forms. Runs after the Workers are deployed. Never prints a key.
// If the Cloudflare token cannot manage Turnstile, set the GitHub secrets FORMS_TURNSTILE_SITE_KEY and
// FORMS_TURNSTILE_SECRET_KEY instead; without either, forms stay unpublishable and the rest of the deploy is unaffected.
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const PROJECT = "naelao-forms-staging";
const HOST = `${PROJECT}.pages.dev`;
const WORKER = "naelao-spaces-staging";

/** Returns the keys to store, if any. `notes` never holds a key. */
export async function prepareForms(env, fetcher = fetch) {
  const notes = [];
  const account = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}`;
  const api = async (path, init = {}) => {
    const response = await fetcher(`${account}${path}`, { ...init, headers: { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" } });
    const body = await response.json().catch(() => ({}));
    return { ok: response.ok && body.success !== false, status: response.status, result: body.result };
  };

  let project = await api(`/pages/projects/${PROJECT}`);
  if (project.status === 404) project = await api("/pages/projects", { method: "POST", body: JSON.stringify({ name: PROJECT, production_branch: "main" }) });
  if (!project.ok) return { notes: [`Pages project: Cloudflare answered ${project.status}`], keys: null, project: false };
  // pages.dev names are shared by everyone, so Cloudflare may have given this project a longer address.
  if (project.result?.subdomain && project.result.subdomain !== HOST) {
    return { notes: [`the address is ${project.result.subdomain}, not ${HOST}: set PUBLIC_FORMS_URL in workers/spaces/wrangler.toml and HOST in this script`], keys: null, project: true };
  }

  const site = (env.FORMS_TURNSTILE_SITE_KEY ?? "").trim(), secret = (env.FORMS_TURNSTILE_SECRET_KEY ?? "").trim();
  if (site && secret) return { notes, keys: { site, secret }, project: true };

  const list = await api("/challenges/widgets?per_page=1000");
  if (!list.ok) return { notes: [`Turnstile: Cloudflare answered ${list.status}; the token needs "Turnstile: Edit", or set FORMS_TURNSTILE_SITE_KEY and FORMS_TURNSTILE_SECRET_KEY`], keys: null, project: true };
  const found = (list.result ?? []).find((widget) => widget.name === PROJECT);
  const widget = found ? await api(`/challenges/widgets/${found.sitekey}`)
    : await api("/challenges/widgets", { method: "POST", body: JSON.stringify({ name: PROJECT, domains: [HOST], mode: "managed" }) });
  if (!widget.ok || !widget.result?.sitekey || !widget.result?.secret) return { notes: [`Turnstile widget: Cloudflare answered ${widget.status}`], keys: null, project: true };
  if (!widget.result.domains?.includes(HOST)) notes.push(`Turnstile widget does not list ${HOST}; add it in the Cloudflare dashboard`);
  return { notes, keys: { site: widget.result.sitekey, secret: widget.result.secret }, project: true };
}

function wrangler(args, options = {}) {
  const run = spawnSync("npx", ["wrangler", ...args], { stdio: [options.input === undefined ? "ignore" : "pipe", "inherit", "inherit"], ...options });
  if (run.status !== 0) throw new Error(`wrangler ${args.slice(0, 3).join(" ")} failed`);
}

/** The members' sites Pages project (apps/sites): created once, then deployed like the forms one. */
export async function prepareSites(env, fetcher = fetch) {
  const project = "naelao-sites-staging";
  const url = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}/pages/projects`;
  const headers = { authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, "content-type": "application/json" };
  let response = await fetcher(`${url}/${project}`, { headers });
  if (response.status === 404) response = await fetcher(url, { method: "POST", headers, body: JSON.stringify({ name: project, production_branch: "main" }) });
  if (!response.ok) return { notes: [`sites Pages project: Cloudflare answered ${response.status}`], project: false };
  const subdomain = (await response.json().catch(() => ({}))).result?.subdomain;
  if (subdomain && subdomain !== `${project}.pages.dev`)
    return { notes: [`the sites address is ${subdomain}: set PUBLIC_SITES_URL in workers/spaces/wrangler.toml`], project: false };
  return { notes: [], project: true };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const sites = await prepareSites(process.env);
  for (const note of sites.notes) console.log(`::warning::members' sites: ${note}`);
  if (sites.project) wrangler(["pages", "deploy", "--branch=main"], { cwd: new URL("../../apps/sites", import.meta.url).pathname });
  const { notes, keys, project } = await prepareForms(process.env);
  for (const note of notes) console.log(`::warning::public forms: ${note}`);
  if (keys) {
    wrangler(["secret", "put", "PUBLIC_FORMS_TURNSTILE_SITE_KEY", "--name", WORKER], { input: keys.site });
    wrangler(["secret", "put", "PUBLIC_FORMS_TURNSTILE_SECRET_KEY", "--name", WORKER], { input: keys.secret });
  }
  if (project) wrangler(["pages", "deploy", "--branch=main"], { cwd: new URL("../../apps/forms", import.meta.url).pathname });
}
