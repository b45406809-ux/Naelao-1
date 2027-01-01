// Prints the OpenRouter key's usage and limit (numbers only), so the total benchmark spend can be followed.
const res = await fetch("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` } });
const { data, error } = await res.json();
console.log(res.ok ? `KEY usage=${data.usage} limit=${data.limit} remaining=${data.limit_remaining}` : `KEY error ${res.status} ${error?.message}`);
