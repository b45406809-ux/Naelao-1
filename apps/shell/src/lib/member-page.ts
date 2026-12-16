// D02.M4.2: pure paging and search for the Members list. The list is filtered first, then sliced,
// so a search over 1,000 members still returns one page.

export const MEMBER_PAGE_SIZE = 50;

export interface PageableMember {
  display_name?: string | null;
  email?: string | null;
}

export function pageOfMembers<T extends PageableMember>(
  members: readonly T[],
  options: { query: string; page: number; pageSize?: number },
): { items: T[]; total: number; page: number; pageCount: number } {
  const pageSize = options.pageSize ?? MEMBER_PAGE_SIZE;
  const needle = options.query.trim().toLowerCase();
  const matching = needle
    ? members.filter((m) => (m.display_name ?? "").toLowerCase().includes(needle) || (m.email ?? "").toLowerCase().includes(needle))
    : members;
  const pageCount = Math.max(1, Math.ceil(matching.length / pageSize));
  const page = Math.min(Math.max(0, Math.trunc(options.page)), pageCount - 1);
  return { items: matching.slice(page * pageSize, page * pageSize + pageSize), total: matching.length, page, pageCount };
}
