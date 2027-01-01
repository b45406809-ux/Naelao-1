// Throwaway Worker for one run of ../staging-old-run-steps.mjs. It is bound to the STAGING agents Worker only
// and deleted afterwards. The object itself also refuses anywhere but staging.
export default {
  async fetch(request, env) {
    if (!env.TOKEN || request.headers.get("authorization") !== `Bearer ${env.TOKEN}`) return new Response(null, { status: 404 });
    const { ids = [], names = [], before, apply } = await request.json();
    const targets = [...ids.map((id) => [id, () => env.AGENT.idFromString(id)]), ...names.map((name) => [name, () => env.AGENT.idFromName(name)])];
    const results = [];
    for (const [target, objectId] of targets) {
      try {
        const response = await env.AGENT.get(objectId()).fetch("http://agent/internal/staging/old-run-steps",
          { method: "POST", body: JSON.stringify({ before, apply: apply === true }) });
        results.push({ target, status: response.status, ...(response.ok ? await response.json() : {}) });
      } catch (error) {
        results.push({ target, status: 0, error: String(error).slice(0, 200) });
      }
    }
    return Response.json({ results });
  },
};
