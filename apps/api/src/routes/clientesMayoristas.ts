import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

// S8: los mayoristas NO tienen un padrón propio — son filas de `clientes`
// (S6) con tipo = 'mayorista'. Esta ruta solo agrega/edita lo que a esa tabla
// le falta para una institución (categoría, plazo de pago, contacto), en
// `clientes_mayoristas_datos`, y arma/edita el cliente en la misma llamada
// para que Admin no tenga que pasar primero por Tablero → Clientes. Ver la
// decisión completa en docs/handoff/S8.md.
const ROLES = ['dueno', 'admin'] as const;

const crearSchema = z.object({
  nombre: z.string().trim().min(1, 'El nombre es obligatorio'),
  telefono: z.string().trim().min(1).nullable().optional(),
  categoria: z.enum(['municipalidad', 'hospital', 'carcel', 'escuela', 'otro']).default('otro'),
  plazo_dias: z.number().int().nonnegative('El plazo no puede ser negativo').default(30),
  contacto: z.string().trim().min(1).nullable().optional(),
});

const editarSchema = z.object({
  nombre: z.string().trim().min(1, 'El nombre es obligatorio'),
  telefono: z.string().trim().min(1).nullable().optional(),
  activo: z.boolean(),
  categoria: z.enum(['municipalidad', 'hospital', 'carcel', 'escuela', 'otro']),
  plazo_dias: z.number().int().nonnegative('El plazo no puede ser negativo'),
  contacto: z.string().trim().min(1).nullable().optional(),
});

// GET /api/clientes-mayoristas — el padrón de instituciones (clientes tipo
// mayorista + sus datos propios). left join porque un cliente pudo pasar a
// tipo mayorista desde Tablero → Clientes sin pasar por acá todavía.
router.get('/', requiereRol(...ROLES), async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `select c.id as cliente_id, c.nombre, c.telefono, c.activo,
              d.categoria, d.plazo_dias, d.contacto
       from clientes c
       left join clientes_mayoristas_datos d on d.cliente_id = c.id
       where c.tipo = 'mayorista'
       order by c.nombre`
    );
    res.json(rows);
  } catch (err) {
    console.error('Error listando clientes mayoristas:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/clientes-mayoristas — crea el cliente (tipo mayorista) y su fila
// de datos propios en una sola transacción.
router.post('/', requiereRol(...ROLES), async (req, res) => {
  const parsed = crearSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const clienteRes = await client.query<{ id: number }>(
      `insert into clientes (tipo, nombre, telefono, creado_por)
       values ('mayorista', $1, $2, $3)
       returning id`,
      [d.nombre, d.telefono ?? null, usuarioId]
    );
    const clienteId = clienteRes.rows[0].id;

    await client.query(
      `insert into clientes_mayoristas_datos (cliente_id, categoria, plazo_dias, contacto, creado_por)
       values ($1, $2, $3, $4, $5)`,
      [clienteId, d.categoria, d.plazo_dias, d.contacto ?? null, usuarioId]
    );

    await client.query('COMMIT');
    res.status(201).json({
      cliente_id: clienteId,
      nombre: d.nombre,
      telefono: d.telefono ?? null,
      activo: true,
      categoria: d.categoria,
      plazo_dias: d.plazo_dias,
      contacto: d.contacto ?? null,
    });
  } catch (err: unknown) {
    await client.query('ROLLBACK');
    if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
      return res.status(409).json({ error: 'Ya existe un cliente con ese teléfono' });
    }
    console.error('Error creando cliente mayorista:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

// PUT /api/clientes-mayoristas/:id — id = clientes.id. Edita nombre/teléfono/
// activo (igual que PUT /api/clientes/:id) y hace upsert de los datos propios.
router.put('/:id', requiereRol(...ROLES), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = editarSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const clienteRes = await client.query<{ id: number; tipo: string }>(
      `update clientes set nombre = $1, telefono = $2, activo = $3 where id = $4 and tipo = 'mayorista'
       returning id, tipo`,
      [d.nombre, d.telefono ?? null, d.activo, id]
    );
    if (!clienteRes.rows[0]) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Cliente mayorista no encontrado' });
    }

    await client.query(
      `insert into clientes_mayoristas_datos (cliente_id, categoria, plazo_dias, contacto, creado_por)
       values ($1, $2, $3, $4, $5)
       on conflict (cliente_id) do update
         set categoria = excluded.categoria, plazo_dias = excluded.plazo_dias, contacto = excluded.contacto`,
      [id, d.categoria, d.plazo_dias, d.contacto ?? null, usuarioId]
    );

    await client.query('COMMIT');
    res.json({
      cliente_id: id,
      nombre: d.nombre,
      telefono: d.telefono ?? null,
      activo: d.activo,
      categoria: d.categoria,
      plazo_dias: d.plazo_dias,
      contacto: d.contacto ?? null,
    });
  } catch (err: unknown) {
    await client.query('ROLLBACK');
    if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
      return res.status(409).json({ error: 'Ya existe un cliente con ese teléfono' });
    }
    console.error('Error editando cliente mayorista:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

export default router;
