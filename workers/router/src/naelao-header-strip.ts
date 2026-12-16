// D14-02: the router must never forward a caller-supplied internal header. Every `x-naelao-*`
// request header is removed from the outbound copy; the router then sets only the headers it
// verified itself (from JWT claims or its HMAC signing).
export function stripNaelaoRequestHeaders(headers: Headers): Headers {
  const names: string[] = [];
  headers.forEach((_value, name) => {
    if (name.toLowerCase().startsWith("x-naelao-")) names.push(name);
  });
  for (const name of names) headers.delete(name);
  return headers;
}
