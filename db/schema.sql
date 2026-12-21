-- Verdulería Ejemplo — esquema de base de datos.
-- Idempotente: se puede correr muchas veces sin romper nada (npm run db:schema).
-- Cada sesión agrega acá las tablas que le tocan, según docs/modelo-datos.md.

-- S0 · Cimientos ------------------------------------------------------------

create table if not exists sucursales (
  id serial primary key,
  nombre text not null,
  es_central boolean not null default false,
  activa boolean not null default true,
  creado_en timestamptz not null default now()
);

create table if not exists usuarios (
  id serial primary key,
  nombre text not null,
  email text not null unique,
  password_hash text not null,
  rol text not null check (
    rol in ('dueno', 'admin', 'cajero', 'encargada', 'vendedora', 'repartidor', 'camionero')
  ),
  sucursal_id integer references sucursales(id),
  activo boolean not null default true,
  creado_en timestamptz not null default now()
);

-- S1 · Maestro de productos, proveedores y usuarios --------------------------

create table if not exists productos (
  id serial primary key,
  nombre text not null unique,
  unidad_compra text not null,
  unidad_venta text not null,
  factor_conversion numeric(10, 2) not null,
  precio_costo numeric(12, 2) not null default 0,
  precio_minorista numeric(12, 2) not null default 0,
  precio_mayorista numeric(12, 2) not null default 0,
  precio_traspaso numeric(12, 2) not null default 0,
  activo boolean not null default true,
  creado_por integer references usuarios(id),
  creado_en timestamptz not null default now()
);

create table if not exists precios_historial (
  id serial primary key,
  producto_id integer not null references productos(id),
  campo text not null check (
    campo in ('precio_costo', 'precio_minorista', 'precio_mayorista', 'precio_traspaso')
  ),
  valor_anterior numeric(12, 2) not null,
  valor_nuevo numeric(12, 2) not null,
  usuario_id integer not null references usuarios(id),
  fecha_hora timestamptz not null default now()
);

create table if not exists proveedores (
  id serial primary key,
  nombre text not null unique,
  mercado text not null check (mercado in ('norte', 'sur', 'central')),
  activo boolean not null default true,
  creado_por integer references usuarios(id),
  creado_en timestamptz not null default now()
);

-- S2 · Compra del día (camionero, offline) -----------------------------------

create table if not exists compras (
  id serial primary key,
  fecha date not null default current_date,
  mercado text not null check (mercado in ('norte', 'sur', 'central')),
  proveedor_id integer not null references proveedores(id),
  forma_pago text not null check (forma_pago in ('contado', 'cuenta_corriente')),
  camionero_id integer not null references usuarios(id),
  estado text not null default 'enviada' check (
    estado in ('borrador', 'enviada', 'validada', 'anulada')
  ),
  total numeric(12, 2),
  -- Clave que arma el celular del camionero (crypto.randomUUID) al guardar en
  -- IndexedDB. Es lo que hace que reenviar la misma compra dos veces (por un
  -- reintento de sync tras un corte de señal) no la duplique: POST /api/compras
  -- busca por esta columna antes de insertar.
  uuid_cliente text not null unique,
  creado_en timestamptz not null default now()
);

create table if not exists compras_renglones (
  id serial primary key,
  compra_id integer not null references compras(id),
  producto_id integer not null references productos(id),
  cantidad_compra numeric(10, 2) not null check (cantidad_compra > 0),
  precio_unitario numeric(12, 2),
  -- Factor de conversión efectivamente usado al validar (S3). Null hasta
  -- entonces: en S2 la compra todavía no entró a stock.
  factor_usado numeric(10, 2)
);

-- Fotos del ticket (y, más adelante, de otros remitos). Fase 1: el archivo
-- vive en esta misma tabla (bytea). El módulo apps/api/src/storage.ts es el
-- único que lee/escribe esta tabla, para poder cambiarla por Supabase Storage
-- sin tocar las rutas que lo usan.
create table if not exists adjuntos (
  id serial primary key,
  entidad text not null,
  entidad_id integer not null,
  nombre text not null,
  mime text not null,
  datos bytea not null,
  subido_por integer references usuarios(id),
  creado_en timestamptz not null default now()
);

create index if not exists idx_compras_camionero_fecha on compras (camionero_id, fecha);
create index if not exists idx_compras_renglones_compra on compras_renglones (compra_id);
create index if not exists idx_adjuntos_entidad on adjuntos (entidad, entidad_id);

-- S3 · Validación de compras → stock + deuda --------------------------------

-- Compras: quién y cuándo validó, quién y cuándo confirmó la descarga del
-- camión, y anulación (nunca se borra: se marca con motivo y usuario).
alter table compras add column if not exists validada_por integer references usuarios(id);
alter table compras add column if not exists validada_en timestamptz;
alter table compras add column if not exists descarga_confirmada_por integer references usuarios(id);
alter table compras add column if not exists descarga_confirmada_en timestamptz;
alter table compras add column if not exists anulado boolean not null default false;
alter table compras add column if not exists anulado_por integer references usuarios(id);
alter table compras add column if not exists anulado_en timestamptz;
alter table compras add column if not exists motivo_anulacion text;

-- Renglones: lo que efectivamente bajó del camión (puede diferir de
-- cantidad_compra, la diferencia queda registrada pero no ajusta stock en
-- S3) y el precio con el que Admin validó contra la foto del ticket.
alter table compras_renglones add column if not exists cantidad_descargada numeric(10, 2);
alter table compras_renglones add column if not exists precio_validado numeric(12, 2);
-- factor_usado ya existe desde S2 (siempre null hasta que se valide acá).

-- Columna vertebral: cada movimiento de mercadería es una fila. Nunca se
-- borra ni se edita; una anulación agrega un movimiento contrario.
create table if not exists movimientos_stock (
  id serial primary key,
  tipo text not null check (
    tipo in (
      'ingreso_compra', 'venta', 'transferencia_salida', 'transferencia_entrada',
      'merma', 'devolucion', 'ajuste_conteo'
    )
  ),
  sucursal_id integer not null references sucursales(id),
  producto_id integer not null references productos(id),
  -- En unidad de venta, con signo: + ingresa, - egresa.
  cantidad numeric(12, 2) not null,
  precio_unitario numeric(12, 2),
  usuario_id integer not null references usuarios(id),
  fecha_hora timestamptz not null default now(),
  -- De dónde sale este movimiento (p. ej. 'compra' + id de la compra). Una
  -- anulación agrega otro movimiento con referencia_tipo = 'anulacion_compra'
  -- y el mismo referencia_id, en vez de tocar el original.
  referencia_tipo text not null,
  referencia_id integer not null,
  anulado boolean not null default false,
  anulado_por integer references usuarios(id),
  anulado_en timestamptz,
  motivo_anulacion text
);

-- Deuda (y, más adelante, pagos y ajustes) con cada proveedor.
create table if not exists cuentas_corrientes_proveedores (
  id serial primary key,
  proveedor_id integer not null references proveedores(id),
  tipo text not null check (tipo in ('deuda', 'pago', 'ajuste')),
  importe numeric(12, 2) not null,
  referencia_tipo text not null,
  referencia_id integer not null,
  fecha date not null default current_date,
  vencimiento date,
  anulado boolean not null default false,
  anulado_por integer references usuarios(id),
  anulado_en timestamptz,
  motivo_anulacion text,
  creado_por integer references usuarios(id),
  creado_en timestamptz not null default now()
);

create index if not exists idx_movimientos_stock_sucursal_producto
  on movimientos_stock (sucursal_id, producto_id);
create index if not exists idx_movimientos_stock_referencia
  on movimientos_stock (referencia_tipo, referencia_id);
create index if not exists idx_cuentas_corrientes_proveedores_proveedor
  on cuentas_corrientes_proveedores (proveedor_id);

-- Stock de cada sucursal, calculado siempre desde movimientos_stock (nunca
-- se guarda un total aparte que se pueda desincronizar).
create or replace view stock_actual as
  select sucursal_id, producto_id, sum(cantidad) as cantidad
  from movimientos_stock
  where not anulado
  group by sucursal_id, producto_id;

-- S4 · Merma y ajustes de stock ---------------------------------------------

-- "Se tira": Vendedora/Encargada la cargan, queda pendiente hasta que la
-- Encargada (o Dueño/Admin) la confirma al cierre. Confirmar genera el
-- movimiento_stock `merma` (cantidad negativa) y guarda su id acá; rechazar
-- solo cambia el estado, no genera movimiento. Nunca se borra: la fila queda
-- con su estado final.
create table if not exists merma (
  id serial primary key,
  sucursal_id integer not null references sucursales(id),
  producto_id integer not null references productos(id),
  -- En unidad de venta (igual que movimientos_stock), siempre positiva acá;
  -- el movimiento generado al confirmar la guarda en negativo.
  cantidad numeric(10, 2) not null,
  motivo text not null check (motivo in ('se_paso', 'vino_mal', 'se_rompio')),
  cargado_por integer not null references usuarios(id),
  fecha_hora timestamptz not null default now(),
  estado text not null default 'pendiente' check (estado in ('pendiente', 'confirmada', 'rechazada')),
  -- Quién resolvió (confirmó o rechazó) y cuándo — un solo par de columnas
  -- para las dos resoluciones posibles, como quedó documentado en el paquete.
  confirmado_por integer references usuarios(id),
  confirmado_en timestamptz,
  movimiento_id integer references movimientos_stock(id),
  creado_en timestamptz not null default now()
);

-- Conteo de stock físico vs. teórico. Cada renglón contado deja una fila acá
-- (haya o no diferencia); si la diferencia es distinta de cero, además
-- genera un movimiento_stock `ajuste_conteo` y esta fila guarda su id.
create table if not exists conteos_stock (
  id serial primary key,
  sucursal_id integer not null references sucursales(id),
  producto_id integer not null references productos(id),
  cantidad_teorica numeric(12, 2) not null,
  cantidad_fisica numeric(12, 2) not null,
  -- cantidad_fisica - cantidad_teorica, con signo.
  diferencia numeric(12, 2) not null,
  motivo text,
  usuario_id integer not null references usuarios(id),
  fecha_hora timestamptz not null default now(),
  movimiento_id integer references movimientos_stock(id)
);

create index if not exists idx_merma_sucursal_estado on merma (sucursal_id, estado);
create index if not exists idx_merma_cargado_por_fecha on merma (cargado_por, fecha_hora);
create index if not exists idx_conteos_stock_sucursal on conteos_stock (sucursal_id);

-- Fase 1b · R0 — Base real del negocio ----------------------------------------

-- Precios y datos de referencia del catálogo real (Excel "BASE DE DATOS -
-- ADMINISTRACION FINAL.xlsx", ver la base de productos). Se agregan sin
-- tocar precio_minorista/mayorista/traspaso, que siguen siendo los que usa
-- el resto del sistema (venta, transferencias).
alter table productos add column if not exists precio_medio_bulto numeric(12, 2);
alter table productos add column if not exists precio_bulto numeric(12, 2);
alter table productos add column if not exists precio_deposito numeric(12, 2);
alter table productos add column if not exists oferta text;
alter table productos add column if not exists categoria text;
alter table productos add column if not exists ingreso_semanal_bultos numeric(10, 2);
alter table productos add column if not exists costo_norte numeric(12, 2);
alter table productos add column if not exists costo_sur numeric(12, 2);
alter table productos add column if not exists costo_central numeric(12, 2);

-- precios_historial ya trackeaba precio_costo/minorista/mayorista/traspaso;
-- ahora también los tres precios nuevos que edita Admin desde Productos.
alter table precios_historial drop constraint if exists precios_historial_campo_check;
alter table precios_historial add constraint precios_historial_campo_check check (
  campo in (
    'precio_costo', 'precio_minorista', 'precio_mayorista', 'precio_traspaso',
    'precio_medio_bulto', 'precio_bulto', 'precio_deposito'
  )
);

-- Flete de la compra (compras "directo de campo" con flete por bulto): se
-- reparte entre los renglones al validar para que el costo por kg no quede
-- mentido — ver PUT /api/compras/:id/validar.
alter table compras add column if not exists flete_total numeric(12, 2) not null default 0;

-- Fase 1b · F1 — Retoques de la prueba 1 -------------------------------------

-- Casa Central pasa a ser dos lugares: el depósito mayorista (es_central =
-- true, id 1, donde entran las compras validadas) y, aparte, la sucursal
-- "Casa Central – Mostrador" (tipo local, es_central = false) donde se le
-- vende al público en el mismo predio. `tipo` distingue ambos casos sin
-- tocar `es_central`, que sigue siendo "el depósito mayorista" para todo lo
-- que ya lo usaba (validación de compras, etc.).
alter table sucursales add column if not exists tipo text not null default 'local'
  check (tipo in ('deposito', 'local'));

-- Ajuste manual de stock (Dueño/Admin, Tablero → Stock): un movimiento más,
-- nunca se edita uno existente. `motivo` es de uso general (hoy solo lo
-- llena ajuste_manual; ningún otro tipo lo usaba antes).
alter table movimientos_stock add column if not exists motivo text;
-- El ensanche de movimientos_stock_tipo_check para incluir 'ajuste_manual'
-- se hace una sola vez, más abajo (sección S8), junto con 'venta_mayorista'.
-- Antes (hasta la sesión S9) este mismo bloque hacía acá su propio
-- drop/add con una lista angosta (sin 'venta_mayorista'); reaplicar
-- schema.sql entero contra una base que ya tenía movimientos
-- 'venta_mayorista' cargados (S8 en adelante) hacía que ESTA validación
-- angosta reventara contra filas reales que ya existían, aunque el ALTER de
-- más abajo la iba a ensanchar dos statements después, en la misma
-- transacción implícita del script. Se saca de acá y queda un solo
-- drop/add con la lista final (ver más abajo) — sigue siendo "se puede
-- correr muchas veces sin romper nada", ahora también sobre una base con
-- datos reales.

-- Fase 1b · R1 — Lista de compra con checklist (camionero) -------------------

-- La arma Admin/Dueño (qué comprar, cuánto, en qué mercado, para qué
-- camionero); el camionero la ve como checklist en /compra y, al tildar y
-- enviar, se convierte en la `compra` de S2 (ver POST /api/compras). Nunca se
-- borra ni se reemplaza.
create table if not exists listas_compra (
  id serial primary key,
  -- OC-AAAA-NNNN, único y correlativo por año — generado en
  -- routes/listasCompra.ts (generarNumeroOrden), nunca cambia una vez creada.
  numero_orden text not null unique,
  fecha date not null default current_date,
  mercado text not null check (mercado in ('norte', 'sur', 'central')),
  camionero_id integer not null references usuarios(id),
  armada_por integer not null references usuarios(id),
  estado text not null default 'armada' check (estado in ('armada', 'en_curso', 'cerrada')),
  observaciones text,
  creado_en timestamptz not null default now()
);

create table if not exists listas_compra_renglones (
  id serial primary key,
  lista_id integer not null references listas_compra(id),
  producto_id integer not null references productos(id),
  cantidad_pedida numeric(10, 2) not null check (cantidad_pedida > 0),
  unidad text not null,
  -- Se llenan al enviar la compra (POST /api/compras) si el camionero tildó
  -- este renglón. Si queda comprado = false, es "no conseguido".
  cantidad_comprada numeric(10, 2),
  comprado boolean not null default false,
  observacion text
);

create index if not exists idx_listas_compra_camionero_fecha on listas_compra (camionero_id, fecha);
create index if not exists idx_listas_compra_renglones_lista on listas_compra_renglones (lista_id);

-- La compra que sale de una lista queda enlazada a ella (el número de orden
-- se resuelve por join en construirRespuesta, nunca se duplica en `compras`).
-- `observaciones` es la nota libre del camionero sobre toda la compra
-- (distinta de la observación por renglón, que vive en
-- listas_compra_renglones.observacion).
alter table compras add column if not exists lista_id integer references listas_compra(id);
alter table compras add column if not exists observaciones text;

-- Fase 1b · R3 — Pedido de sucursal (encargada) ------------------------------

-- La encargada pide reposición del depósito Casa Central; Admin/Dueño lo
-- revisa, puede ajustar cantidades y confirma. Sin movimiento de stock
-- todavía: S5 convierte el pedido confirmado en transferencia y hoja de
-- reparto — acá solo se registra qué se pidió y qué se autorizó.
create table if not exists pedidos_sucursal (
  id serial primary key,
  -- PED-AAAA-NNNN, único y correlativo por año — mismo patrón que
  -- listas_compra.numero_orden (R1): generarNumero() con
  -- pg_advisory_xact_lock para que dos pedidos casi juntos no choquen.
  numero text not null unique,
  sucursal_id integer not null references sucursales(id),
  fecha date not null default current_date,
  pedido_por integer not null references usuarios(id),
  estado text not null default 'pendiente' check (
    estado in ('pendiente', 'confirmado', 'en_reparto', 'entregado')
  ),
  confirmado_por integer references usuarios(id),
  confirmado_en timestamptz,
  observaciones text,
  creado_en timestamptz not null default now()
);

create table if not exists pedidos_sucursal_renglones (
  id serial primary key,
  pedido_id integer not null references pedidos_sucursal(id),
  producto_id integer not null references productos(id),
  -- La cantidad pedida puede quedar ajustada por Admin/Dueño al confirmar
  -- (ver PUT /:id/confirmar) — se pisa acá mismo, no se guarda un valor
  -- "pedido" y otro "confirmado" aparte: el paquete solo pide poder corregir
  -- antes de confirmar, no comparar después cuánto se cambió.
  cantidad numeric(10, 2) not null check (cantidad > 0),
  unidad text not null,
  observacion text
);

create index if not exists idx_pedidos_sucursal_sucursal_fecha on pedidos_sucursal (sucursal_id, fecha);
create index if not exists idx_pedidos_sucursal_renglones_pedido on pedidos_sucursal_renglones (pedido_id);

-- Fase 1b · S5 — Transferencias Central → sucursal ---------------------------

-- Se arman desde un pedido confirmado (R3, "Preparar") o sueltas (sin
-- pedido_id). `estado = 'cargada'` es el punto de partida: la transferencia
-- ya está armada/registrada en el sistema (mismo sentido de "cargar" que
-- "cargar una compra" o "cargar una venta" en el resto de la app), todavía
-- no salió nada de Central. El Repartidor "confirma carga" del camión
-- (offline) recién ahí saca el stock de Central: pasa a `en_transito`. La
-- Encargada (o el propio Repartidor, si le toca a él) "confirma recepción"
-- renglón por renglón: pasa a `recibida`, entra a la sucursal y la
-- diferencia queda registrada. Nunca se edita una fila existente.
create table if not exists transferencias (
  id serial primary key,
  pedido_id integer references pedidos_sucursal(id),
  origen_id integer not null references sucursales(id),
  destino_id integer not null references sucursales(id),
  repartidor_id integer not null references usuarios(id),
  estado text not null default 'cargada' check (estado in ('cargada', 'en_transito', 'recibida')),
  creado_por integer not null references usuarios(id),
  creado_en timestamptz not null default now(),
  fecha_carga timestamptz,
  fecha_recepcion timestamptz,
  recibida_por integer references usuarios(id)
);

-- Un pedido solo se prepara una vez (el botón "Preparar" de R3 desaparece
-- después): índice único parcial, no solo una validación de la API.
create unique index if not exists idx_transferencias_pedido_unico
  on transferencias (pedido_id) where pedido_id is not null;

create table if not exists transferencias_renglones (
  id serial primary key,
  transferencia_id integer not null references transferencias(id),
  producto_id integer not null references productos(id),
  -- Se carga una de las dos (bultos o kg, nunca las dos) y el sistema
  -- calcula cantidad_enviada (unidad de venta) con productos.factor_conversion
  -- si vino en bultos; cantidad_bultos queda null si se cargó directo en kg.
  cantidad_bultos numeric(10, 2),
  cantidad_enviada numeric(10, 2) not null check (cantidad_enviada > 0),
  factor_usado numeric(10, 2),
  -- Precio de traspaso al momento de preparar la transferencia: se usa tal
  -- cual en los dos movimientos_stock que genera (salida y entrada), para
  -- que un cambio de precio_traspaso posterior no reescriba la historia.
  precio_traspaso numeric(12, 2) not null,
  -- Se llenan al confirmar la recepción (nulos hasta entonces).
  cantidad_recibida numeric(10, 2),
  diferencia numeric(10, 2)
);

create index if not exists idx_transferencias_repartidor_fecha
  on transferencias (repartidor_id, creado_en);
create index if not exists idx_transferencias_destino_estado
  on transferencias (destino_id, estado);
create index if not exists idx_transferencias_renglones_transferencia
  on transferencias_renglones (transferencia_id);

-- Fase 1b · S6 — Ventas en mostrador y clientes ------------------------------

-- Un solo padrón de clientes (minorista/mayorista): S8 (pedidos mayoristas)
-- lo reusa tal cual, según el paquete de S6.
create table if not exists clientes (
  id serial primary key,
  tipo text not null default 'minorista' check (tipo in ('minorista', 'mayorista')),
  nombre text not null,
  -- Único pero opcional: Postgres permite muchos NULL en una columna unique.
  telefono text unique,
  observaciones text,
  activo boolean not null default true,
  creado_por integer references usuarios(id),
  creado_en timestamptz not null default now()
);

-- Venta minorista de mostrador. `fecha` es la fecha de negocio de la venta
-- (hoy por defecto, editable por la Vendedora); `fecha_hora` es cuándo quedó
-- cargada en el sistema (siempre `now()`, nunca se edita) — mismo criterio
-- que separa `compras.fecha` de `compras.creado_en`.
create table if not exists ventas (
  id serial primary key,
  -- V-AAAA-NNNNN (5 dígitos, a diferencia de los OC-/PED- de 4), único y
  -- correlativo por año — generarNumeroVenta() en routes/ventas.ts, mismo
  -- patrón de pg_advisory_xact_lock que listas_compra y pedidos_sucursal.
  numero text not null unique,
  sucursal_id integer not null references sucursales(id),
  vendedora_id integer not null references usuarios(id),
  cliente_id integer references clientes(id),
  fecha date not null default current_date,
  fecha_hora timestamptz not null default now(),
  medio_pago text not null check (medio_pago in ('efectivo', 'transferencia', 'tarjeta', 'qr')),
  total numeric(12, 2) not null,
  anulado boolean not null default false,
  anulado_por integer references usuarios(id),
  anulado_en timestamptz,
  motivo_anulacion text
);

create table if not exists ventas_renglones (
  id serial primary key,
  venta_id integer not null references ventas(id),
  producto_id integer not null references productos(id),
  -- En unidad de venta (kg o unidad, según el producto).
  cantidad numeric(10, 2) not null check (cantidad > 0),
  -- Precio minorista al momento de la venta (no se recalcula si después
  -- cambia productos.precio_minorista).
  precio_unitario numeric(12, 2) not null
);

create index if not exists idx_clientes_telefono on clientes (telefono);
create index if not exists idx_ventas_sucursal_fecha on ventas (sucursal_id, fecha);
create index if not exists idx_ventas_cliente on ventas (cliente_id);
create index if not exists idx_ventas_renglones_venta on ventas_renglones (venta_id);

-- Fase 1b · R5 — Gastos del dueño (mínimo) -----------------------------------

-- Carga mínima de gastos generales/variables del Dueño/Admin (hoja 3 de
-- directivas: "Dueño: gastos generales / gastos variables"). Sin caja
-- todavía: S9 la integra a caja_movimientos. Nunca se borra: se anula con
-- motivo, mismo criterio que compras/ventas. El comprobante (si lo hay) vive
-- en la tabla genérica `adjuntos` (entidad = 'gasto'), igual que la foto del
-- ticket de una compra: no hace falta una columna FK propia acá.
create table if not exists gastos (
  id serial primary key,
  fecha date not null default current_date,
  tipo text not null check (tipo in ('general', 'variable')),
  categoria text not null check (
    categoria in ('alquiler', 'sueldos', 'servicios', 'combustible', 'flete', 'mantenimiento', 'otro')
  ),
  importe numeric(12, 2) not null check (importe > 0),
  descripcion text,
  -- Null = gasto general del negocio, no de una sucursal puntual.
  sucursal_id integer references sucursales(id),
  cargado_por integer not null references usuarios(id),
  creado_en timestamptz not null default now(),
  anulado boolean not null default false,
  anulado_por integer references usuarios(id),
  anulado_en timestamptz,
  motivo_anulacion text
);

create index if not exists idx_gastos_fecha on gastos (fecha);

-- Fase 2 · S7 — Cierres de caja ------------------------------------------------

-- Tres niveles, cada uno un cierre real que arma esa persona (no una edición
-- de otro): `vendedora` (su caja del día, contado vs. esperado), `encargada`
-- (cierra la sucursal sumando los de sus vendedoras ya confirmados — "hoja 1
-- de directivas"), `cajero` (consolidado de Central, sumando los de
-- `encargada` de todas las sucursales del día: "la plata de cada sucursal
-- vuelve a Casa Central"). `esperado_efectivo`/`contado_efectivo`/
-- `diferencia` son siempre sobre EFECTIVO (lo único que se cuenta físicamente
-- — transferencia/tarjeta/QR ya quedan acreditadas, no hay nada que contar);
-- `esperado_por_medio` guarda el desglose de lo esperado por los 4 medios de
-- pago (jsonb, solo para mostrar en pantalla, no se usa para calcular
-- diferencia). La diferencia se guarda siempre, aunque sea 0. No se anula: es
-- una foto de un conteo físico que ya pasó, corregirla es una fila nueva de
-- otro nivel, no un cambio a esta.
create table if not exists cierres_caja (
  id serial primary key,
  sucursal_id integer not null references sucursales(id),
  fecha date not null default current_date,
  nivel text not null check (nivel in ('vendedora', 'encargada', 'cajero')),
  usuario_id integer not null references usuarios(id),
  esperado_efectivo numeric(12, 2) not null,
  contado_efectivo numeric(12, 2) not null,
  diferencia numeric(12, 2) not null,
  esperado_por_medio jsonb not null default '{}'::jsonb,
  observaciones text,
  -- Solo lo usa el nivel `vendedora`: quién (encargada, o dueño/admin) lo
  -- confirmó y cuándo. En `encargada`/`cajero` queda null: esos niveles ya
  -- son en sí mismos la confirmación consolidada de lo de abajo.
  confirmado_por integer references usuarios(id),
  confirmado_en timestamptz,
  creado_en timestamptz not null default now(),
  -- Un cierre por persona, sucursal, día y nivel (una vendedora no cierra dos
  -- veces el mismo día; una encargada consolida su sucursal una sola vez).
  unique (sucursal_id, fecha, nivel, usuario_id)
);

create index if not exists idx_cierres_caja_fecha on cierres_caja (fecha);
create index if not exists idx_cierres_caja_sucursal_fecha on cierres_caja (sucursal_id, fecha, nivel);

-- Fase 3 · S8 — Pedidos mayoristas y remito con firma ------------------------

-- El paquete de S8 describe una tabla `clientes_mayoristas` propia con plazo
-- de pago; el handoff de S6 ya había dejado anotado que eso choca con lo que
-- el propio S6 documentó ("los clientes mayoristas de S8 usan esta misma
-- tabla" `clientes`). Se resuelve a favor de S6: NO se crea una tabla de
-- clientes separada. Los mayoristas siguen siendo filas de `clientes` con
-- `tipo = 'mayorista'`; esta tabla chica solo agrega lo que a `clientes` le
-- falta para un mayorista (categoría de institución, plazo de pago,
-- contacto), uno a uno (`cliente_id unique`). No duplica nombre/teléfono.
create table if not exists clientes_mayoristas_datos (
  id serial primary key,
  cliente_id integer not null unique references clientes(id),
  categoria text not null default 'otro' check (
    categoria in ('municipalidad', 'hospital', 'carcel', 'escuela', 'otro')
  ),
  plazo_dias integer not null default 30 check (plazo_dias >= 0),
  contacto text,
  creado_por integer references usuarios(id),
  creado_en timestamptz not null default now()
);

-- Admin/Dueño arma el pedido para una institución con su repartidor asignado
-- (mismo criterio que transferencias: se sabe de entrada quién reparte).
-- `estado`: pedido (armado, esperando salir) -> en_ruta (el repartidor lo
-- tiene asignado en su hoja de ruta) -> entregado (remito con firma o foto).
-- `facturado` queda para S10 (facturación electrónica), no se alcanza acá.
create table if not exists pedidos_mayoristas (
  id serial primary key,
  -- PMY-AAAA-NNNN, único y correlativo por año, mismo patrón que
  -- listas_compra.numero_orden / pedidos_sucursal.numero.
  numero text not null unique,
  cliente_id integer not null references clientes(id),
  fecha_pedido date not null default current_date,
  fecha_entrega date,
  repartidor_id integer not null references usuarios(id),
  estado text not null default 'pedido' check (
    estado in ('pedido', 'en_ruta', 'entregado', 'facturado')
  ),
  -- Se completa al entregar: suma de cantidad_entregada × precio_unitario de
  -- cada renglón (nunca se calcula desde cantidad_pedida).
  total numeric(12, 2),
  creado_por integer not null references usuarios(id),
  creado_en timestamptz not null default now(),
  anulado boolean not null default false,
  anulado_por integer references usuarios(id),
  anulado_en timestamptz,
  motivo_anulacion text
);

create table if not exists pedidos_mayoristas_renglones (
  id serial primary key,
  pedido_id integer not null references pedidos_mayoristas(id),
  producto_id integer not null references productos(id),
  cantidad_pedida numeric(10, 2) not null check (cantidad_pedida > 0),
  -- Null hasta que se entrega. Lo que no llegó a entregarse (cantidad_pedida
  -- − cantidad_entregada) es la devolución: Admin decide después si vuelve a
  -- stock o se registra como merma (ver columnas de abajo).
  cantidad_entregada numeric(10, 2),
  -- Precio mayorista al momento de armar el pedido: no se recalcula si
  -- productos.precio_mayorista cambia después (mismo criterio que
  -- ventas_renglones.precio_unitario en S6).
  precio_unitario numeric(12, 2) not null,
  devolucion_resuelta boolean not null default false,
  devolucion_destino text check (devolucion_destino in ('stock', 'merma')),
  merma_id integer references merma(id)
);

-- El remito es lo que hace real una entrega: sin firma o foto no existe.
-- Nunca se edita ni se borra. El archivo (firma dibujada o foto del remito
-- papel) vive donde ya viven todos los adjuntos de Fase 1 (tabla `adjuntos`,
-- ver apps/api/src/storage.ts): acá solo se guarda a cuál apunta cada una.
create table if not exists remitos (
  id serial primary key,
  pedido_id integer not null references pedidos_mayoristas(id),
  -- REM-AAAA-NNNN, único y correlativo por año.
  numero text not null unique,
  firma_adjunto_id integer references adjuntos(id),
  foto_adjunto_id integer references adjuntos(id),
  recibido_por_nombre text not null,
  fecha_hora timestamptz not null default now(),
  creado_por integer not null references usuarios(id),
  check (firma_adjunto_id is not null or foto_adjunto_id is not null)
);

create index if not exists idx_pedidos_mayoristas_repartidor_estado
  on pedidos_mayoristas (repartidor_id, estado);
create index if not exists idx_pedidos_mayoristas_cliente on pedidos_mayoristas (cliente_id);
create index if not exists idx_pedidos_mayoristas_renglones_pedido
  on pedidos_mayoristas_renglones (pedido_id);
create index if not exists idx_remitos_pedido on remitos (pedido_id);

-- La entrega mayorista baja stock del depósito, como una venta (S8); una
-- devolución que vuelve a entrar a stock reusa `devolucion` (ya reservado
-- desde S3, nunca usado hasta ahora).
alter table movimientos_stock drop constraint if exists movimientos_stock_tipo_check;
alter table movimientos_stock add constraint movimientos_stock_tipo_check check (
  tipo in (
    'ingreso_compra', 'venta', 'venta_mayorista', 'transferencia_salida',
    'transferencia_entrada', 'merma', 'devolucion', 'ajuste_conteo', 'ajuste_manual'
  )
);

-- Fase 3 · S9 — Cuentas corrientes y Caja Central ----------------------------

-- cuentas_corrientes_proveedores ya existe desde S3 con tipo in ('deuda',
-- 'pago', 'ajuste'): 'pago' quedó reservado sin usar hasta ahora — esta
-- sesión es la primera en insertarlo (Cajero registra un pago contra una
-- deuda existente, ver POST /api/cuentas-corrientes/proveedores/pago).

-- Deuda (y cobro) de cada cliente mayorista. Nace al entregar un pedido
-- mayorista (S8, PUT /api/pedidos-mayoristas/:id/entregar): vencimiento =
-- fecha_entrega + clientes_mayoristas_datos.plazo_dias (30 si la institución
-- no tiene esa fila cargada). Mismo shape que cuentas_corrientes_proveedores:
-- un `cobro` la reduce, un `ajuste` la corrige, nunca se borra.
create table if not exists cuentas_corrientes_clientes (
  id serial primary key,
  cliente_id integer not null references clientes(id),
  tipo text not null check (tipo in ('deuda', 'cobro', 'ajuste')),
  importe numeric(12, 2) not null,
  referencia_tipo text not null,
  referencia_id integer not null,
  fecha date not null default current_date,
  vencimiento date,
  anulado boolean not null default false,
  anulado_por integer references usuarios(id),
  anulado_en timestamptz,
  motivo_anulacion text,
  creado_por integer references usuarios(id),
  creado_en timestamptz not null default now()
);

create index if not exists idx_cuentas_corrientes_clientes_cliente
  on cuentas_corrientes_clientes (cliente_id);

-- Caja Central: todo lo que el Cajero carga a mano (cobros, pagos, gastos,
-- retiros del dueño) más lo que otras rutas generan al mismo tiempo que su
-- propia fila (un gasto de R5 ahora también deja un renglón acá). `categoria`
-- une las de `gastos` (R5: alquiler/sueldos/servicios/combustible/flete/
-- mantenimiento/otro) con las propias de caja (venta/cobro_cliente/
-- pago_proveedor/retiro_dueno); 'venta' queda reservada, ninguna ruta la
-- genera todavía (ver docs/handoff/S9.md § decisiones). El comprobante (si lo
-- hay) vive en `adjuntos`, mismo criterio que toda foto de Fase 1 — nunca una
-- URL directa.
create table if not exists caja_movimientos (
  id serial primary key,
  -- Null = caja central sin una sucursal puntual (mismo criterio que
  -- gastos.sucursal_id); las cargas del Cajero en /caja siempre son así.
  sucursal_id integer references sucursales(id),
  tipo text not null check (tipo in ('ingreso', 'egreso')),
  categoria text not null check (
    categoria in (
      'venta', 'cobro_cliente', 'pago_proveedor', 'alquiler', 'sueldos',
      'servicios', 'combustible', 'flete', 'mantenimiento', 'retiro_dueno', 'otro'
    )
  ),
  medio text check (medio in ('efectivo', 'transferencia', 'tarjeta', 'qr')),
  importe numeric(12, 2) not null check (importe > 0),
  -- De dónde sale (p. ej. 'gasto' + id, 'cuenta_corriente_proveedor' + id del
  -- pago). Null en un retiro del dueño, que no tiene una fila "padre" propia.
  referencia_tipo text,
  referencia_id integer,
  comprobante_adjunto_id integer references adjuntos(id),
  usuario_id integer not null references usuarios(id),
  fecha_hora timestamptz not null default now(),
  anulado boolean not null default false,
  anulado_por integer references usuarios(id),
  anulado_en timestamptz,
  motivo_anulacion text
);

create index if not exists idx_caja_movimientos_fecha on caja_movimientos (fecha_hora);
create index if not exists idx_caja_movimientos_categoria on caja_movimientos (categoria);
create index if not exists idx_caja_movimientos_referencia
  on caja_movimientos (referencia_tipo, referencia_id);

-- Fase 5 · C1 — Puesto de Caja General -----------------------------------

-- Corrección de un cierre de caja (decisión #11 del RESUMEN-COMPLETO): un
-- cierre `encargada` que el Cajero marcó "observado" se puede volver a cerrar
-- (nuevo conteo de la encargada), pero nunca se edita ni se borra el cierre
-- original — queda como historial. `vigente` marca cuál es el cierre "de
-- hoy" para esa sucursal/fecha/nivel/usuario (el único que cuenta para
-- Central y para el listado de oversight); al corregir, el anterior pasa a
-- `vigente = false` (un UPDATE de esta sola columna, nunca de los números) y
-- el nuevo apunta a él con `corrige_a_id`. Fuera del caso de corrección,
-- `vigente` queda siempre `true` (vendedora/cajero, y `encargada` sin
-- observación), igual que antes de esta sesión.
alter table cierres_caja add column if not exists vigente boolean not null default true;
alter table cierres_caja add column if not exists corrige_a_id integer references cierres_caja(id);

-- El unique original (sucursal_id, fecha, nivel, usuario_id) impedía
-- cualquier segunda fila el mismo día — hacía falta para "un cierre por
-- persona/sucursal/día", pero ahora una corrección es justamente una segunda
-- fila del mismo día. Se reemplaza por un índice único parcial: la unicidad
-- sigue valiendo entre los cierres vigentes, no contra el historial.
alter table cierres_caja drop constraint if exists cierres_caja_sucursal_id_fecha_nivel_usuario_id_key;
create unique index if not exists idx_cierres_caja_vigente_unico
  on cierres_caja (sucursal_id, fecha, nivel, usuario_id) where vigente;

-- El control del Cajero sobre cada rendición (cierre `encargada`) de una
-- sucursal: "Marcar revisado" u "Observar" (con nota obligatoria), con quién
-- y cuándo. Es un log, no un estado editable: nunca se actualiza ni se
-- borra una fila, cada acción es una fila nueva. El estado que se muestra en
-- pantalla ("cerrado" / "revisado" / "observado") sale de la última fila de
-- acá para ese cierre (sin ninguna, "cerrado" a secas).
create table if not exists revisiones_caja (
  id serial primary key,
  cierre_id integer not null references cierres_caja(id),
  estado text not null check (estado in ('revisado', 'observado')),
  nota text,
  revisado_por integer not null references usuarios(id),
  fecha_hora timestamptz not null default now(),
  check (estado <> 'observado' or nota is not null)
);

create index if not exists idx_revisiones_caja_cierre on revisiones_caja (cierre_id);

-- Configuración general del sistema, clave/valor (texto siempre; cada
-- lector convierte). Arranca con el umbral de diferencia de caja que dispara
-- la alerta en `/caja` (paquete: "default $5.000"); C2 (Tablero TV) va a
-- sumar acá el token de solo lectura de `/tv` sin agregar una tabla nueva.
create table if not exists configuracion (
  clave text primary key,
  valor text not null,
  actualizado_por integer references usuarios(id),
  actualizado_en timestamptz not null default now()
);

insert into configuracion (clave, valor)
values ('umbral_diferencia_caja', '5000')
on conflict (clave) do nothing;

-- Fase 5 · F3 — Correcciones de plata y datos --------------------------------

-- [#24] ventas_renglones ahora guarda el costo vigente al momento de la
-- venta (precio_costo / factor_conversion del producto en ese instante), no
-- el de hoy: así el margen real (S11, GET /api/reportes/margen-productos) y
-- el margen bruto de /tv (panel 6) quedan calculados con el costo histórico
-- real, y una suba de costo posterior no reescribe el margen de ventas ya
-- hechas. Las ventas cargadas ANTES de esta columna no tienen forma de
-- reconstruir el costo real de ese día pasado (nunca se guardó): quedan con
-- el costo de HOY como aproximación y costo_estimado = true, para que quede
-- visible que ese número es una estimación, no el dato histórico real.
alter table ventas_renglones add column if not exists costo_unitario numeric(12, 2);
alter table ventas_renglones add column if not exists costo_estimado boolean not null default false;

update ventas_renglones vr
set costo_unitario = round(p.precio_costo / nullif(p.factor_conversion, 0), 4),
    costo_estimado = true
from productos p
where p.id = vr.producto_id and vr.costo_unitario is null;

-- [#21] Ajuste de cuenta corriente (cliente mayorista o proveedor): además
-- de importe/tipo='ajuste' (ya contemplado desde S3/S9), hace falta guardar
-- el motivo del ajuste en sí (no el de una eventual anulación, que ya tiene
-- su propia columna motivo_anulacion) — "municipalidad me hizo una nota de
-- crédito", "faltante de caja de tal fecha", etc. Nullable: las filas de
-- tipo deuda/pago/cobro no lo usan.
alter table cuentas_corrientes_proveedores add column if not exists motivo text;
alter table cuentas_corrientes_clientes add column if not exists motivo text;

-- [#34] Anular una lista de compra `armada` (nunca se llegó a enviar) o
-- cerrar a mano una `en_curso` (el camionero la tenía pero Admin la da de
-- baja sin que se convierta en compra): nunca se borra, motivo obligatorio.
-- El camionero deja de verla en su checklist (GET /pendientes filtra
-- "not anulada") pero la fila entera queda como estaba, con su historial.
alter table listas_compra add column if not exists anulada boolean not null default false;
alter table listas_compra add column if not exists motivo_anulacion text;
alter table listas_compra add column if not exists anulada_por integer references usuarios(id);
alter table listas_compra add column if not exists anulada_en timestamptz;

-- [#27] Umbral de antigüedad (días) para la alerta de "cobro vencido" del
-- Tablero General (S11): mismo patrón clave/valor que umbral_diferencia_caja
-- (C1), editable desde la misma pantalla de Configuración (C2).
insert into configuracion (clave, valor)
values ('umbral_dias_antiguedad', '7')
on conflict (clave) do nothing;

-- Fase 5 · F4 — Correcciones de uso -------------------------------------------

-- [#5] Historial de la Lista de precios generada (R4): "Guardar en
-- historial" deja una fila con el PDF y la imagen ya generados (bytes tal
-- cual, para poder volver a bajar una lista anterior sin rearmarla).
-- `productos_json` guarda qué productos entraron (id + nombre), solo de
-- referencia — los precios de ese día ya quedan fijos adentro del PDF/imagen,
-- no se recalculan al mirar el historial.
create table if not exists listas_precios (
  id serial primary key,
  fecha date not null,
  generada_por integer not null references usuarios(id),
  productos_json jsonb not null,
  pdf bytea not null,
  imagen bytea not null,
  creado_en timestamptz not null default now()
);

create index if not exists idx_listas_precios_fecha on listas_precios (fecha desc, id desc);

-- Fase 6 · SEC1 — Seguridad antes de la muestra -------------------------------

-- [#3] Invalidar tokens viejos al cambiar la contraseña: el JWT lleva un
-- claim `tv` (token_version) copiado de esta columna en el momento de
-- loguearse; `requiereRol` la vuelve a leer en cada pedido y si no coincide
-- responde 401 (mismo criterio que un token vencido). `PUT /api/usuarios/me/
-- password` y `PUT /api/usuarios/:id` (reset de Dueño/Admin) la incrementan
-- en 1 al cambiar la contraseña — así una sesión abierta en otro dispositivo
-- con la contraseña vieja deja de servir al toque, sin esperar a que venza.
alter table usuarios add column if not exists token_version integer not null default 0;

-- [#5] Auditoría de accesos: cada login (OK o rechazado), cada cambio de
-- contraseña y cada anulación (venta/compra/cierre/pedido) deja una fila acá.
-- Nunca se edita ni se borra — es un log de hechos, no un estado. `usuario_id`
-- puede ser null en un login fallido con un email que no existe en la base
-- (no hay a quién referenciar, pero el intento igual queda registrado con el
-- email tal cual se escribió). Pantalla: Tablero → Sistema → Accesos
-- (Dueño/Admin, últimos 30 días — `GET /api/auditoria`).
create table if not exists auditoria_accesos (
  id bigserial primary key,
  tipo text not null check (tipo in ('login_ok', 'login_fail', 'cambio_password', 'anulacion')),
  usuario_id integer references usuarios(id),
  email text,
  rol text,
  ip text,
  entidad text,
  entidad_id integer,
  detalle text,
  creado_en timestamptz not null default now()
);

create index if not exists idx_auditoria_accesos_creado_en on auditoria_accesos (creado_en desc);

-- Fase 7 · V1 — Vendedor Mayorista con precio libre --------------------------

-- Rol nuevo `mayorista`: vende con precio editable (S6 lo hace fijo al de
-- lista). Suelo claro y botones XL, igual que Vendedora — ver docs/marca.md.
-- F7 (retoque a esta sección, sin cambiar su historia): `not valid` evita que
-- este ALTER escanee y valide la tabla contra ESTE check angosto (sin `tv`)
-- en un servidor que ya corrió la migración de F7 más abajo, que agrega el
-- rol `tv` — sin esto, correr `npm run db:schema` una segunda vez en ese
-- servidor rompía acá contra las filas `rol = 'tv'` que ya existían, antes
-- de llegar siquiera a la sección de F7 que vuelve a reemplazar este
-- constraint por el definitivo. No cambia qué queda validado al final.
alter table usuarios drop constraint if exists usuarios_rol_check;
alter table usuarios add constraint usuarios_rol_check check (
  rol in ('dueno', 'admin', 'cajero', 'encargada', 'vendedora', 'repartidor', 'camionero', 'mayorista')
) not valid;

-- `costo_unitario` ya existe desde F3 (queda como no-op acá). Lo nuevo:
-- `precio_lista` (el precio de lista vigente al momento de vender, para poder
-- mostrar la diferencia después sin ir a buscarlo al maestro) y el motivo
-- obligatorio cuando el precio aplicado difiere del de lista.
alter table ventas_renglones add column if not exists precio_lista numeric(12, 2);
alter table ventas_renglones add column if not exists costo_unitario numeric(12, 2);
alter table ventas_renglones add column if not exists motivo_precio text;
alter table ventas_renglones drop constraint if exists ventas_renglones_motivo_precio_check;
alter table ventas_renglones add constraint ventas_renglones_motivo_precio_check check (
  motivo_precio is null or motivo_precio in ('se_pasa', 'volumen_mayorista', 'otro')
);
alter table ventas_renglones add column if not exists motivo_texto text;

-- Cada venta con precio por debajo del costo también queda en la auditoría
-- de SEC1, como evento `venta_bajo_costo` (usuario, IP y monto).
alter table auditoria_accesos drop constraint if exists auditoria_accesos_tipo_check;
alter table auditoria_accesos add constraint auditoria_accesos_tipo_check check (
  tipo in ('login_ok', 'login_fail', 'cambio_password', 'anulacion', 'venta_bajo_costo')
);

-- Fase 7 · F7 — Retoques antes de la muestra ---------------------------------

-- (1) El mayorista deja de ser un rol y pasa a ser un permiso del usuario: en
-- la vida real lo tiene el dueño, el administrador o alguien de Casa
-- Central — gente que ya tiene otro puesto, no un puesto en sí mismo. La
-- lógica de precio libre de V1 no se reescribe: pasa a depender de este
-- permiso en vez de depender de `usuario.rol`.
alter table usuarios add column if not exists puede_vender_mayorista boolean not null default false;
alter table usuarios add column if not exists paneles_venta text not null default 'minorista';
alter table usuarios drop constraint if exists usuarios_paneles_venta_check;
alter table usuarios add constraint usuarios_paneles_venta_check check (
  paneles_venta in ('minorista', 'mayorista', 'ambos')
);

-- Migración de datos existentes ANTES de endurecer el check de rol: nadie
-- pierde acceso al pasar de acá. `mayorista@ejemplo.test` (o cualquier fila
-- real que haya quedado con rol `mayorista`) pasa a `vendedora` con el
-- permiso prendido y los dos paneles; `tv@ejemplo.test` deja de tener
-- permisos de dueño y pasa al rol de solo lectura `tv` (punto 3).
update usuarios
   set rol = 'vendedora', puede_vender_mayorista = true, paneles_venta = 'ambos'
 where rol = 'mayorista';

-- El rol `mayorista` se retira; se agrega `tv`, de solo lectura (sin menú,
-- sin plata, sin costos — solo GET /api/tv/resumen). Este ALTER tiene que
-- correr ANTES de la migración de `tv@ejemplo.test` de abajo: el UPDATE
-- que le pone `rol = 'tv'` viola el check `usuarios_rol_check` si todavía
-- está vigente la versión angosta (sin `tv`) agregada más arriba en V1.
alter table usuarios drop constraint if exists usuarios_rol_check;
alter table usuarios add constraint usuarios_rol_check check (
  rol in ('dueno', 'admin', 'cajero', 'encargada', 'vendedora', 'repartidor', 'camionero', 'tv')
);

update usuarios
   set rol = 'tv'
 where email = 'tv@ejemplo.test' and rol = 'dueno';

-- [#11] Endurecimiento para Supabase: el esquema `public` no se expone nunca
-- vía la Data API de Supabase (PostgREST) — ver docs/seguridad.md. Esto es
-- una segunda barrera por si alguna vez se activara sin querer: se activa
-- Row Level Security en toda tabla de `public` (el usuario dueño de las
-- tablas — el de DATABASE_URL, quien corrió `npm run db:schema` — sigue
-- teniendo acceso completo, porque Postgres hace que el dueño de una tabla
-- salga de RLS por default salvo que se pida `FORCE ROW LEVEL SECURITY`, que
-- acá no se pide) y se le revocan todos los privilegios a los roles propios
-- de Supabase `anon`/`authenticated` (la API de este sistema no los usa
-- nunca: entra siempre por Express con su propio JWT, nunca por PostgREST).
-- Los `if exists` hacen que esto no rompa nada corriendo contra un Postgres
-- local o un servidor propio, donde esos roles no existen.
do $$
declare
  fila record;
begin
  for fila in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', fila.tablename);
  end loop;
end $$;

do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on all tables in schema public from anon';
    execute 'alter default privileges in schema public revoke all on tables from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on all tables in schema public from authenticated';
    execute 'alter default privileges in schema public revoke all on tables from authenticated';
  end if;
end $$;
