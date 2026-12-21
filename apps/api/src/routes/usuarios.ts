import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { registrarAuditoriaGlobal } from '../auditoria';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

const ROLES = [
  'dueno',
  'admin',
  'cajero',
  'encargada',
  'vendedora',
  'repartidor',
  'camionero',
] as const;

// Nunca se selecciona password_hash.
const SELECT_SEGURO =
  'id, nombre, email, rol, sucursal_id, activo, puede_vender_mayorista, paneles_venta, creado_en';

// F7 · Punto 1: valores válidos de `paneles_venta` (mismo check que
// `usuarios_paneles_venta_check` en db/schema.sql).
const PANELES_VENTA = ['minorista', 'mayorista', 'ambos'] as const;

// F2 · Punto 4: vendedora, encargada y cajero trabajan siempre en una
// sucursal puntual (mostrador, "Se tira", cierre de caja) — sin sucursal
// esas pantallas no tienen de qué sucursal hablar. Dueño/Admin/Repartidor/
// Camionero pueden quedar sin sucursal fija (Central / todas, o la asigna
// otra pantalla).
const ROLES_CON_SUCURSAL_OBLIGATORIA = ['vendedora', 'encargada', 'cajero'] as const;

function sucursalObligatoriaOk(d: { rol: string; sucursal_id?: number | null }) {
  if (!ROLES_CON_SUCURSAL_OBLIGATORIA.includes(d.rol as (typeof ROLES_CON_SUCURSAL_OBLIGATORIA)[number])) {
    return true;
  }
  return d.sucursal_id !== null && d.sucursal_id !== undefined;
}

const MENSAJE_SUCURSAL_OBLIGATORIA = 'La sucursal es obligatoria para vendedora, encargada y cajero';

const usuarioCreateSchema = z
  .object({
    nombre: z.string().trim().min(1, 'El nombre es obligatorio'),
    email: z.string().email('El email no es válido'),
    password: z.string().min(6, 'La contraseña tiene que tener al menos 6 caracteres'),
    rol: z.enum(ROLES),
    sucursal_id: z.number().int().nullable().optional(),
    activo: z.boolean().optional(),
    // F7 · Punto 1: el mayorista ya no es un rol — es este permiso de una
    // vendedora, más qué paneles ve en /mostrador.
    puede_vender_mayorista: z.boolean().optional().default(false),
    paneles_venta: z.enum(PANELES_VENTA).optional().default('minorista'),
  })
  .refine(sucursalObligatoriaOk, { message: MENSAJE_SUCURSAL_OBLIGATORIA, path: ['sucursal_id'] });

const usuarioUpdateSchema = z
  .object({
    nombre: z.string().trim().min(1, 'El nombre es obligatorio'),
    rol: z.enum(ROLES),
    sucursal_id: z.number().int().nullable(),
    activo: z.boolean(),
    password: z.string().min(6, 'La contraseña tiene que tener al menos 6 caracteres').optional(),
    puede_vender_mayorista: z.boolean().optional().default(false),
    paneles_venta: z.enum(PANELES_VENTA).optional().default('minorista'),
  })
  .refine(sucursalObligatoriaOk, { message: MENSAJE_SUCURSAL_OBLIGATORIA, path: ['sucursal_id'] });

// F5 · Punto 6: "Mi cuenta" — cualquier usuario logueado cambia su propia
// contraseña (pide la actual, no pasa por el mismo camino que el reset de
// Dueño/Admin en PUT /:id). Va antes de "/:id" porque si no Express intenta
// matchear "me" como un id numérico.
const cambiarPasswordSchema = z.object({
  passwordActual: z.string().min(1, 'Ingresá tu contraseña actual'),
  passwordNueva: z.string().min(8, 'La contraseña nueva tiene que tener al menos 8 caracteres'),
});

router.put('/me/password', requiereRol(), async (req, res) => {
  const parsed = cambiarPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const { passwordActual, passwordNueva } = parsed.data;
  const id = req.usuario?.id;

  try {
    const { rows } = await pool.query(`select password_hash, email, rol from usuarios where id = $1`, [id]);
    const usuario = rows[0];
    if (!usuario) {
      return res.status(404).json({ error: 'Usuario no encontrado' });
    }
    const coincide = await bcrypt.compare(passwordActual, usuario.password_hash);
    if (!coincide) {
      return res.status(401).json({ error: 'La contraseña actual no es correcta' });
    }
    const passwordHash = await bcrypt.hash(passwordNueva, 10);
    // SEC1 · Punto 3: token_version + 1 — cualquier JWT emitido antes de este
    // cambio (esta sesión incluida, salvo la que hace este mismo pedido, que
    // ya pasó requiereRol) deja de servir en el próximo pedido que haga.
    await pool.query(
      `update usuarios set password_hash = $1, token_version = token_version + 1 where id = $2`,
      [passwordHash, id]
    );
    registrarAuditoriaGlobal({
      tipo: 'cambio_password',
      usuario_id: id,
      email: usuario.email,
      rol: usuario.rol,
      ip: req.ip ?? null,
      detalle: 'Cambio de contraseña propio',
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('Error cambiando la contraseña:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

router.get('/', requiereRol('dueno', 'admin'), async (_req, res) => {
  try {
    const { rows } = await pool.query(`select ${SELECT_SEGURO} from usuarios order by nombre`);
    res.json(rows);
  } catch (err) {
    console.error('Error listando usuarios:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

router.post('/', requiereRol('dueno', 'admin'), async (req, res) => {
  const parsed = usuarioCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;

  try {
    const passwordHash = await bcrypt.hash(d.password, 10);
    const { rows } = await pool.query(
      `insert into usuarios
         (nombre, email, password_hash, rol, sucursal_id, activo, puede_vender_mayorista, paneles_venta)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       returning ${SELECT_SEGURO}`,
      [
        d.nombre,
        d.email,
        passwordHash,
        d.rol,
        d.sucursal_id ?? null,
        d.activo ?? true,
        d.puede_vender_mayorista,
        d.paneles_venta,
      ]
    );
    res.status(201).json(rows[0]);
  } catch (err: unknown) {
    if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
      return res.status(409).json({ error: 'Ya existe un usuario con ese email' });
    }
    console.error('Error creando usuario:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

router.put('/:id', requiereRol('dueno', 'admin'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = usuarioUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;

  try {
    const passwordHash = d.password ? await bcrypt.hash(d.password, 10) : null;
    // SEC1 · Punto 3: si Dueño/Admin resetea la contraseña de otro usuario,
    // también le suma 1 a token_version (mismo `coalesce` en el incremento:
    // sin password nueva, +0 — no se toca). Cualquier sesión abierta de esa
    // persona con la contraseña anterior deja de servir al toque.
    const { rows } = await pool.query(
      `update usuarios set
         nombre = $1, rol = $2, sucursal_id = $3, activo = $4,
         password_hash = coalesce($5, password_hash),
         token_version = token_version + case when $5::text is null then 0 else 1 end,
         puede_vender_mayorista = $7, paneles_venta = $8
       where id = $6
       returning ${SELECT_SEGURO}`,
      [d.nombre, d.rol, d.sucursal_id, d.activo, passwordHash, id, d.puede_vender_mayorista, d.paneles_venta]
    );
    if (!rows[0]) {
      return res.status(404).json({ error: 'Usuario no encontrado' });
    }
    if (passwordHash) {
      registrarAuditoriaGlobal({
        tipo: 'cambio_password',
        usuario_id: id,
        email: rows[0].email,
        rol: rows[0].rol,
        ip: req.ip ?? null,
        detalle: `Reseteada por ${req.usuario!.nombre} (${req.usuario!.rol})`,
      });
    }
    res.json(rows[0]);
  } catch (err) {
    console.error('Error actualizando usuario:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
