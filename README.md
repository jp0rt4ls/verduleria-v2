# Verdulería — sistema de gestión (v2, en desarrollo)

Copia de trabajo de un sistema de gestión que desarrollé para un comercio de frutas y verduras con depósito central y varios locales. El sistema original está en uso y es privado. Esta copia usa **solo datos inventados** y la sigo desarrollando.

**Demo:** https://verduleria-jp0rt4ls.vercel.app. Se entra eligiendo un usuario de ejemplo, sin contraseña. Se pueden recorrer todas las pantallas, pero la demo no guarda cambios.

![Tablero del dueño con la caja del día por sucursal](docs/tablero.jpg)

## Qué problema resuelve

Antes, el negocio se manejaba con planillas de Excel, mensajes de WhatsApp y papeles, en el depósito y en cada local. El sistema reúne todo en un solo lugar, y cada persona ve solo lo que necesita para su trabajo.

| Rol | Qué hace en el sistema |
|---|---|
| Camionero | Carga la compra del día en el mercado desde el celular, con foto del ticket. Funciona sin señal. |
| Dueño / Administración | Valida compras y costos, fija precios, arma envíos a los locales y mira tableros de ventas, merma, caja y deudas. |
| Cajero | Confirma la descarga de mercadería, lleva la caja general y las cuentas corrientes. |
| Repartidor | Carga y entrega los envíos a los locales y los pedidos mayoristas, con firma del cliente. |
| Encargada de local | Recibe mercadería, pide reposición y controla los cierres de caja del local. |
| Vendedora | Vende en el mostrador, carga la merma y cierra su caja. |

También tiene:

- Lista de precios imprimible.
- Tablero para un televisor de la oficina.
- Exportación a Excel.
- Registro de accesos.

## Cómo está hecho

- **Front:** React + Vite (`apps/web`). Es una PWA: el camionero y el repartidor pueden trabajar sin conexión y se sincroniza cuando vuelve la señal.
- **API:** Node + Express + TypeScript (`apps/api`). Tiene permisos por rol en cada ruta, sesiones con JWT y freno de intentos de login. Validación con zod.
- **Base de datos:** PostgreSQL (`db/schema.sql`). El stock sale de los movimientos y nada se borra: lo que se corrige se anula, con motivo.
- **Despliegue:** Vercel. Un solo proyecto con el front estático y la API como función.

## Cómo correrlo

Requisitos: Node 22 o más nuevo.

```bash
npm install
npm run dev      # API en http://localhost:3001 y front en http://localhost:5173
```

Sin ninguna configuración, arranca en **modo demo**:

- La base Postgres corre en memoria (PGlite) con los datos inventados de `db/demo.sql`.
- No hay login: se elige un usuario de ejemplo.
- No se guarda nada.

Para usarlo con un Postgres propio:

1. Copiá `.env.example` a `.env` y completá `DATABASE_URL`, `JWT_SECRET` y `SEED_PASSWORD`.
2. Corré `npm run db:schema` y `npm run db:seed`.
3. Corré `npm run dev`.

Los usuarios de ejemplo quedan con la contraseña que pusiste en `SEED_PASSWORD`.

### Pruebas

```bash
npm test
```

Corre la matriz de permisos (445 pruebas): para cada ruta de la API, cada rol que no está permitido recibe 403. Usa la base en memoria, no hace falta instalar Postgres.

## Datos de ejemplo

Todo lo que se ve en el repo y en la demo es inventado:

- **Nombres:** el comercio ("Verdulería Ejemplo"), los locales ("Local Plaza", "Local Avenida", "Local Barrio"), los mercados ("Norte", "Sur"), los puestos y los usuarios.
- **Precios y costos:** los 48 productos de `db/seed/productos.json`.
- **Movimientos:** el mes de ventas, compras, envíos, merma, gastos, pagos y cierres de caja de `db/demo.sql`.
  - Los genera `npm run demo:generar`, que simula el trabajo diario usando la propia API sobre la base en memoria.
  - Las fechas son relativas a "hoy", así que la demo siempre muestra el último mes.
- **Logo:** dibujado para esta copia.

El repo no tiene claves, contraseñas ni direcciones de bases de datos. Todo eso va por variables de entorno (ver `.env.example`). La demo publicada no tiene ninguna variable configurada ni se conecta a ninguna base externa.

## Estructura

```
apps/web/          front (React + Vite, PWA)
apps/api/          API (Express + TypeScript)
api/index.ts       entrada de la API como función de Vercel
db/schema.sql      esquema de la base
db/seed/           datos base inventados
db/demo.sql        datos de la demo (generados)
db/scripts/        esquema, seed, backup, restore y generador de la demo
```
