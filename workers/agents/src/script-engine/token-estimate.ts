/** UTF-8 byte length without allocating (spec D06.4: token estimates are byte-based, so Chinese,
 *  Arabic and emoji count at their encoded size rather than one unit per UTF-16 code unit).
 *  A lone surrogate counts as the 3-byte replacement character the encoder would emit. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; i++; } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/** Conversation/memory sizing: the long-standing 3.85-per-token ratio, applied to UTF-8 bytes so an
 *  English estimate is unchanged while CJK/Arabic/emoji text is no longer under-counted ~3x. */
export function estimateByteTokens(text: string): number {
  return Math.ceil(utf8Length(text) / 3.85);
}

/** Conservative multilingual estimate shared by tool-output spill and reasoner context sizing. */
export function estimateUtf8Tokens(text: string): number {
  let bytes = 0;
  for (const character of text) {
    const point = character.codePointAt(0)!;
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
  }
  return Math.ceil(bytes / 3);
}
