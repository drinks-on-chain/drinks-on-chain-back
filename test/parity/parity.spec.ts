import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PARITY_RULES, ParityCase, ParityVector } from './rules';

/**
 * Vectores de paridad (B-17): `parity/*.json` describe las reglas que la app
 * repite en Dart. Aquí se ejecutan contra las funciones del backend; si una
 * regla cambia, su vector cambia en el mismo PR.
 */
const ROOT = join(__dirname, '..', '..');
const DIR = join(ROOT, 'parity');

const vectors = readdirSync(DIR)
  .filter((f) => f.endsWith('.json'))
  .map((file) => ({
    file,
    vector: JSON.parse(readFileSync(join(DIR, file), 'utf8')) as ParityVector,
  }));

function check(rule: string, { input, expected }: ParityCase): void {
  expect(PARITY_RULES[rule](input)).toEqual(expected);
}

/** Números con decimales del JSON (deben ir como cadena). */
function decimals(value: unknown): number[] {
  if (typeof value === 'number') return Number.isInteger(value) ? [] : [value];
  if (value && typeof value === 'object') {
    return Object.values(value).flatMap(decimals);
  }
  return [];
}

describe.each(vectors)('parity/$file', ({ vector }) => {
  it('está bien formado', () => {
    expect(Object.keys(PARITY_RULES)).toContain(vector.rule);
    expect(existsSync(join(ROOT, vector.source))).toBe(true);
    expect(vector.cases.length).toBeGreaterThan(0);
    const names = vector.cases.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    expect(decimals(vector.cases)).toEqual([]);
  });

  it.each(vector.cases)('$name', (parityCase) => {
    check(vector.rule, parityCase);
  });
});

it('cada regla tiene exactamente un archivo', () => {
  expect(vectors.map((v) => v.vector.rule).sort()).toEqual(
    Object.keys(PARITY_RULES).sort(),
  );
});

it('un vector roto a propósito falla', () => {
  const { vector } = vectors.find(
    (v) => v.vector.rule === 'fermentation.alerts',
  )!;
  const [first] = vector.cases;
  expect(() =>
    check(vector.rule, { ...first, expected: { alerts: ['NO_READING'] } }),
  ).toThrow();
});
