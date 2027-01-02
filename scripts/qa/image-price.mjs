// One test picture to read the real price of the picture model. Run with model-compare.yml, models=image.
const model = "microsoft/mai-image-2.7-flash";
const response = await fetch("https://openrouter.ai/api/v1/images", {
  method: "POST", headers: { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`, "content-type": "application/json" },
  body: JSON.stringify({ model, prompt: "A small bakery storefront on a sunny morning, simple illustration.", provider: { data_collection: "deny", zdr: true } }),
});
const body = await response.json();
const image = body.data?.[0];
console.log(JSON.stringify({ status: response.status, media_type: image?.media_type, bytes: image?.b64_json ? Math.round(image.b64_json.length * 0.75) : 0, usage: body.usage, error: body.error }));
if (!image?.b64_json) process.exit(1);
