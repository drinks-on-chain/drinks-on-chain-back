import { collectRouteRoles } from './route-roles';

/**
 * B-17: foto de los roles de cada ruta, tomada **antes** de que los
 * controladores usaran `rolesFor(...)`. Si cambia, cambia un permiso: hay que
 * consultarlo, no actualizar la foto sin más.
 */
it('los roles de cada ruta no cambian', async () => {
  const routes = await collectRouteRoles();
  expect(
    Object.fromEntries(
      routes.map((r) => [
        r.route,
        r.public
          ? 'PUBLIC'
          : `${r.orgTypes.join('|') || '*'}: ${r.roles.join(', ') || '(sin @Roles)'}`,
      ]),
    ),
  ).toMatchSnapshot();
}, 60_000);
