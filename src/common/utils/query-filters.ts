import { SelectQueryBuilder } from 'typeorm';

export const escapeLike = (s: string): string => s.replace(/[%_\\]/g, m => '\\' + m);

export function applySearch<T extends object>(qb: SelectQueryBuilder<T>, columns: string[], q?: string, param = 'q'): SelectQueryBuilder<T> {
  if (!q || !columns.length) return qb;
  const clause = columns.map(c => `${c} ILIKE :${param}`).join(' OR ');
  return qb.andWhere(`(${clause})`, { [param]: `%${escapeLike(q)}%` });
}

export function applyDateRange<T extends object>(
  qb: SelectQueryBuilder<T>, column: string, from?: string | Date, to?: string | Date
): SelectQueryBuilder<T> {
  if (from) qb.andWhere(`${column} >= :${column.replace('.', '_')}From`, { [`${column.replace('.', '_')}From`]: from });
  if (to) qb.andWhere(`${column} <= :${column.replace('.', '_')}To`, { [`${column.replace('.', '_')}To`]: to });
  return qb;
}

export function applySort<T extends object>(
  qb: SelectQueryBuilder<T>, sortMap: Record<string, string>, sort?: string, order?: string, fallback?: string
): SelectQueryBuilder<T> {
  const field = (sort && sortMap[sort]) || fallback || Object.values(sortMap)[0];
  if (field) qb.orderBy(field, order === 'desc' ? 'DESC' : 'ASC');
  return qb;
}
