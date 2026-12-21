import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

// Configuración general, clave/valor (C1). Por ahora solo la lee /caja para
// el umbral de diferencia de caja ("default $5.000" del paquete); no hay
// pantalla propia de "Configuración" todavía (queda para cuando haga falta,
// p. ej. C2 con el token de /tv) — cambiar un valor hoy es este PUT o la
// base directamente. Dueño/Admin/Cajero leen, solo Dueño/Admin escriben.
const ROLES_LECTURA = ['dueno', 'admin', 'cajero'] as const;
const ROLES_ESCRITURA = ['dueno', 'admin'] as const;

const valorSchema = z.object({
  valor: z.string().trim().min(1, 'El valor no puede quedar vacío'),
});

// GET /api/configuracion — todo el key/value, como mapa { clave: valor }.
router.get('/', requiereRol(...ROLES_LECTURA), async (_req, res) => {
  try {
    const { rows } = await pool.query<{ clave: string; valor: string }>(
      'select clave, valor from configuracion order by clave'
    );
    res.json(Object.fromEntries(rows.map((r) => [r.clave, r.valor])));
  } catch (err) {
    console.error('Error listando configuración:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// PUT /api/configuracion/:clave — crea o actualiza un valor. No se borra
// nada: sobrescribe el valor de esa clave y queda quién/cuándo.
router.put('/:clave', requiereRol(...ROLES_ESCRITURA), async (req, res) => {
  const clave = req.params.clave;
  const parsed = valorSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const usuario = req.usuario!;

  try {
    const { rows } = await pool.query(
      `insert into configuracion (clave, valor, actualizado_por)
       values ($1, $2, $3)
       on conflict (clave) do update set valor = $2, actualizado_por = $3, actualizado_en = now()
       returning *`,
      [clave, parsed.data.valor, usuario.id]
    );
    res.json(rows[0]);
  } catch (err) {
    console.error('Error guardando configuración:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
