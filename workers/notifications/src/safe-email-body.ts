/**
 * A bot writes the body of the emails it sends through Naelao. A mail client fetches a picture, style sheet or
 * background by itself, and that address can carry private text to whoever runs the site (spec P29.01). Plain
 * formatting and links stay; a body with anything else is sent as the text it is, so nothing in it is fetched.
 */
const PLAIN_TAG = /^<(?:\/?(?:p|br|b|i|u|s|em|strong|ul|ol|li|h[1-6]|blockquote|pre|code|hr|div|span|table|thead|tbody|tr|td|th|a)\s*\/?|a href="(?:https?:|mailto:)[^"<>]*")>$/i;

export function safeEmailBody(body: string): string {
  const tags = body.match(/<[a-z/!?][^<>]*>?/gi) ?? [];
  if (tags.every((tag) => PLAIN_TAG.test(tag))) return body;
  return body.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`).replace(/\n/g, "<br>");
}
