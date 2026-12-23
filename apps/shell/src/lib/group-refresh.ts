/** D04.W10 interim: merge the newest page into what is shown, keeping earlier messages already loaded. */
export function mergeNewest<T extends { id: string }>(current: T[], newest: T[]): T[] {
  if (newest.length === 0) return current;
  const start = current.findIndex((message) => message.id === newest[0]!.id);
  const merged = [...(start > 0 ? current.slice(0, start) : []), ...newest];
  return merged.length === current.length && merged.every((message, index) => message.id === current[index]!.id) ? current : merged;
}
