// Passes /f/<key> to the spaces Worker, which draws the form and takes the answer. Nothing else is forwarded:
// spaces trusts identity headers, so only these three ever cross, and no cookie crosses in either direction.
const FORM = /^\/f\/([a-f0-9]{32})$/;
const FORWARD = ["content-type", "origin", "cf-connecting-ip"];

export default {
  async fetch(request, env) {
    const match = FORM.exec(new URL(request.url).pathname);
    if (!match || !["GET", "HEAD", "POST"].includes(request.method)) return new Response("Not found", { status: 404 });
    const headers = new Headers();
    for (const name of FORWARD) if (request.headers.has(name)) headers.set(name, request.headers.get(name));
    const answer = await env.SPACES.fetch(new Request(`https://spaces/public-forms/${match[1]}`, {
      method: request.method, headers, body: request.method === "POST" ? request.body : undefined, duplex: "half",
    }));
    const response = new Response(answer.body, answer);
    response.headers.delete("set-cookie");
    return response;
  },
};
