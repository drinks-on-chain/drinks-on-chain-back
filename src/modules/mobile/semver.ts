/** Versión semántica `MAYOR.MENOR.PARCHE` (sin `-pre` ni `+build`). */
export const SEMVER_RE = /^\d+\.\d+\.\d+$/;

/**
 * `[mayor, menor, parche]` de una versión de la app, ignorando el `+build`
 * (`1.0.0+12` → `[1, 0, 0]`). `null` si no tiene esa forma.
 */
export function parseSemver(raw: string): [number, number, number] | null {
  const core = raw.trim().split('+')[0];
  if (!SEMVER_RE.test(core)) return null;
  const [major, minor, patch] = core.split('.').map(Number);
  return [major, minor, patch];
}

/**
 * Compara dos versiones numéricamente, parte a parte (`1.10.0` > `1.2.0`),
 * ignorando el `+build`. Negativo si `a < b`, 0 si iguales, positivo si
 * `a > b`. Lanza si alguna no es una versión válida.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    throw new Error(`Versión no válida: ${pa ? b : a}`);
  }
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}
