// SEC1 · Punto 6: matriz automática de permisos. Para cada ruta protegida
// por `requiereRol(...)`, prueba con los 8 tokens (uno por rol, logueados
// de verdad contra `db/seed`) que quien NO está en la lista de roles
// permitidos recibe 403 — nunca pasa a la lógica de la ruta. No importa que
// el cuerpo/parámetros sean mínimos o inválidos: `requiereRol` corre ANTES
// que cualquier validación de la ruta, así que un 403 tiene que llegar
// siempre que el rol no esté permitido, sin necesidad de un pedido "válido".
//
// Corre contra DATABASE_URL (mismo `.env` que usa la API) y necesita que
// `npm run db:seed` haya cargado los usuarios de db/seed/usuarios.json —
// falla rápido y con un mensaje claro si no puede loguearse con alguno.
//
// docs/permisos.md documenta a mano la misma matriz, para que a simple
// vista se vea qué rol entra a qué pantalla sin tener que leer este archivo.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import type { AddressInfo } from 'node:net';
import app from '../src/app';

// F7 · Punto 1: el mayorista ya no es un rol de `requiereRol` — es el
// permiso `puede_vender_mayorista` de un usuario `vendedora` (ver
// apps/api/src/middleware/auth.ts). Esta matriz prueba roles, no permisos:
// el usuario "Vendedor Mayorista" de db/seed sigue existiendo y se prueba
// como cualquier otra `vendedora` en cada ruta (su token trae rol
// `vendedora` igual que el resto).
type Rol = 'dueno' | 'admin' | 'cajero' | 'encargada' | 'vendedora' | 'repartidor' | 'camionero';

const TODOS_LOS_ROLES: Rol[] = ['dueno', 'admin', 'cajero', 'encargada', 'vendedora', 'repartidor', 'camionero'];

// Usuarios de db/seed/usuarios.json. La contraseña no está en el repo: sale
// de SEED_PASSWORD (test/preparar.ts la define para la base en memoria).
const CLAVE = process.env.SEED_PASSWORD ?? '';
const CREDENCIALES: Record<Rol, { email: string; password: string }> = {
  dueno: { email: 'dueno@ejemplo.test', password: CLAVE },
  admin: { email: 'admin@ejemplo.test', password: CLAVE },
  cajero: { email: 'cajero@ejemplo.test', password: CLAVE },
  encargada: { email: 'encargada@ejemplo.test', password: CLAVE },
  vendedora: { email: 'vendedora@ejemplo.test', password: CLAVE },
  repartidor: { email: 'repartidor@ejemplo.test', password: CLAVE },
  camionero: { email: 'camionero@ejemplo.test', password: CLAVE },
};

// F7 · Punto 3: `tv` queda fuera de `TODOS_LOS_ROLES`/`RUTAS` a propósito —
// es un rol nuevo, de solo lectura, que no cae en la matriz genérica de
// `requiereRol(...)` (ninguna ruta operativa lo tiene en su lista de roles
// permitidos: agregarlo a `TODOS_LOS_ROLES` haría que las rutas con
// `rolesPermitidos: TODOS_LOS_ROLES` dejen de probarlo). Se loguea aparte y
// se prueba explícito, más abajo, contra las pantallas que la Verificación
// del punto 3 nombra a mano: Caja General, Cuentas Corrientes y Usuarios.
const CREDENCIALES_TV = { email: 'tv@ejemplo.test', password: CLAVE };
let tokenTv = '';

interface RutaProtegida {
  metodo: 'GET' | 'POST' | 'PUT' | 'DELETE';
  ruta: string;
  rolesPermitidos: Rol[];
}

// Matriz completa: una fila por cada `router.<metodo>(ruta, requiereRol(...), ...)`
// de apps/api/src/routes/*.ts (relevada a mano, ver docs/permisos.md). Los
// `:id`/`:clave` de la ruta real se completan con un valor cualquiera — no
// hace falta que exista, el 403 se decide antes de tocar la base.
const RUTAS: RutaProtegida[] = [
  { metodo: 'GET', ruta: '/api/adjuntos/1', rolesPermitidos: ['camionero', 'repartidor', 'cajero', 'dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/auditoria', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'GET', ruta: '/api/caja/movimientos', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'POST', ruta: '/api/caja/retiro', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'POST', ruta: '/api/caja/movimientos/1/anular', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'POST', ruta: '/api/cierres-caja', rolesPermitidos: ['vendedora'] },
  { metodo: 'GET', ruta: '/api/cierres-caja/resumen-vendedora', rolesPermitidos: ['vendedora'] },
  { metodo: 'PUT', ruta: '/api/cierres-caja/1/confirmar', rolesPermitidos: ['encargada', 'dueno', 'admin'] },
  { metodo: 'POST', ruta: '/api/cierres-caja/sucursal', rolesPermitidos: ['encargada'] },
  { metodo: 'GET', ruta: '/api/cierres-caja/resumen-sucursal', rolesPermitidos: ['encargada'] },
  { metodo: 'POST', ruta: '/api/cierres-caja/central', rolesPermitidos: ['cajero'] },
  { metodo: 'GET', ruta: '/api/cierres-caja/resumen-central', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'PUT', ruta: '/api/cierres-caja/1/revisar', rolesPermitidos: ['cajero', 'dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/cierres-caja/rendiciones', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'GET', ruta: '/api/cierres-caja/historial', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'GET', ruta: '/api/cierres-caja', rolesPermitidos: ['dueno', 'admin', 'cajero'] },

  { metodo: 'GET', ruta: '/api/clientes', rolesPermitidos: ['vendedora', 'dueno', 'admin'] },
  { metodo: 'POST', ruta: '/api/clientes', rolesPermitidos: ['vendedora', 'dueno', 'admin'] },
  { metodo: 'PUT', ruta: '/api/clientes/1', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'GET', ruta: '/api/clientes-mayoristas', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'POST', ruta: '/api/clientes-mayoristas', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'PUT', ruta: '/api/clientes-mayoristas/1', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'GET', ruta: '/api/compras', rolesPermitidos: ['camionero', 'dueno', 'admin', 'cajero'] },
  { metodo: 'GET', ruta: '/api/compras/por-validar', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/compras/listado', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'POST', ruta: '/api/compras', rolesPermitidos: ['camionero', 'dueno', 'admin'] },
  { metodo: 'PUT', ruta: '/api/compras/1/validar', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'PUT', ruta: '/api/compras/1/descarga', rolesPermitidos: ['cajero', 'dueno', 'admin'] },
  { metodo: 'POST', ruta: '/api/compras/1/anular', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'GET', ruta: '/api/configuracion', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'PUT', ruta: '/api/configuracion/x', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'POST', ruta: '/api/conteos', rolesPermitidos: ['encargada', 'dueno', 'admin'] },

  { metodo: 'GET', ruta: '/api/cuentas-corrientes/proveedores', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'GET', ruta: '/api/cuentas-corrientes/clientes', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'POST', ruta: '/api/cuentas-corrientes/proveedores/1/pago', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'POST', ruta: '/api/cuentas-corrientes/proveedores/pagos/1/anular', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'POST', ruta: '/api/cuentas-corrientes/clientes/1/cobro', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'POST', ruta: '/api/cuentas-corrientes/proveedores/1/ajuste', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'POST', ruta: '/api/cuentas-corrientes/proveedores/ajustes/1/anular', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'POST', ruta: '/api/cuentas-corrientes/clientes/1/ajuste', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'POST', ruta: '/api/cuentas-corrientes/clientes/ajustes/1/anular', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/cuentas-corrientes/proveedores/1/movimientos', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'GET', ruta: '/api/cuentas-corrientes/clientes/1/movimientos', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'POST', ruta: '/api/cuentas-corrientes/clientes/cobros/1/anular', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'GET', ruta: '/api/gastos', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'POST', ruta: '/api/gastos', rolesPermitidos: ['dueno', 'admin', 'cajero'] },
  { metodo: 'POST', ruta: '/api/gastos/1/anular', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'POST', ruta: '/api/listas-compra', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/listas-compra', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/listas-compra/ultima', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/listas-compra/pendientes', rolesPermitidos: ['camionero'] },
  { metodo: 'PUT', ruta: '/api/listas-compra/1/anular', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'PUT', ruta: '/api/listas-compra/1/cerrar', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/listas-compra/1', rolesPermitidos: ['dueno', 'admin', 'camionero'] },

  { metodo: 'GET', ruta: '/api/listas-precios', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'POST', ruta: '/api/listas-precios', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/listas-precios/1/pdf', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/listas-precios/1/imagen', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'POST', ruta: '/api/merma', rolesPermitidos: ['vendedora', 'encargada', 'dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/merma', rolesPermitidos: ['vendedora', 'encargada', 'dueno', 'admin', 'cajero'] },
  { metodo: 'GET', ruta: '/api/merma/semana', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'PUT', ruta: '/api/merma/1/confirmar', rolesPermitidos: ['encargada', 'dueno', 'admin'] },
  { metodo: 'PUT', ruta: '/api/merma/1/rechazar', rolesPermitidos: ['encargada', 'dueno', 'admin'] },

  { metodo: 'POST', ruta: '/api/pedidos-mayoristas', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/pedidos-mayoristas', rolesPermitidos: ['repartidor', 'dueno', 'admin', 'cajero'] },
  { metodo: 'GET', ruta: '/api/pedidos-mayoristas/1', rolesPermitidos: ['repartidor', 'dueno', 'admin', 'cajero'] },
  { metodo: 'PUT', ruta: '/api/pedidos-mayoristas/1/salir', rolesPermitidos: ['repartidor', 'dueno', 'admin'] },
  { metodo: 'PUT', ruta: '/api/pedidos-mayoristas/1/entregar', rolesPermitidos: ['repartidor', 'dueno', 'admin'] },
  { metodo: 'PUT', ruta: '/api/pedidos-mayoristas/1/devolucion', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'POST', ruta: '/api/pedidos-mayoristas/1/anular', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'GET', ruta: '/api/pedidos-sucursal/stock-deposito', rolesPermitidos: ['encargada', 'dueno', 'admin'] },
  { metodo: 'POST', ruta: '/api/pedidos-sucursal', rolesPermitidos: ['encargada'] },
  { metodo: 'GET', ruta: '/api/pedidos-sucursal', rolesPermitidos: ['encargada', 'dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/pedidos-sucursal/1', rolesPermitidos: ['encargada', 'dueno', 'admin'] },
  { metodo: 'PUT', ruta: '/api/pedidos-sucursal/1/confirmar', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'GET', ruta: '/api/productos', rolesPermitidos: TODOS_LOS_ROLES },
  { metodo: 'GET', ruta: '/api/productos/1/historial', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'POST', ruta: '/api/productos', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'PUT', ruta: '/api/productos/1', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'GET', ruta: '/api/proveedores', rolesPermitidos: TODOS_LOS_ROLES },
  { metodo: 'POST', ruta: '/api/proveedores', rolesPermitidos: ['dueno', 'admin', 'camionero'] },
  { metodo: 'PUT', ruta: '/api/proveedores/1', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'GET', ruta: '/api/reportes/margen-productos', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/reportes/proyeccion-caja', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/reportes/precio-especial', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'GET', ruta: '/api/stock', rolesPermitidos: TODOS_LOS_ROLES },
  { metodo: 'POST', ruta: '/api/stock/ajuste', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/stock/ajustes', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'GET', ruta: '/api/sucursales', rolesPermitidos: ['dueno', 'admin', 'cajero'] },

  { metodo: 'POST', ruta: '/api/transferencias', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'GET', ruta: '/api/transferencias', rolesPermitidos: ['repartidor', 'encargada', 'dueno', 'admin', 'cajero'] },
  { metodo: 'GET', ruta: '/api/transferencias/1', rolesPermitidos: ['repartidor', 'encargada', 'dueno', 'admin', 'cajero'] },
  { metodo: 'PUT', ruta: '/api/transferencias/1/cargar', rolesPermitidos: ['repartidor', 'dueno', 'admin'] },
  { metodo: 'PUT', ruta: '/api/transferencias/1/recibir', rolesPermitidos: ['repartidor', 'encargada', 'dueno', 'admin'] },

  { metodo: 'GET', ruta: '/api/usuarios', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'POST', ruta: '/api/usuarios', rolesPermitidos: ['dueno', 'admin'] },
  { metodo: 'PUT', ruta: '/api/usuarios/1', rolesPermitidos: ['dueno', 'admin'] },

  { metodo: 'POST', ruta: '/api/ventas', rolesPermitidos: ['vendedora'] },
  { metodo: 'GET', ruta: '/api/ventas', rolesPermitidos: ['vendedora', 'encargada', 'dueno', 'admin', 'cajero'] },
  { metodo: 'POST', ruta: '/api/ventas/1/anular', rolesPermitidos: ['vendedora', 'dueno', 'admin'] },
];

let base = '';
let servidor: ReturnType<typeof app.listen>;
const tokens: Record<Rol, string> = {} as Record<Rol, string>;

async function pedido(metodo: string, ruta: string, token?: string) {
  return fetch(base + ruta, {
    method: metodo,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: metodo === 'GET' ? undefined : JSON.stringify({}),
  });
}

before(async () => {
  servidor = app.listen(0);
  await new Promise((resolve) => servidor.once('listening', resolve));
  const { port } = servidor.address() as AddressInfo;
  base = `http://127.0.0.1:${port}`;

  for (const rol of TODOS_LOS_ROLES) {
    const { email, password } = CREDENCIALES[rol];
    const res = await fetch(base + '/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    if (!res.ok) {
      throw new Error(
        `No se pudo loguear ${email} para armar la matriz de permisos (¿corriste "npm run db:seed"?): ${res.status}`
      );
    }
    const data = (await res.json()) as { token: string };
    tokens[rol] = data.token;
  }

  const resTv = await fetch(base + '/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(CREDENCIALES_TV),
  });
  if (!resTv.ok) {
    throw new Error(
      `No se pudo loguear ${CREDENCIALES_TV.email} para probar el rol tv (¿corriste "npm run db:seed"?): ${resTv.status}`
    );
  }
  tokenTv = ((await resTv.json()) as { token: string }).token;
});

after(() => {
  servidor.close();
});

describe('SEC1 · matriz de permisos por rol', () => {
  for (const { metodo, ruta, rolesPermitidos } of RUTAS) {
    const rolesProhibidos = TODOS_LOS_ROLES.filter((r) => !rolesPermitidos.includes(r));
    for (const rol of rolesProhibidos) {
      test(`${metodo} ${ruta} — ${rol} no puede (403)`, async () => {
        const res = await pedido(metodo, ruta, tokens[rol]);
        assert.equal(res.status, 403, `Esperaba 403 para ${rol} en ${metodo} ${ruta}, llegó ${res.status}`);
      });
    }
  }

  test('sin token → 401, no 403, en cualquier ruta protegida', async () => {
    const res = await pedido('GET', '/api/usuarios');
    assert.equal(res.status, 401);
  });
});

// C2/SEC1: `/tv` no usa `requiereRol` sino `requiereRolOTokenTv` — un rol no
// habilitado sin `?token=` no da 403 (no llega a "rol equivocado"), da 401
// ("no autenticado del todo"): ver apps/api/src/middleware/auth.ts. Documentado
// también en docs/seguridad.md ("qué NO cubre esto").
describe('SEC1 · /tv usa un mecanismo de auth distinto', () => {
  test('GET /api/tv/resumen con un rol no habilitado y sin ?token= → 401', async () => {
    const res = await pedido('GET', '/api/tv/resumen', tokens.vendedora);
    assert.equal(res.status, 401);
  });

  test('GET /api/tv/resumen con dueno (rol habilitado) → no es 401 ni 403', async () => {
    const res = await pedido('GET', '/api/tv/resumen', tokens.dueno);
    assert.notEqual(res.status, 401);
    assert.notEqual(res.status, 403);
  });

  test('GET /api/tv/resumen con tv (su propio JWT, sin ?token=) → no es 401 ni 403', async () => {
    const res = await pedido('GET', '/api/tv/resumen', tokenTv);
    assert.notEqual(res.status, 401);
    assert.notEqual(res.status, 403);
  });
});

// F7 · Punto 3: `tv@ejemplo.test` es de solo lectura — sin menú, sin plata
// y sin costos. No alcanza con que `/tablero` no lo redirija: la API tiene
// que rechazarlo también en cada ruta que antes solo protegía contra
// "roles operativos" (ver comentario de `CREDENCIALES_TV` más arriba). Esto
// cubre a mano la Verificación del punto 3: "no tiene menú ni puede abrir
// Caja General, Cuentas Corrientes ni costos".
describe('F7 · Punto 3 — tv es de solo lectura, sin plata ni costos', () => {
  const rutasProhibidasParaTv: Array<{ metodo: RutaProtegida['metodo']; ruta: string }> = [
    { metodo: 'GET', ruta: '/api/caja/movimientos' },
    { metodo: 'POST', ruta: '/api/caja/retiro' },
    { metodo: 'GET', ruta: '/api/cuentas-corrientes/clientes' },
    { metodo: 'GET', ruta: '/api/cuentas-corrientes/proveedores' },
    { metodo: 'GET', ruta: '/api/usuarios' },
    { metodo: 'GET', ruta: '/api/productos' },
    { metodo: 'GET', ruta: '/api/compras' },
    { metodo: 'GET', ruta: '/api/stock' },
    { metodo: 'GET', ruta: '/api/auditoria' },
  ];

  for (const { metodo, ruta } of rutasProhibidasParaTv) {
    test(`${metodo} ${ruta} — tv no puede (403)`, async () => {
      const res = await pedido(metodo, ruta, tokenTv);
      assert.equal(res.status, 403, `Esperaba 403 para tv en ${metodo} ${ruta}, llegó ${res.status}`);
    });
  }
});
