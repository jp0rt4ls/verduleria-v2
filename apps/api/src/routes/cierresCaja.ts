import { Router } from 'express';
import { z } from 'zod';
import { registrarAuditoriaGlobal } from '../auditoria';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

// Tres niveles, cada uno lo cierra quien corresponde (docs/negocio.md):
// Vendedora su caja del día; Encargada la sucursal, sumando los de sus
// vendedoras ya confirmados; Cajero el consolidado de Central, sumando los de
// Encargada de todas las sucursales del día ("la plata de cada sucursal
// vuelve a Casa Central", hoja 1 de directivas). Dueño/Admin solo leen, con
// el mismo criterio de todas las pantallas de oversight de este sistema.
// V1: quien tiene permiso mayorista también cierra caja a nivel "vendedora"
// — cae en el mismo balde que la Vendedora común (`nivel = 'vendedora'`,
// filtrado por `usuario_id`, no por rol), así que su propio cierre no se
// mezcla con el de nadie más aunque comparta sucursal (Casa Central) con
// otro usuario. F7 · Punto 1: el mayorista ya no es un rol aparte.
const ROLES_VENDEDORA = ['vendedora'] as const;
const ROLES_ENCARGADA = ['encargada'] as const;
const ROLES_CAJERO = ['cajero'] as const;
const ROLES_CONFIRMAR = ['encargada', 'dueno', 'admin'] as const;
const ROLES_LECTURA_GENERAL = ['dueno', 'admin', 'cajero'] as const;

const MEDIOS_PAGO = ['efectivo', 'transferencia', 'tarjeta', 'qr'] as const;
const CERO_POR_MEDIO: Record<string, number> = { efectivo: 0, transferencia: 0, tarjeta: 0, qr: 0 };

const fechaSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'La fecha tiene que ser AAAA-MM-DD')
  .optional();

const crearVendedoraSchema = z.object({
  contado_efectivo: z.number().min(0, 'El efectivo contado no puede ser negativo'),
  observaciones: z.string().trim().max(2000).optional(),
  fecha: fechaSchema,
});

const cerrarSucursalSchema = z.object({
  fecha: fechaSchema,
  observaciones: z.string().trim().max(2000).optional(),
});

const cerrarCentralSchema = z.object({
  contado_efectivo: z.number().min(0, 'El efectivo contado no puede ser negativo'),
  fecha: fechaSchema,
  observaciones: z.string().trim().max(2000).optional(),
});

interface CierreFila {
  id: number;
  sucursal_id: number;
  fecha: string;
  nivel: 'vendedora' | 'encargada' | 'cajero';
  usuario_id: number;
  esperado_efectivo: string;
  contado_efectivo: string;
  diferencia: string;
  esperado_por_medio: Record<string, string>;
  observaciones: string | null;
  confirmado_por: number | null;
  confirmado_en: string | null;
  creado_en: string;
  // C1 · corrección de un cierre observado.
  vigente: boolean;
  corrige_a_id: number | null;
}

// C1 · Puesto de Caja General ------------------------------------------------

const ROLES_REVISAR = ['cajero', 'dueno', 'admin'] as const;

const revisarSchema = z
  .object({
    estado: z.enum(['revisado', 'observado']),
    nota: z.string().trim().max(2000).optional(),
  })
  .refine((d) => d.estado !== 'observado' || (d.nota && d.nota.length > 0), {
    message: 'La nota es obligatoria para observar un cierre',
    path: ['nota'],
  });

interface RevisionFila {
  id: number;
  cierre_id: number;
  estado: 'revisado' | 'observado';
  nota: string | null;
  revisado_por: number;
  fecha_hora: string;
}

// Última revisión (revisado/observado) de un cierre, o null si el Cajero
// todavía no lo miró — el estado que se muestra en pantalla sale de acá, es
// un log de acciones, nunca una columna que se pisa.
async function ultimaRevision(cierreId: number) {
  const { rows } = await pool.query<RevisionFila & { revisado_por_nombre: string }>(
    `select r.*, u.nombre as revisado_por_nombre
     from revisiones_caja r join usuarios u on u.id = r.revisado_por
     where r.cierre_id = $1
     order by r.fecha_hora desc
     limit 1`,
    [cierreId]
  );
  return rows[0] ?? null;
}

function estadoDeRevision(revision: { estado: 'revisado' | 'observado' } | null): 'cerrado' | 'revisado' | 'observado' {
  if (!revision) return 'cerrado';
  return revision.estado;
}

// Última revisión de VARIOS cierres en una sola consulta (`distinct on`) —
// hace falta para no repetir `ultimaRevision` una vez por cierre en
// `/rendiciones` y `/historial`: con varios días y varias sucursales, eso
// eran decenas de round-trips secuenciales a la base (Supabase, con latencia
// de red real) y la pantalla tardaba varios segundos en cargar. Devuelve un
// mapa `cierre_id -> revisión` (solo los que tienen alguna).
async function ultimasRevisiones(cierreIds: number[]): Promise<Map<number, RevisionFila & { revisado_por_nombre: string }>> {
  const mapa = new Map<number, RevisionFila & { revisado_por_nombre: string }>();
  if (cierreIds.length === 0) return mapa;
  const { rows } = await pool.query<RevisionFila & { revisado_por_nombre: string }>(
    `select distinct on (r.cierre_id) r.*, u.nombre as revisado_por_nombre
     from revisiones_caja r join usuarios u on u.id = r.revisado_por
     where r.cierre_id = any($1::int[])
     order by r.cierre_id, r.fecha_hora desc`,
    [cierreIds]
  );
  for (const r of rows) mapa.set(r.cierre_id, r);
  return mapa;
}

async function obtenerUmbralDiferencia(): Promise<number> {
  const { rows } = await pool.query<{ valor: string }>(
    `select valor from configuracion where clave = 'umbral_diferencia_caja'`
  );
  const valor = rows[0] ? Number(rows[0].valor) : NaN;
  return Number.isFinite(valor) ? valor : 5000;
}

function hoyISO(): string {
  return new Date().toISOString().slice(0, 10);
}

async function conNombres(fila: CierreFila) {
  const { rows } = await pool.query(
    `select c.*, s.nombre as sucursal_nombre, u.nombre as usuario_nombre,
            cf.nombre as confirmado_por_nombre
     from cierres_caja c
     join sucursales s on s.id = c.sucursal_id
     join usuarios u on u.id = c.usuario_id
     left join usuarios cf on cf.id = c.confirmado_por
     where c.id = $1`,
    [fila.id]
  );
  return rows[0];
}

// F3 [#14]: lo esperado del cierre de VENDEDORA es por vendedora, no por
// sucursal/día entera — con dos vendedoras cerrando la misma sucursal el
// mismo día, antes se les mostraba a las dos el total de la sucursal y, al
// sumarlos en el nivel `encargada`, quedaba duplicado. Se recalcula siempre
// desde `ventas` (nunca se confía en lo que mande el front) — mismo criterio
// que "Merma de la semana" o "Listado de compra".
async function esperadoPorMedioVendedora(
  sucursalId: number,
  vendedoraId: number,
  fecha: string
): Promise<Record<string, number>> {
  const { rows } = await pool.query<{ medio_pago: string; total: string }>(
    `select medio_pago, coalesce(sum(total), 0) as total
     from ventas
     where sucursal_id = $1 and vendedora_id = $2 and fecha = $3 and not anulado
     group by medio_pago`,
    [sucursalId, vendedoraId, fecha]
  );
  const resultado: Record<string, number> = { ...CERO_POR_MEDIO };
  for (const r of rows) resultado[r.medio_pago] = Number(r.total);
  return resultado;
}

function sumaPorMedio(filas: CierreFila[]): Record<string, number> {
  const total: Record<string, number> = { ...CERO_POR_MEDIO };
  for (const f of filas) {
    for (const medio of MEDIOS_PAGO) {
      total[medio] += Number((f.esperado_por_medio as Record<string, string> | null)?.[medio] ?? 0);
    }
  }
  return total;
}

async function sucursalCentralId(): Promise<number> {
  const { rows } = await pool.query<{ id: number }>(
    `select id from sucursales where es_central and activa order by id limit 1`
  );
  if (!rows[0]) throw new Error('No hay sucursal central configurada');
  return rows[0].id;
}

// POST /api/cierres-caja — Vendedora cierra su caja del día: cuenta el
// efectivo físico y lo compara contra lo esperado de SUS ventas (F3 [#14]:
// recalculado por vendedora, no por sucursal — con dos vendedoras el mismo
// día no se duplica nada). La diferencia queda siempre, aunque sea 0.
//
// F3 [#11]/[#41]: si ya hay un cierre vigente de esta vendedora/sucursal/día
// y la Encargada TODAVÍA no lo confirmó (`confirmado_por is null`), esto es
// una corrección — se permite un nuevo conteo: el anterior pasa a
// `vigente = false` (nunca se le tocan los números) y el nuevo queda con
// `corrige_a_id` apuntándolo, mismo mecanismo que ya usa el nivel
// `encargada` desde C1. Una vez confirmado por la Encargada, se bloquea
// (mismo mensaje de siempre) — corregir después de la confirmación sería
// invalidar una consolidación que ya subió un nivel.
router.post('/', requiereRol(...ROLES_VENDEDORA), async (req, res) => {
  const parsed = crearVendedoraSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuario = req.usuario!;
  if (usuario.sucursal_id == null) {
    return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada' });
  }
  const fecha = d.fecha ?? hoyISO();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existenteRes = await client.query<CierreFila>(
      `select * from cierres_caja
       where sucursal_id = $1 and fecha = $2 and nivel = 'vendedora' and usuario_id = $3 and vigente
       for update`,
      [usuario.sucursal_id, fecha, usuario.id]
    );
    const vigente = existenteRes.rows[0] ?? null;
    let corrigeAId: number | null = null;

    if (vigente) {
      if (vigente.confirmado_por != null) {
        await client.query('ROLLBACK');
        return res
          .status(400)
          .json({ error: 'Ya cerraste tu caja de ese día y la Encargada ya la confirmó; no se puede corregir.' });
      }
      corrigeAId = vigente.id;
      await client.query('update cierres_caja set vigente = false where id = $1', [corrigeAId]);
    }

    const porMedio = await esperadoPorMedioVendedora(usuario.sucursal_id, usuario.id, fecha);
    const esperadoEfectivo = porMedio.efectivo;
    const diferencia = d.contado_efectivo - esperadoEfectivo;

    const { rows } = await client.query<CierreFila>(
      `insert into cierres_caja
         (sucursal_id, fecha, nivel, usuario_id, esperado_efectivo, contado_efectivo, diferencia, esperado_por_medio, observaciones, corrige_a_id)
       values ($1, $2, 'vendedora', $3, $4, $5, $6, $7, $8, $9)
       returning *`,
      [
        usuario.sucursal_id,
        fecha,
        usuario.id,
        esperadoEfectivo,
        d.contado_efectivo,
        diferencia,
        JSON.stringify(porMedio),
        d.observaciones ?? null,
        corrigeAId,
      ]
    );
    await client.query('COMMIT');
    res.status(corrigeAId ? 200 : 201).json(await conNombres(rows[0]));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error creando el cierre de la vendedora:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// GET /api/cierres-caja/resumen-vendedora?fecha= — su propio cierre vigente
// del día (o null si todavía no cerró) más lo esperado por medio de pago
// (de SUS ventas, F3 [#14]), calculado en vivo para que lo vea ANTES de
// cerrar, y el historial de conteos anteriores si ya corrigió alguna vez
// (F3 [#11]/[#41], mismo shape que ya usa la Encargada en resumen-sucursal).
router.get('/resumen-vendedora', requiereRol(...ROLES_VENDEDORA), async (req, res) => {
  const usuario = req.usuario!;
  if (usuario.sucursal_id == null) {
    return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada' });
  }
  const fq = req.query.fecha;
  const fecha = typeof fq === 'string' && fq.trim() ? fq : hoyISO();

  try {
    const porMedio = await esperadoPorMedioVendedora(usuario.sucursal_id, usuario.id, fecha);
    const { rows } = await pool.query<CierreFila>(
      `select * from cierres_caja where sucursal_id = $1 and fecha = $2 and nivel = 'vendedora' and usuario_id = $3
       order by creado_en`,
      [usuario.sucursal_id, fecha, usuario.id]
    );
    const vigente = rows.find((c) => c.vigente) ?? null;
    const cierre = vigente ? await conNombres(vigente) : null;
    const historialAnterior = await Promise.all(
      rows.filter((c) => !c.vigente).map((c) => conNombres(c))
    );
    res.json({ fecha, esperado_por_medio: porMedio, cierre, historial_anterior: historialAnterior });
  } catch (err) {
    console.error('Error armando el resumen de la vendedora:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// PUT /api/cierres-caja/:id/confirmar — Encargada de esa sucursal (o
// Dueño/Admin) confirma un cierre de vendedora. Es la "confirmación de
// Encargada" que pide el paquete: no cambia números, solo dice "lo vi y
// coincide con lo que me entregaron".
router.put('/:id/confirmar', requiereRol(...ROLES_CONFIRMAR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const usuario = req.usuario!;

  try {
    const { rows } = await pool.query<CierreFila>('select * from cierres_caja where id = $1', [id]);
    const cierre = rows[0];
    if (!cierre) {
      return res.status(404).json({ error: 'Cierre no encontrado' });
    }
    if (cierre.nivel !== 'vendedora') {
      return res.status(400).json({ error: 'Solo se confirma un cierre de vendedora' });
    }
    if (!cierre.vigente) {
      return res.status(400).json({ error: 'Ese cierre ya no está vigente, es historial de una corrección anterior' });
    }
    if (usuario.rol === 'encargada' && cierre.sucursal_id !== usuario.sucursal_id) {
      return res.status(403).json({ error: 'Ese cierre no es de tu sucursal' });
    }
    if (cierre.confirmado_por != null) {
      return res.status(400).json({ error: 'Ese cierre ya está confirmado' });
    }

    await pool.query(
      'update cierres_caja set confirmado_por = $1, confirmado_en = now() where id = $2',
      [usuario.id, id]
    );
    const { rows: finalRows } = await pool.query<CierreFila>('select * from cierres_caja where id = $1', [id]);
    res.json(await conNombres(finalRows[0]));
  } catch (err) {
    console.error('Error confirmando el cierre:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/cierres-caja/sucursal — Encargada cierra su sucursal del día:
// suma los cierres de vendedora de ese día/sucursal (todos tienen que estar
// confirmados primero) en un nuevo cierre nivel `encargada`. Con cero
// vendedoras ese día, cierra en $0 igual (una sucursal sin ventas también
// tiene que poder cerrarse, para no quedar como "sin cerrar" en la alerta).
// C1: si ya hay un cierre vigente para ese día y el Cajero lo "observó"
// (última fila de `revisiones_caja` = observado), esto es una CORRECCIÓN —
// se permite un nuevo conteo: el cierre anterior pasa a `vigente = false`
// (nunca se borra ni se le tocan los números) y el nuevo queda con
// `corrige_a_id` apuntándolo. Sin observación, sigue bloqueado como siempre.
router.post('/sucursal', requiereRol(...ROLES_ENCARGADA), async (req, res) => {
  const parsed = cerrarSucursalSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const usuario = req.usuario!;
  if (usuario.sucursal_id == null) {
    return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada' });
  }
  const fecha = parsed.data.fecha ?? hoyISO();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const existenteRes = await client.query<CierreFila>(
      `select * from cierres_caja
       where sucursal_id = $1 and fecha = $2 and nivel = 'encargada' and vigente
       order by creado_en desc limit 1
       for update`,
      [usuario.sucursal_id, fecha]
    );
    const vigente = existenteRes.rows[0] ?? null;
    let corrigeAId: number | null = null;

    if (vigente) {
      const revision = await ultimaRevision(vigente.id);
      if (estadoDeRevision(revision) !== 'observado') {
        await client.query('ROLLBACK');
        return res.status(400).json({ error: 'Ya cerraste esta sucursal ese día' });
      }
      corrigeAId = vigente.id;
    }

    // F3 [#14]/[#11]: solo los cierres de vendedora VIGENTES — una corrección
    // (POST / de arriba) deja la fila vieja como historial con vigente=false,
    // y no tiene que sumarse dos veces acá.
    const vendedoraRes = await client.query<CierreFila>(
      `select * from cierres_caja where sucursal_id = $1 and fecha = $2 and nivel = 'vendedora' and vigente`,
      [usuario.sucursal_id, fecha]
    );
    if (vendedoraRes.rows.some((c) => c.confirmado_por == null)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Hay cierres de vendedora de ese día sin confirmar' });
    }

    const esperadoEfectivo = vendedoraRes.rows.reduce((acc, c) => acc + Number(c.esperado_efectivo), 0);
    const contadoEfectivo = vendedoraRes.rows.reduce((acc, c) => acc + Number(c.contado_efectivo), 0);
    const diferencia = contadoEfectivo - esperadoEfectivo;
    const porMedio = sumaPorMedio(vendedoraRes.rows);

    if (corrigeAId) {
      await client.query('update cierres_caja set vigente = false where id = $1', [corrigeAId]);
    }

    const { rows } = await client.query<CierreFila>(
      `insert into cierres_caja
         (sucursal_id, fecha, nivel, usuario_id, esperado_efectivo, contado_efectivo, diferencia, esperado_por_medio, observaciones, corrige_a_id)
       values ($1, $2, 'encargada', $3, $4, $5, $6, $7, $8, $9)
       returning *`,
      [
        usuario.sucursal_id,
        fecha,
        usuario.id,
        esperadoEfectivo,
        contadoEfectivo,
        diferencia,
        JSON.stringify(porMedio),
        parsed.data.observaciones ?? null,
        corrigeAId,
      ]
    );
    await client.query('COMMIT');
    res.status(201).json(await conNombres(rows[0]));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error cerrando la sucursal:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// GET /api/cierres-caja/resumen-sucursal?fecha= — Encargada: los cierres de
// vendedora de su sucursal ese día (para confirmarlos) y el suyo propio si ya
// cerró — con el estado que le puso el Cajero (C1: `cerrado` / `revisado` /
// `observado`, con la nota si la observó) y el historial de conteos
// anteriores si ya corrigió alguna vez.
router.get('/resumen-sucursal', requiereRol(...ROLES_ENCARGADA), async (req, res) => {
  const usuario = req.usuario!;
  if (usuario.sucursal_id == null) {
    return res.status(400).json({ error: 'Tu usuario no tiene una sucursal asignada' });
  }
  const fq = req.query.fecha;
  const fecha = typeof fq === 'string' && fq.trim() ? fq : hoyISO();

  try {
    // F3 [#14]/[#11]: solo los cierres VIGENTES (una corrección de la propia
    // vendedora antes de que la Encargada confirme no debe mostrarse dos
    // veces acá — la fila vieja queda como historial, no en esta lista).
    const { rows } = await pool.query<CierreFila>(
      `select * from cierres_caja where sucursal_id = $1 and fecha = $2 and nivel = 'vendedora' and vigente order by creado_en`,
      [usuario.sucursal_id, fecha]
    );
    const vendedoras = await Promise.all(rows.map((r) => conNombres(r)));

    const todosRes = await pool.query<CierreFila>(
      `select * from cierres_caja where sucursal_id = $1 and fecha = $2 and nivel = 'encargada' order by creado_en`,
      [usuario.sucursal_id, fecha]
    );
    const vigente = todosRes.rows.find((c) => c.vigente) ?? null;
    let cierreSucursal = null;
    if (vigente) {
      const revision = await ultimaRevision(vigente.id);
      const historial = await Promise.all(
        todosRes.rows.filter((c) => c.id !== vigente.id).map((c) => conNombres(c))
      );
      cierreSucursal = {
        ...(await conNombres(vigente)),
        estado: estadoDeRevision(revision),
        nota_observacion: revision?.estado === 'observado' ? revision.nota : null,
        historial_anterior: historial,
      };
    }

    res.json({ fecha, vendedoras, cierre_sucursal: cierreSucursal });
  } catch (err) {
    console.error('Error armando el resumen de la sucursal:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/cierres-caja/central — Cajero consolida Central del día: suma
// los cierres `encargada` de TODAS las sucursales de ese día contra lo que
// él contó físicamente que llegó ("la plata de cada sucursal vuelve a Casa
// Central"). No exige que todas las sucursales ya hayan cerrado — si falta
// alguna, la diferencia lo va a reflejar y además queda visible en la alerta
// de `resumen-central`.
//
// F3 [#11]/[#41]: si ya hay un cierre `cajero` vigente para esa fecha/usuario
// y la fecha es HOY (nunca un día anterior: "antes del día siguiente" del
// paquete), esto es una corrección — mismo mecanismo que vendedora/encargada:
// el anterior pasa a `vigente = false` y el nuevo queda con `corrige_a_id`.
router.post('/central', requiereRol(...ROLES_CAJERO), async (req, res) => {
  const parsed = cerrarCentralSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const usuario = req.usuario!;
  const d = parsed.data;
  const fecha = d.fecha ?? hoyISO();

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const centralId = await sucursalCentralId();

    const existenteRes = await client.query<CierreFila>(
      `select * from cierres_caja
       where sucursal_id = $1 and fecha = $2 and nivel = 'cajero' and usuario_id = $3 and vigente
       for update`,
      [centralId, fecha, usuario.id]
    );
    const vigente = existenteRes.rows[0] ?? null;
    let corrigeAId: number | null = null;

    if (vigente) {
      if (fecha !== hoyISO()) {
        await client.query('ROLLBACK');
        return res
          .status(400)
          .json({ error: 'Ese cierre de Central es de un día anterior; ya no se puede corregir.' });
      }
      corrigeAId = vigente.id;
      await client.query('update cierres_caja set vigente = false where id = $1', [corrigeAId]);
    }

    const encargadaRes = await client.query<CierreFila>(
      `select * from cierres_caja where fecha = $1 and nivel = 'encargada' and vigente`,
      [fecha]
    );
    const esperadoEfectivo = encargadaRes.rows.reduce((acc, c) => acc + Number(c.esperado_efectivo), 0);
    const diferencia = d.contado_efectivo - esperadoEfectivo;
    const porMedio = sumaPorMedio(encargadaRes.rows);

    const { rows } = await client.query<CierreFila>(
      `insert into cierres_caja
         (sucursal_id, fecha, nivel, usuario_id, esperado_efectivo, contado_efectivo, diferencia, esperado_por_medio, observaciones, corrige_a_id)
       values ($1, $2, 'cajero', $3, $4, $5, $6, $7, $8, $9)
       returning *`,
      [
        centralId,
        fecha,
        usuario.id,
        esperadoEfectivo,
        d.contado_efectivo,
        diferencia,
        JSON.stringify(porMedio),
        d.observaciones ?? null,
        corrigeAId,
      ]
    );
    await client.query('COMMIT');
    res.status(corrigeAId ? 200 : 201).json(await conNombres(rows[0]));
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error cerrando Central:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// GET /api/cierres-caja/resumen-central?fecha= — Cajero (y Dueño/Admin, para
// verlo desde el Tablero el mismo día): una fila por sucursal local activa
// con su cierre `encargada` de ese día (o null), la lista de las que faltan
// ("alerta si una caja del día no cerró") y el cierre `cajero` si ya se hizo.
router.get('/resumen-central', requiereRol(...ROLES_LECTURA_GENERAL), async (req, res) => {
  const fq = req.query.fecha;
  const fecha = typeof fq === 'string' && fq.trim() ? fq : hoyISO();

  try {
    const centralId = await sucursalCentralId();
    const sucursalesRes = await pool.query<{ id: number; nombre: string }>(
      `select id, nombre from sucursales where tipo = 'local' and activa order by nombre`
    );
    const cierresRes = await pool.query<CierreFila>(
      `select * from cierres_caja where fecha = $1 and nivel = 'encargada' and vigente`,
      [fecha]
    );
    const mapaCierres = new Map(cierresRes.rows.map((c) => [c.sucursal_id, c]));
    const sucursales = await Promise.all(
      sucursalesRes.rows.map(async (s) => {
        const fila = mapaCierres.get(s.id);
        return {
          sucursal_id: s.id,
          sucursal_nombre: s.nombre,
          cierre: fila ? await conNombres(fila) : null,
        };
      })
    );
    const sucursalesSinCerrar = sucursales.filter((s) => !s.cierre).map((s) => s.sucursal_nombre);

    // F3 [#11]/[#41]: el vigente es el que cuenta como "Central cerrada
    // hoy"; los anteriores (si se corrigió) quedan como historial, nunca se
    // pierden.
    const centralRes = await pool.query<CierreFila>(
      `select * from cierres_caja where sucursal_id = $1 and fecha = $2 and nivel = 'cajero' order by creado_en`,
      [centralId, fecha]
    );
    const centralVigente = centralRes.rows.find((c) => c.vigente) ?? null;
    const cierreCentral = centralVigente ? await conNombres(centralVigente) : null;
    const historialCentral = await Promise.all(
      centralRes.rows.filter((c) => c.id !== centralVigente?.id).map((c) => conNombres(c))
    );

    res.json({
      fecha,
      sucursales,
      sucursales_sin_cerrar: sucursalesSinCerrar,
      cierre_central: cierreCentral,
      historial_central: historialCentral,
    });
  } catch (err) {
    console.error('Error armando el resumen de Central:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// PUT /api/cierres-caja/:id/revisar — Cajero (y Dueño/Admin) marca la
// rendición (cierre `encargada`) de una sucursal como "revisado" u
// "observado" (nota obligatoria). No cambia ni un número del cierre: es una
// fila nueva en `revisiones_caja`, el log completo queda visible. Un cierre
// "observado" es lo único que la Encargada puede volver a cerrar (ver POST
// /sucursal más arriba).
router.put('/:id/revisar', requiereRol(...ROLES_REVISAR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = revisarSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const usuario = req.usuario!;

  try {
    const { rows } = await pool.query<CierreFila>('select * from cierres_caja where id = $1', [id]);
    const cierre = rows[0];
    if (!cierre) {
      return res.status(404).json({ error: 'Cierre no encontrado' });
    }
    if (cierre.nivel !== 'encargada') {
      return res.status(400).json({ error: 'Solo se revisa la rendición de una sucursal (cierre de encargada)' });
    }
    if (!cierre.vigente) {
      return res.status(400).json({ error: 'Ese cierre ya no está vigente, es historial de una corrección anterior' });
    }

    const { rows: nuevaRevision } = await pool.query<RevisionFila>(
      `insert into revisiones_caja (cierre_id, estado, nota, revisado_por)
       values ($1, $2, $3, $4)
       returning *`,
      [id, parsed.data.estado, parsed.data.nota ?? null, usuario.id]
    );
    // SEC1 · Punto 5: un cierre no se anula (es la foto de un conteo físico
    // que ya pasó) — "observado" es lo más parecido: obliga a la Encargada a
    // recontar y volver a cerrar esa sucursal. Se registra como el evento de
    // auditoría equivalente a una anulación para `entidad: 'cierre'`.
    if (parsed.data.estado === 'observado') {
      registrarAuditoriaGlobal({
        tipo: 'anulacion',
        usuario_id: usuario.id,
        rol: usuario.rol,
        ip: req.ip ?? null,
        entidad: 'cierre',
        entidad_id: id,
        detalle: parsed.data.nota ?? null,
      });
    }
    res.status(201).json(nuevaRevision[0]);
  } catch (err) {
    console.error('Error revisando el cierre:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/cierres-caja/rendiciones?fecha= — Cajero/Dueño/Admin: sección
// "Rendiciones del día" de /caja — una tarjeta por sucursal `tipo = local`
// con su cierre `encargada` vigente (esperado/contado/diferencia/por medio de
// pago), el estado que le puso el Cajero y, si ya se corrigió alguna vez, el
// historial completo de conteos anteriores (nunca se pierde ninguno).
router.get('/rendiciones', requiereRol(...ROLES_LECTURA_GENERAL), async (req, res) => {
  const fq = req.query.fecha;
  const fecha = typeof fq === 'string' && fq.trim() ? fq : hoyISO();

  try {
    // Un puñado de consultas fijas (no una por sucursal ni una por conteo
    // del historial): todos los cierres `encargada` del día, en un solo
    // `select` con los nombres ya resueltos por join (sin `conNombres` por
    // fila), más las últimas revisiones de todos esos cierres en otro único
    // `select` (`ultimasRevisiones`, `distinct on`). Antes eran decenas de
    // round-trips secuenciales a Supabase y la pantalla tardaba varios
    // segundos; así queda en 3 consultas totales, sea cual sea el número de
    // sucursales o de correcciones acumuladas ese día.
    const [sucursalesRes, umbral, cierresRes] = await Promise.all([
      pool.query<{ id: number; nombre: string }>(
        `select id, nombre from sucursales where tipo = 'local' and activa order by nombre`
      ),
      obtenerUmbralDiferencia(),
      pool.query(
        `select c.*, s.nombre as sucursal_nombre, u.nombre as usuario_nombre,
                cf.nombre as confirmado_por_nombre
         from cierres_caja c
         join sucursales s on s.id = c.sucursal_id
         join usuarios u on u.id = c.usuario_id
         left join usuarios cf on cf.id = c.confirmado_por
         where c.fecha = $1 and c.nivel = 'encargada'
         order by c.creado_en`,
        [fecha]
      ),
    ]);
    const revisiones = await ultimasRevisiones(cierresRes.rows.map((c) => c.id));

    const sucursales = sucursalesRes.rows.map((s) => {
      const propios = cierresRes.rows.filter((c) => c.sucursal_id === s.id);
      const vigente = propios.find((c) => c.vigente) ?? null;
      if (!vigente) {
        return {
          sucursal_id: s.id,
          sucursal_nombre: s.nombre,
          estado: 'sin_cerrar' as const,
          cierre: null,
          historial_anterior: [] as unknown[],
        };
      }
      const revision = revisiones.get(vigente.id) ?? null;
      const historial = propios
        .filter((c) => c.id !== vigente.id)
        .map((c) => ({ ...c, revision: revisiones.get(c.id) ?? null }));
      return {
        sucursal_id: s.id,
        sucursal_nombre: s.nombre,
        estado: estadoDeRevision(revision),
        cierre: {
          ...vigente,
          nota_observacion: revision?.estado === 'observado' ? revision.nota : null,
          diferencia_supera_umbral: Math.abs(Number(vigente.diferencia)) > umbral,
        },
        historial_anterior: historial,
      };
    });

    const sucursalesSinCerrar = sucursales.filter((s) => s.estado === 'sin_cerrar').map((s) => s.sucursal_nombre);
    const diferenciasCriticas = sucursales
      .filter((s) => s.cierre?.diferencia_supera_umbral)
      .map((s) => ({ sucursal_nombre: s.sucursal_nombre, diferencia: s.cierre!.diferencia }));

    res.json({
      fecha,
      sucursales,
      umbral_diferencia: umbral,
      sucursales_sin_cerrar: sucursalesSinCerrar,
      diferencias_criticas: diferenciasCriticas,
    });
  } catch (err) {
    console.error('Error armando las rendiciones del día:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/cierres-caja/historial?dias= — Cajero/Dueño/Admin: sección
// "Historial" de /caja — los últimos N días (7 por defecto, hoy incluido) con
// el estado de la rendición de cada sucursal ese día, compacto (sin el
// detalle completo que trae /rendiciones).
router.get('/historial', requiereRol(...ROLES_LECTURA_GENERAL), async (req, res) => {
  const dq = req.query.dias;
  const dias = typeof dq === 'string' && dq.trim() && Number.isInteger(Number(dq)) ? Math.min(Number(dq), 60) : 7;

  // Rango [fechaDesde, hoy] con `dias` días en total (hoy incluido).
  const hoy = new Date();
  const fechaDesde = new Date(hoy.getTime() - (dias - 1) * 86400000).toISOString().slice(0, 10);
  const fechaHasta = hoy.toISOString().slice(0, 10);

  try {
    // Antes: un `select` de cierres + un `select` de revisión POR CADA
    // sucursal POR CADA día (con `dias=14` y 4 sucursales, ~70 round-trips
    // secuenciales a Supabase — varios segundos de carga real). Ahora: 3
    // consultas en total, sea cual sea `dias`.
    const [sucursalesRes, cierresRes] = await Promise.all([
      pool.query<{ id: number; nombre: string }>(
        `select id, nombre from sucursales where tipo = 'local' and activa order by nombre`
      ),
      // `to_char` en vez de devolver `fecha` tal cual: `pg` parsea una
      // columna `date` como `Date` de JS (no como string, aunque el resto
      // del archivo la tipe así — acá sí hace falta comparar/indexar la
      // fecha en JS, no solo mandarla derecho a `res.json()`), y un
      // `Date.toISOString().slice(0, 10)` corre el riesgo de correrse de día
      // por huso horario. `to_char` la trae ya como texto AAAA-MM-DD, sin
      // ambigüedad.
      pool.query<{ id: number; sucursal_id: number; fecha_dia: string }>(
        `select id, sucursal_id, to_char(fecha, 'YYYY-MM-DD') as fecha_dia
         from cierres_caja
         where fecha between $1 and $2 and nivel = 'encargada' and vigente`,
        [fechaDesde, fechaHasta]
      ),
    ]);
    const revisiones = await ultimasRevisiones(cierresRes.rows.map((c) => c.id));

    // fecha (YYYY-MM-DD) + sucursal_id -> cierre vigente de ese día.
    const mapaCierres = new Map<string, { id: number }>();
    for (const c of cierresRes.rows) {
      mapaCierres.set(`${c.fecha_dia}|${c.sucursal_id}`, c);
    }

    const dias_: { fecha: string; sucursales: { sucursal_id: number; sucursal_nombre: string; estado: string }[] }[] = [];
    for (let i = 0; i < dias; i++) {
      const fecha = new Date(hoy.getTime() - i * 86400000).toISOString().slice(0, 10);
      const sucursalesDia = sucursalesRes.rows.map((s) => {
        const cierre = mapaCierres.get(`${fecha}|${s.id}`);
        if (!cierre) return { sucursal_id: s.id, sucursal_nombre: s.nombre, estado: 'sin_cerrar' };
        const revision = revisiones.get(cierre.id) ?? null;
        return { sucursal_id: s.id, sucursal_nombre: s.nombre, estado: estadoDeRevision(revision) };
      });
      dias_.push({ fecha, sucursales: sucursalesDia });
    }

    res.json(dias_);
  } catch (err) {
    console.error('Error armando el historial de rendiciones:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/cierres-caja?fecha=&sucursal_id=&nivel= — Dueño/Admin/Cajero:
// listado general de todos los cierres (los tres niveles), filtros opcionales
// de verdad. Es la pantalla de oversight del Tablero.
router.get('/', requiereRol(...ROLES_LECTURA_GENERAL), async (req, res) => {
  const condiciones: string[] = [];
  const valores: unknown[] = [];

  const fq = req.query.fecha;
  if (typeof fq === 'string' && fq.trim()) {
    valores.push(fq);
    condiciones.push(`c.fecha = $${valores.length}`);
  }
  const sq = req.query.sucursal_id;
  if (typeof sq === 'string' && sq.trim()) {
    const sucursalId = Number(sq);
    if (!Number.isInteger(sucursalId)) {
      return res.status(400).json({ error: 'sucursal_id inválido' });
    }
    valores.push(sucursalId);
    condiciones.push(`c.sucursal_id = $${valores.length}`);
  }
  const nq = req.query.nivel;
  if (typeof nq === 'string' && nq.trim()) {
    valores.push(nq);
    condiciones.push(`c.nivel = $${valores.length}`);
  }
  const where = condiciones.length > 0 ? `where ${condiciones.join(' and ')}` : '';

  try {
    const { rows } = await pool.query(
      `select c.*, s.nombre as sucursal_nombre, u.nombre as usuario_nombre,
              cf.nombre as confirmado_por_nombre
       from cierres_caja c
       join sucursales s on s.id = c.sucursal_id
       join usuarios u on u.id = c.usuario_id
       left join usuarios cf on cf.id = c.confirmado_por
       ${where}
       order by c.fecha desc, c.nivel, c.creado_en desc`,
      valores
    );
    res.json(rows);
  } catch (err) {
    console.error('Error listando cierres de caja:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
