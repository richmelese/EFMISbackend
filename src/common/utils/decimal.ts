import { ColumnOptions, ValueTransformer } from 'typeorm';

export const QTY_SCALE = 3;

export function roundTo(n: unknown, scale: number): number {
  const f = 10 ** scale;
  return Math.round((Number(n) || 0) * f) / f;
}

export const round3 = (n: unknown): number => roundTo(n, 3);

export function numericTransformer(scale: number): ValueTransformer {
  return {
    to: (v: number | null | undefined) => (v === null || v === undefined ? v : roundTo(v, scale)),
    from: (v: string | number | null) => (v === null || v === undefined ? null : Number(v))
  };
}

export const decimalTransformer: ValueTransformer = numericTransformer(QTY_SCALE);

export const NUMERIC = (precision: number, scale: number, opts: Partial<ColumnOptions> = {}): ColumnOptions => ({
  type: 'numeric', precision, scale, transformer: numericTransformer(scale), ...opts
});

export const QTY = (opts: Partial<ColumnOptions> = {}): ColumnOptions => NUMERIC(14, QTY_SCALE, opts);

export const MONEY = (opts: Partial<ColumnOptions> = {}): ColumnOptions => NUMERIC(16, 2, opts);
