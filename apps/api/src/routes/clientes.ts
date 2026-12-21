import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

// Vendedora busca y da de alta rápida al vender (S6); Dueño/Admin listan y
// editan desde Tablero → Clientes. Nadie borra: se desactiva.
const ROLES_LECTURA = ['vendedora', 'dueno', 'admin'] as const;
const ROLES_CREAR = ['vendedora', 'dueno', 'admin'] as const;
const ROLES_EDITAR = ['dueno', 'admin'] as const;

// "Nuevo cliente" de la Vendedora es de dos campos, sin más (nombre y
// teléfono); tipo siempre nace 'minorista' acá — los clientes mayoristas
// (S8) son harina de otro costal.
const crearSchema = z.object({
  nombre: z.string().trim().min(1, 'El nombre es obligatorio'),
  telefono: z.string().trim().min(1).nullable().optional(),
});

// El paquete solo pide "editar nombre/teléfono" y desactivar — no tipo ni
// observaciones, que quedan como se cargaron.
const editarSchema = z.object({
  nombre: z.string().trim().min(1, 'El nombre es obligatorio'),
  telefono: z.string().trim().min(1).nullable().optional(),
  activo: z.boolean(),
});

// GET /api/clientes — todos los clientes (activos e inactivos: el buscador y
// el filtro son cosa del front, igual que con productos/proveedores) con
// cuántas compras y cuánto compró cada uno en los últimos 30 días.
router.get('/', requiereRol(...ROLES_LECTURA), async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `select c.*,
              coalesce(v.cantidad_compras, 0) as cantidad_compras_30d,
              coalesce(v.total_comprado, 0) as total_comprado_30d
       from clientes c
       left join (
         select cliente_id, count(*) as cantidad_compras, sum(total) as total_comprado
         from ventas
         where not anulado and fecha_hora >= now() - interval '30 days'
         group by cliente_id
       ) v on v.cliente_id = c.id
       order by c.nombre`
    );
    res.json(rows);
  } catch (err) {
    console.error('Error listando clientes:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/clientes — alta rápida (Vendedora, al vender) o completa
// (Dueño/Admin desde Tablero → Clientes, aunque esa pantalla hoy no ofrece
// un botón "Nuevo": el paquete solo le pide listar y editar).
router.post('/', requiereRol(...ROLES_CREAR), async (req, res) => {
  const parsed = crearSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  try {
    const { rows } = await pool.query(
      `insert into clientes (nombre, telefono, creado_por)
       values ($1, $2, $3)
       returning *, 0 as cantidad_compras_30d, 0 as total_comprado_30d`,
      [d.nombre, d.telefono ?? null, req.usuario!.id]
    );
    res.status(201).json(rows[0]);
  } catch (err: unknown) {
    if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
      return res.status(409).json({ error: 'Ya existe un cliente con ese teléfono' });
    }
    console.error('Error creando cliente:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// PUT /api/clientes/:id — Dueño/Admin: nombre, teléfono y activo (nunca se
// borra, se desactiva).
router.put('/:id', requiereRol(...ROLES_EDITAR), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = editarSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  try {
    const { rows } = await pool.query(
      `update clientes set nombre = $1, telefono = $2, activo = $3 where id = $4 returning *`,
      [d.nombre, d.telefono ?? null, d.activo, id]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: 'Cliente no encontrado' });
    }
    res.json(rows[0]);
  } catch (err: unknown) {
    if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
      return res.status(409).json({ error: 'Ya existe un cliente con ese teléfono' });
    }
    console.error('Error editando cliente:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
