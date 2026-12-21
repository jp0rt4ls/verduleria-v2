import { Router } from 'express';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

// SEC1 · Punto 5: Tablero → Sistema → Accesos. Solo Dueño/Admin. Últimos 30
// días fijo (sin filtro de fecha en el pedido, la pantalla no lo pide) —
// login OK/fallido, cambio de contraseña y las cuatro anulaciones (venta,
// compra, pedido, cierre observado).
router.get('/', requiereRol('dueno', 'admin'), async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `select id, tipo, usuario_id, email, rol, ip, entidad, entidad_id, detalle, creado_en
       from auditoria_accesos
       where creado_en >= now() - interval '30 days'
       order by creado_en desc
       limit 1000`
    );
    res.json(rows);
  } catch (err) {
    console.error('Error listando auditoría de accesos:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
