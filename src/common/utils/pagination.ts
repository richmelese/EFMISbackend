export interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export function pageParams(q: { page?: unknown; pageSize?: unknown }, maxPageSize = 200) {
  const page = Math.max(parseInt(String(q.page ?? '1'), 10) || 1, 1);
  const pageSize = Math.min(Math.max(parseInt(String(q.pageSize ?? '50'), 10) || 50, 1), maxPageSize);
  return { page, pageSize, skip: (page - 1) * pageSize, take: pageSize };
}
