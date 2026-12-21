import { Router } from 'express';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

// Listado simple para poblar un selector de sucursal (S1: ABM de usuarios;
// S9: el desplegable "Sucursal (opcional)" del gasto en Tablero → Caja).
router.get('/', requiereRol('dueno', 'admin', 'cajero'), async (_req, res) => {
  try {
    const { rows } = await pool.query(
      'select id, nombre, es_central, activa, tipo from sucursales order by es_central desc, nombre'
    );
    res.json(rows);
  } catch (err) {
    console.error('Error listando sucursales:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
