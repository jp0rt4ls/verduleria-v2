import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

const LECTURA_ROLES = [
  'dueno',
  'admin',
  'cajero',
  'encargada',
  'vendedora',
  'repartidor',
  'camionero',
] as const;

const proveedorSchema = z.object({
  nombre: z.string().trim().min(1, 'El nombre es obligatorio'),
  mercado: z.enum(['norte', 'sur', 'central'], {
    errorMap: () => ({ message: 'El mercado tiene que ser norte, sur o central' }),
  }),
  activo: z.boolean().optional(),
});

router.get('/', requiereRol(...LECTURA_ROLES), async (_req, res) => {
  try {
    const { rows } = await pool.query('select * from proveedores order by nombre');
    res.json(rows);
  } catch (err) {
    console.error('Error listando proveedores:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// Alta rápida desde la pantalla de Camionero (S2): "Nuevo puestero" sin salir
// de la compra. `mercado` ya es obligatorio para todos en `proveedorSchema`,
// así que no hace falta un caso especial — solo sumar el rol a la lista.
router.post('/', requiereRol('dueno', 'admin', 'camionero'), async (req, res) => {
  const parsed = proveedorSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  try {
    const { rows } = await pool.query(
      `insert into proveedores (nombre, mercado, activo, creado_por)
       values ($1, $2, $3, $4)
       returning *`,
      [d.nombre, d.mercado, d.activo ?? true, usuarioId]
    );
    res.status(201).json(rows[0]);
  } catch (err: unknown) {
    if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
      return res.status(409).json({ error: 'Ya existe un proveedor con ese nombre' });
    }
    console.error('Error creando proveedor:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

router.put('/:id', requiereRol('dueno', 'admin'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = proveedorSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;

  try {
    const { rows } = await pool.query(
      `update proveedores set nombre = $1, mercado = $2, activo = $3 where id = $4 returning *`,
      [d.nombre, d.mercado, d.activo ?? true, id]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: 'Proveedor no encontrado' });
    }
    res.json(rows[0]);
  } catch (err: unknown) {
    if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
      return res.status(409).json({ error: 'Ya existe un proveedor con ese nombre' });
    }
    console.error('Error actualizando proveedor:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
