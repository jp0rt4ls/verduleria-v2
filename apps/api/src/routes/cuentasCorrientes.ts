import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';
import { idCentral, registrarCajaMovimiento } from '../caja';

const router = Router();

// Lectura (saldos, antigüedad, calendario de vencimientos): Cajero, Dueño,
// Admin. Cargar un cobro/pago: los mismos tres (docs/negocio.md § Cajero:
// "carga cobros de concesiones..., pagos a proveedores"; Dueño/Admin pueden
// todo lo que puede el Cajero, mismo criterio que F1). Anular un cobro/pago
// ya cargado: solo Dueño/Admin, misma autoridad que anular una compra o un
// pedido mayorista.
const ROLES_LECTURA = ['dueno', 'admin', 'cajero'] as const;
const ROLES_CARGA = ['dueno', 'admin', 'cajero'] as const;
const ROLES_ANULAR = ['dueno', 'admin'] as const;

const MEDIOS = ['efectivo', 'transferencia', 'tarjeta', 'qr'] as const;

const pagoSchema = z.object({
  importe: z.number().positive('El importe tiene que ser mayor a cero'),
  medio: z.enum(MEDIOS, { errorMap: () => ({ message: 'Medio de pago inválido' }) }),
});

const anularSchema = z.object({
  motivo: z.string().trim().min(1, 'El motivo es obligatorio'),
});

// F3 [#21]: ajuste de cuenta corriente — a diferencia de un pago/cobro, el
// importe puede ser + o − (una nota de crédito del puesto sube o baja la
// deuda; una diferencia a favor del cliente hace lo mismo del otro lado) y
// no está atado a ningún movimiento de caja (no necesariamente hay plata de
// por medio: puede ser una corrección contable). Motivo siempre obligatorio.
const ajusteSchema = z.object({
  importe: z.number().refine((v) => v !== 0, 'El importe no puede ser cero'),
  motivo: z.string().trim().min(1, 'El motivo es obligatorio'),
});

interface MovCC {
  tipo: string;
  importe: string;
  fecha: string;
  vencimiento: string | null;
}

// Saldo + antigüedad de una cuenta corriente (proveedor o cliente), a partir
// de sus movimientos no anulados. `tipoReduccion` es 'pago' (proveedores) o
// 'cobro' (clientes); 'ajuste' suma al saldo tal cual se cargó (con su
// signo) pero no participa del FIFO de abajo — caso raro, sin uso todavía.
// La antigüedad no reparte cada cobro/pago contra una deuda puntual (no hay
// esa asignación en el modelo): asume FIFO — el cobro más viejo cancela la
// deuda más vieja — y calcula los días vencidos sobre la deuda más antigua
// que todavía queda con saldo pendiente. Si no hay saldo, no hay antigüedad.
function calcularSaldoYAntiguedad(movs: MovCC[], tipoReduccion: 'pago' | 'cobro') {
  let saldo = 0;
  for (const m of movs) {
    const importe = Number(m.importe);
    saldo += m.tipo === tipoReduccion ? -importe : importe;
  }
  if (saldo <= 0) {
    return { saldo, vencimiento_pendiente: null as string | null, dias_atraso: null as number | null, bucket: null as string | null };
  }

  const deudas = [...movs.filter((m) => m.tipo === 'deuda')].sort((a, b) => {
    const va = a.vencimiento ?? a.fecha;
    const vb = b.vencimiento ?? b.fecha;
    return va < vb ? -1 : va > vb ? 1 : 0;
  });
  let reducciones = movs.filter((m) => m.tipo === tipoReduccion).reduce((acc, m) => acc + Number(m.importe), 0);

  let referencia: string | null = null;
  for (const d of deudas) {
    const importe = Number(d.importe);
    if (reducciones >= importe) {
      reducciones -= importe;
      continue;
    }
    referencia = d.vencimiento ?? d.fecha;
    break;
  }
  if (!referencia) {
    return { saldo, vencimiento_pendiente: null as string | null, dias_atraso: null as number | null, bucket: null as string | null };
  }

  const hoyIso = new Date().toISOString().slice(0, 10);
  const diasAtraso = Math.round((Date.parse(hoyIso) - Date.parse(referencia.slice(0, 10))) / 86400000);
  let bucket: string;
  if (diasAtraso <= 0) bucket = 'al_dia';
  else if (diasAtraso <= 30) bucket = '0-30';
  else if (diasAtraso <= 60) bucket = '30-60';
  else bucket = '+60';

  return { saldo, vencimiento_pendiente: referencia, dias_atraso: diasAtraso, bucket };
}

// GET /api/cuentas-corrientes/proveedores — saldo, vencimiento pendiente
// (FIFO) y antigüedad por proveedor.
router.get('/proveedores', requiereRol(...ROLES_LECTURA), async (_req, res) => {
  try {
    const { rows: proveedores } = await pool.query<{ id: number; nombre: string; mercado: string }>(
      'select id, nombre, mercado from proveedores order by nombre'
    );
    const { rows: movimientos } = await pool.query<MovCC & { proveedor_id: number }>(
      `select proveedor_id, tipo, importe, fecha::text, vencimiento::text as vencimiento
       from cuentas_corrientes_proveedores
       where not anulado
       order by proveedor_id`
    );
    const porProveedor = new Map<number, MovCC[]>();
    for (const m of movimientos) {
      if (!porProveedor.has(m.proveedor_id)) porProveedor.set(m.proveedor_id, []);
      porProveedor.get(m.proveedor_id)!.push(m);
    }
    res.json(
      proveedores.map((p) => ({
        proveedor_id: p.id,
        proveedor_nombre: p.nombre,
        mercado: p.mercado,
        ...calcularSaldoYAntiguedad(porProveedor.get(p.id) ?? [], 'pago'),
      }))
    );
  } catch (err) {
    console.error('Error leyendo cuentas corrientes de proveedores:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/cuentas-corrientes/clientes — lo mismo, para instituciones
// mayoristas (S8): saldo, vencimiento pendiente y antigüedad (0-30/30-60/+60
// del paquete). Solo clientes activos, tipo mayorista.
router.get('/clientes', requiereRol(...ROLES_LECTURA), async (_req, res) => {
  try {
    const { rows: clientes } = await pool.query<{
      id: number;
      nombre: string;
      telefono: string | null;
      categoria: string | null;
      plazo_dias: number | null;
    }>(
      `select c.id, c.nombre, c.telefono, d.categoria, d.plazo_dias
       from clientes c
       left join clientes_mayoristas_datos d on d.cliente_id = c.id
       where c.tipo = 'mayorista' and c.activo
       order by c.nombre`
    );
    const { rows: movimientos } = await pool.query<MovCC & { cliente_id: number }>(
      `select cliente_id, tipo, importe, fecha::text, vencimiento::text as vencimiento
       from cuentas_corrientes_clientes
       where not anulado
       order by cliente_id`
    );
    const porCliente = new Map<number, MovCC[]>();
    for (const m of movimientos) {
      if (!porCliente.has(m.cliente_id)) porCliente.set(m.cliente_id, []);
      porCliente.get(m.cliente_id)!.push(m);
    }
    res.json(
      clientes.map((c) => ({
        cliente_id: c.id,
        cliente_nombre: c.nombre,
        telefono: c.telefono,
        categoria: c.categoria,
        plazo_dias: c.plazo_dias,
        ...calcularSaldoYAntiguedad(porCliente.get(c.id) ?? [], 'cobro'),
      }))
    );
  } catch (err) {
    console.error('Error leyendo cuentas corrientes de clientes:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/cuentas-corrientes/proveedores/:id/pago — Cajero (o Dueño/Admin)
// registra un pago contra la deuda existente. Nunca se paga sin deuda
// cargada (VERIFICACIÓN del paquete) ni más de lo que se debe.
router.post('/proveedores/:id/pago', requiereRol(...ROLES_CARGA), async (req, res) => {
  const proveedorId = Number(req.params.id);
  if (!Number.isInteger(proveedorId)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = pagoSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const proveedorRes = await client.query<{ id: number }>('select id from proveedores where id = $1 for update', [
      proveedorId,
    ]);
    if (!proveedorRes.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Proveedor no encontrado' });
    }

    const saldoRes = await client.query<{ saldo: string }>(
      `select coalesce(sum(case when tipo = 'pago' then -importe else importe end), 0) as saldo
       from cuentas_corrientes_proveedores where proveedor_id = $1 and not anulado`,
      [proveedorId]
    );
    const saldo = Number(saldoRes.rows[0].saldo);
    if (saldo <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Este proveedor no tiene ninguna deuda cargada' });
    }
    if (d.importe > saldo) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `El pago no puede ser mayor a la deuda ($ ${saldo})` });
    }

    // Un pago no viene de una compra puntual (es contra el saldo agregado):
    // se referencia a sí mismo, mismo criterio que ajuste_manual en
    // movimientos_stock (F1) — se reserva el id antes de insertar.
    const idRes = await client.query<{ nextval: string }>(
      `select nextval(pg_get_serial_sequence('cuentas_corrientes_proveedores', 'id')) as nextval`
    );
    const pagoId = Number(idRes.rows[0].nextval);
    await client.query(
      `insert into cuentas_corrientes_proveedores
         (id, proveedor_id, tipo, importe, referencia_tipo, referencia_id, creado_por)
       values ($1, $2, 'pago', $3, 'pago_manual', $1, $4)`,
      [pagoId, proveedorId, d.importe, usuarioId]
    );

    const centralId = await idCentral(client);
    await registrarCajaMovimiento(
      {
        sucursal_id: centralId,
        tipo: 'egreso',
        categoria: 'pago_proveedor',
        medio: d.medio,
        importe: d.importe,
        referencia_tipo: 'cuenta_corriente_proveedor',
        referencia_id: pagoId,
        usuario_id: usuarioId,
      },
      client
    );

    await client.query('COMMIT');
    res.status(201).json({ id: pagoId, proveedor_id: proveedorId, importe: d.importe, saldo_restante: saldo - d.importe });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error registrando pago a proveedor:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// POST /api/cuentas-corrientes/proveedores/pagos/:id/anular — Dueño/Admin,
// motivo obligatorio. Nunca se borra: se marca anulado, y su renglón de caja
// (si lo tiene) también.
router.post('/proveedores/pagos/:id/anular', requiereRol(...ROLES_ANULAR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = anularSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const usuarioId = req.usuario!.id;
  try {
    const pagoRes = await pool.query(
      `select id, anulado from cuentas_corrientes_proveedores where id = $1 and tipo = 'pago'`,
      [id]
    );
    if (!pagoRes.rows[0]) {
      return res.status(404).json({ error: 'Pago no encontrado' });
    }
    if (pagoRes.rows[0].anulado) {
      return res.status(400).json({ error: 'Este pago ya está anulado' });
    }
    await pool.query(
      `update cuentas_corrientes_proveedores
       set anulado = true, anulado_por = $1, anulado_en = now(), motivo_anulacion = $2
       where id = $3`,
      [usuarioId, parsed.data.motivo, id]
    );
    await pool.query(
      `update caja_movimientos
       set anulado = true, anulado_por = $1, anulado_en = now(), motivo_anulacion = $2
       where referencia_tipo = 'cuenta_corriente_proveedor' and referencia_id = $3 and not anulado`,
      [usuarioId, parsed.data.motivo, id]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('Error anulando pago a proveedor:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/cuentas-corrientes/clientes/:id/cobro — mismo criterio que el
// pago a proveedor, para una institución mayorista.
router.post('/clientes/:id/cobro', requiereRol(...ROLES_CARGA), async (req, res) => {
  const clienteId = Number(req.params.id);
  if (!Number.isInteger(clienteId)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = pagoSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const clienteRes = await client.query<{ id: number; tipo: string }>(
      'select id, tipo from clientes where id = $1 for update',
      [clienteId]
    );
    if (!clienteRes.rows[0] || clienteRes.rows[0].tipo !== 'mayorista') {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Institución no encontrada' });
    }

    const saldoRes = await client.query<{ saldo: string }>(
      `select coalesce(sum(case when tipo = 'cobro' then -importe else importe end), 0) as saldo
       from cuentas_corrientes_clientes where cliente_id = $1 and not anulado`,
      [clienteId]
    );
    const saldo = Number(saldoRes.rows[0].saldo);
    if (saldo <= 0) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Esta institución no tiene ninguna deuda cargada' });
    }
    if (d.importe > saldo) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `El cobro no puede ser mayor a la deuda ($ ${saldo})` });
    }

    const idRes = await client.query<{ nextval: string }>(
      `select nextval(pg_get_serial_sequence('cuentas_corrientes_clientes', 'id')) as nextval`
    );
    const cobroId = Number(idRes.rows[0].nextval);
    await client.query(
      `insert into cuentas_corrientes_clientes
         (id, cliente_id, tipo, importe, referencia_tipo, referencia_id, creado_por)
       values ($1, $2, 'cobro', $3, 'cobro_manual', $1, $4)`,
      [cobroId, clienteId, d.importe, usuarioId]
    );

    const centralId = await idCentral(client);
    await registrarCajaMovimiento(
      {
        sucursal_id: centralId,
        tipo: 'ingreso',
        categoria: 'cobro_cliente',
        medio: d.medio,
        importe: d.importe,
        referencia_tipo: 'cuenta_corriente_cliente',
        referencia_id: cobroId,
        usuario_id: usuarioId,
      },
      client
    );

    await client.query('COMMIT');
    res.status(201).json({ id: cobroId, cliente_id: clienteId, importe: d.importe, saldo_restante: saldo - d.importe });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error registrando cobro a cliente:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// F3 [#21] — Ajuste de cuenta corriente -------------------------------------

// POST /api/cuentas-corrientes/proveedores/:id/ajuste — Cajero/Dueño/Admin:
// corrección manual de la cuenta corriente de un proveedor, + o −, con
// motivo obligatorio (a diferencia de un pago, no exige que haya deuda
// cargada: un ajuste puede ser el que la crea, p. ej. una diferencia
// detectada después de una compra ya vieja).
router.post('/proveedores/:id/ajuste', requiereRol(...ROLES_CARGA), async (req, res) => {
  const proveedorId = Number(req.params.id);
  if (!Number.isInteger(proveedorId)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = ajusteSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  try {
    const proveedorRes = await pool.query<{ id: number }>('select id from proveedores where id = $1', [
      proveedorId,
    ]);
    if (!proveedorRes.rows[0]) {
      return res.status(404).json({ error: 'Proveedor no encontrado' });
    }

    const idRes = await pool.query<{ nextval: string }>(
      `select nextval(pg_get_serial_sequence('cuentas_corrientes_proveedores', 'id')) as nextval`
    );
    const ajusteId = Number(idRes.rows[0].nextval);
    await pool.query(
      `insert into cuentas_corrientes_proveedores
         (id, proveedor_id, tipo, importe, referencia_tipo, referencia_id, motivo, creado_por)
       values ($1, $2, 'ajuste', $3, 'ajuste_manual', $1, $4, $5)`,
      [ajusteId, proveedorId, d.importe, d.motivo, usuarioId]
    );
    res.status(201).json({ id: ajusteId, proveedor_id: proveedorId, importe: d.importe, motivo: d.motivo });
  } catch (err) {
    console.error('Error registrando ajuste a proveedor:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/cuentas-corrientes/proveedores/ajustes/:id/anular — Dueño/Admin.
router.post('/proveedores/ajustes/:id/anular', requiereRol(...ROLES_ANULAR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = anularSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const usuarioId = req.usuario!.id;
  try {
    const ajusteRes = await pool.query(
      `select id, anulado from cuentas_corrientes_proveedores where id = $1 and tipo = 'ajuste'`,
      [id]
    );
    if (!ajusteRes.rows[0]) {
      return res.status(404).json({ error: 'Ajuste no encontrado' });
    }
    if (ajusteRes.rows[0].anulado) {
      return res.status(400).json({ error: 'Este ajuste ya está anulado' });
    }
    await pool.query(
      `update cuentas_corrientes_proveedores
       set anulado = true, anulado_por = $1, anulado_en = now(), motivo_anulacion = $2
       where id = $3`,
      [usuarioId, parsed.data.motivo, id]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('Error anulando ajuste a proveedor:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/cuentas-corrientes/clientes/:id/ajuste — mismo criterio, para una
// institución mayorista.
router.post('/clientes/:id/ajuste', requiereRol(...ROLES_CARGA), async (req, res) => {
  const clienteId = Number(req.params.id);
  if (!Number.isInteger(clienteId)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = ajusteSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  try {
    const clienteRes = await pool.query<{ id: number; tipo: string }>(
      'select id, tipo from clientes where id = $1',
      [clienteId]
    );
    if (!clienteRes.rows[0] || clienteRes.rows[0].tipo !== 'mayorista') {
      return res.status(404).json({ error: 'Institución no encontrada' });
    }

    const idRes = await pool.query<{ nextval: string }>(
      `select nextval(pg_get_serial_sequence('cuentas_corrientes_clientes', 'id')) as nextval`
    );
    const ajusteId = Number(idRes.rows[0].nextval);
    await pool.query(
      `insert into cuentas_corrientes_clientes
         (id, cliente_id, tipo, importe, referencia_tipo, referencia_id, motivo, creado_por)
       values ($1, $2, 'ajuste', $3, 'ajuste_manual', $1, $4, $5)`,
      [ajusteId, clienteId, d.importe, d.motivo, usuarioId]
    );
    res.status(201).json({ id: ajusteId, cliente_id: clienteId, importe: d.importe, motivo: d.motivo });
  } catch (err) {
    console.error('Error registrando ajuste a cliente:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/cuentas-corrientes/clientes/ajustes/:id/anular — Dueño/Admin.
router.post('/clientes/ajustes/:id/anular', requiereRol(...ROLES_ANULAR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = anularSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const usuarioId = req.usuario!.id;
  try {
    const ajusteRes = await pool.query(
      `select id, anulado from cuentas_corrientes_clientes where id = $1 and tipo = 'ajuste'`,
      [id]
    );
    if (!ajusteRes.rows[0]) {
      return res.status(404).json({ error: 'Ajuste no encontrado' });
    }
    if (ajusteRes.rows[0].anulado) {
      return res.status(400).json({ error: 'Este ajuste ya está anulado' });
    }
    await pool.query(
      `update cuentas_corrientes_clientes
       set anulado = true, anulado_por = $1, anulado_en = now(), motivo_anulacion = $2
       where id = $3`,
      [usuarioId, parsed.data.motivo, id]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('Error anulando ajuste a cliente:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/cuentas-corrientes/proveedores/:id/movimientos — historial
// completo (deuda/pago/ajuste, anulados incluidos) de un proveedor, para que
// el ajuste "aparezca en el historial con etiqueta Ajuste" como pide el
// paquete.
router.get('/proveedores/:id/movimientos', requiereRol(...ROLES_LECTURA), async (req, res) => {
  const proveedorId = Number(req.params.id);
  if (!Number.isInteger(proveedorId)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  try {
    const { rows } = await pool.query(
      `select cc.id, cc.tipo, cc.importe, cc.fecha, cc.vencimiento, cc.motivo,
              cc.anulado, cc.motivo_anulacion, cc.creado_en, u.nombre as creado_por_nombre
       from cuentas_corrientes_proveedores cc
       left join usuarios u on u.id = cc.creado_por
       where cc.proveedor_id = $1
       order by cc.creado_en desc`,
      [proveedorId]
    );
    res.json(rows);
  } catch (err) {
    console.error('Error leyendo el historial del proveedor:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/cuentas-corrientes/clientes/:id/movimientos — mismo criterio, para
// una institución.
router.get('/clientes/:id/movimientos', requiereRol(...ROLES_LECTURA), async (req, res) => {
  const clienteId = Number(req.params.id);
  if (!Number.isInteger(clienteId)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  try {
    const { rows } = await pool.query(
      `select cc.id, cc.tipo, cc.importe, cc.fecha, cc.vencimiento, cc.motivo,
              cc.anulado, cc.motivo_anulacion, cc.creado_en, u.nombre as creado_por_nombre
       from cuentas_corrientes_clientes cc
       left join usuarios u on u.id = cc.creado_por
       where cc.cliente_id = $1
       order by cc.creado_en desc`,
      [clienteId]
    );
    res.json(rows);
  } catch (err) {
    console.error('Error leyendo el historial de la institución:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/cuentas-corrientes/clientes/cobros/:id/anular — Dueño/Admin.
router.post('/clientes/cobros/:id/anular', requiereRol(...ROLES_ANULAR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = anularSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const usuarioId = req.usuario!.id;
  try {
    const cobroRes = await pool.query(
      `select id, anulado from cuentas_corrientes_clientes where id = $1 and tipo = 'cobro'`,
      [id]
    );
    if (!cobroRes.rows[0]) {
      return res.status(404).json({ error: 'Cobro no encontrado' });
    }
    if (cobroRes.rows[0].anulado) {
      return res.status(400).json({ error: 'Este cobro ya está anulado' });
    }
    await pool.query(
      `update cuentas_corrientes_clientes
       set anulado = true, anulado_por = $1, anulado_en = now(), motivo_anulacion = $2
       where id = $3`,
      [usuarioId, parsed.data.motivo, id]
    );
    await pool.query(
      `update caja_movimientos
       set anulado = true, anulado_por = $1, anulado_en = now(), motivo_anulacion = $2
       where referencia_tipo = 'cuenta_corriente_cliente' and referencia_id = $3 and not anulado`,
      [usuarioId, parsed.data.motivo, id]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('Error anulando cobro a cliente:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
