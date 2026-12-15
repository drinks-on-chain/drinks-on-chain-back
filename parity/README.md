# Vectores de paridad

Casos de entrada y salida de las reglas que la app móvil repite en Dart (B-17). Describen lo que el backend hace **hoy**. `test/parity/parity.spec.ts` los ejecuta en `pnpm test`; la app copia esta carpeta y los ejecuta contra su versión de las reglas.

- Un archivo por regla: `{ rule, source, note?, cases: [{ name, input, expected }] }`.
- Los decimales van como **cadena** (`"21.40"`), nunca como número. Los instantes, en ISO 8601 con zona.
- Si cambia una regla, su vector cambia en el mismo PR. Una regla nueva necesita su archivo y su adaptador en `test/parity/rules.ts`.

Tres detalles que conviene conocer al copiar las reglas:

- **Registro tardío:** el pesaje cuenta días de calendario en La Paz; el resto de hechos, instantes (7 × 24 h).
- **Total de un tratamiento:** el servidor guarda el que recibe y no lo calcula. La propuesta dosis × volumen / 100 es del formulario del ERP.
- **Alertas de fermentación:** 32 °C y 48 h son constantes del servidor, no salen de `Lot.rules`.
