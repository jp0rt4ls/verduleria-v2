import bcrypt from 'bcryptjs';
import { Router } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { registrarAuditoriaGlobal } from '../auditoria';
import { MODO_DEMO, pool } from '../db';
import { expiracionParaRol, requiereRol, secretoJWT } from '../middleware/auth';
import { frenoLogin, registrarIntentoLogin } from '../middleware/rateLimitLogin';

const router = Router();

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

// Demo pública: en vez de email y contraseña, el visitante elige con qué
// usuario de ejemplo entrar. Fuera del modo demo estas rutas dan 404.
router.get('/demo', async (_req, res, next) => {
  if (!MODO_DEMO) return res.status(404).json({ error: 'No encontrado' });
  try {
    const { rows } = await pool.query(
      `select u.id, u.nombre, u.rol, s.nombre as sucursal
       from usuarios u left join sucursales s on s.id = u.sucursal_id
       where u.activo order by u.id`
    );
    return res.json({ usuarios: rows });
  } catch (err) {
    return next(err);
  }
});

router.post('/demo', async (req, res, next) => {
  if (!MODO_DEMO) return res.status(404).json({ error: 'No encontrado' });
  const id = Number(req.body?.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'Elegí un usuario' });
  try {
    const { rows } = await pool.query(
      `select id, nombre, rol, sucursal_id, token_version as tv, puede_vender_mayorista, paneles_venta
       from usuarios where id = $1 and activo`,
      [id]
    );
    if (!rows[0]) return res.status(404).json({ error: 'Usuario inexistente' });
    return res.json({ token: `demo-${id}`, usuario: rows[0] });
  } catch (err) {
    return next(err);
  }
});

router.post('/login', frenoLogin, async (req, res) => {
  if (MODO_DEMO) return res.status(404).json({ error: 'Es una demo: se entra eligiendo un usuario de ejemplo.' });
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Email y contraseña son obligatorios' });
  }
  const { email, password } = parsed.data;
  const ip = req.ip ?? req.socket.remoteAddress ?? null;

  try {
    const { rows } = await pool.query(
      `select id, nombre, email, password_hash, rol, sucursal_id, activo, token_version,
              puede_vender_mayorista, paneles_venta
       from usuarios
       where email = $1`,
      [email]
    );
    const usuario = rows[0];

    if (!usuario || !usuario.activo) {
      registrarIntentoLogin(req, false);
      registrarAuditoriaGlobal({ tipo: 'login_fail', email, ip, detalle: 'Usuario inexistente o inactivo' });
      return res.status(401).json({ error: 'Email o contraseña incorrectos' });
    }

    const coincide = await bcrypt.compare(password, usuario.password_hash);
    if (!coincide) {
      registrarIntentoLogin(req, false);
      registrarAuditoriaGlobal({
        tipo: 'login_fail',
        usuario_id: usuario.id,
        email,
        rol: usuario.rol,
        ip,
        detalle: 'Contraseña incorrecta',
      });
      return res.status(401).json({ error: 'Email o contraseña incorrectos' });
    }

    registrarIntentoLogin(req, true);
    registrarAuditoriaGlobal({ tipo: 'login_ok', usuario_id: usuario.id, email, rol: usuario.rol, ip });

    const payload = {
      id: usuario.id,
      nombre: usuario.nombre,
      rol: usuario.rol,
      sucursal_id: usuario.sucursal_id,
      tv: usuario.token_version,
      puede_vender_mayorista: usuario.puede_vender_mayorista,
      paneles_venta: usuario.paneles_venta,
    };
    const token = jwt.sign(payload, secretoJWT(), { expiresIn: expiracionParaRol(usuario.rol) });

    return res.json({ token, usuario: payload });
  } catch (err) {
    console.error('Error en /api/auth/login:', err);
    return res.status(500).json({ error: 'Error interno' });
  }
});

// SEC1 · Punto 3: renovación silenciosa — el front (AuthContext) la llama
// sola cuando quedan menos de 2h de vigencia, sin que la persona note nada.
// Exige un token TODAVÍA válido (requiereRol ya validó firma + vencimiento +
// token_version): no es una forma de "recuperar sesión" con un token vencido,
// es estirar una sesión que sigue viva. Devuelve un token nuevo con la misma
// expiración por rol de siempre.
router.post('/refresh', requiereRol(), async (req, res) => {
  const usuario = req.usuario!;
  const token = jwt.sign(
    {
      id: usuario.id,
      nombre: usuario.nombre,
      rol: usuario.rol,
      sucursal_id: usuario.sucursal_id,
      tv: usuario.tv,
      puede_vender_mayorista: usuario.puede_vender_mayorista,
      paneles_venta: usuario.paneles_venta,
    },
    secretoJWT(),
    { expiresIn: expiracionParaRol(usuario.rol) }
  );
  res.json({ token });
});

export default router;
