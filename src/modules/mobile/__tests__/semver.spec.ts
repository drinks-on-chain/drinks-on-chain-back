import { compareSemver, parseSemver } from '../semver';

describe('versiones de la app (B-10)', () => {
  it('compara numéricamente e ignora el +build', () => {
    expect(compareSemver('1.2.0+15', '1.10.0')).toBeLessThan(0);
    expect(compareSemver('1.10.0', '1.2.0')).toBeGreaterThan(0);
    expect(compareSemver('1.0.0+12', '1.0.0+99')).toBe(0);
    expect(compareSemver('2.0.0', '1.99.99')).toBeGreaterThan(0);
    expect(compareSemver('1.0.1', '1.0.0')).toBeGreaterThan(0);
  });

  it('rechaza lo que no es MAYOR.MENOR.PARCHE', () => {
    expect(parseSemver('1.0')).toBeNull();
    expect(parseSemver('v1.0.0')).toBeNull();
    expect(parseSemver('1.0.0-beta')).toBeNull();
    expect(parseSemver(' 1.2.3+4 ')).toEqual([1, 2, 3]);
    expect(() => compareSemver('1.0', '1.0.0')).toThrow('Versión no válida');
  });
});
