// Prints the OpenRouter key's usage and limit (numbers only), so the total benchmark spend can be followed.
const res = await fetch("https://openrouter.ai/api/v1/key", { headers: { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` } });
const { data, error } = await res.json();
console.log(res.ok ? `KEY usage=${data.usage} limit=${data.limit} remaining=${data.limit_remaining}` : `KEY error ${res.status} ${error?.message}`);
// The account's credit is separate from the key's own limit; some keys may not read it.
const credits = await fetch("https://openrouter.ai/api/v1/credits", { headers: { authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` } });
const body = await credits.json();
console.log(credits.ok ? `CREDITS total=${body.data.total_credits} used=${body.data.total_usage}` : `CREDITS unreadable ${credits.status}`);
