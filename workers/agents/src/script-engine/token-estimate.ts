/** Conservative multilingual estimate shared by tool-output spill and reasoner context sizing. */
export function estimateUtf8Tokens(text: string): number {
  let bytes = 0;
  for (const character of text) {
    const point = character.codePointAt(0)!;
    bytes += point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4;
  }
  return Math.ceil(bytes / 3);
}
