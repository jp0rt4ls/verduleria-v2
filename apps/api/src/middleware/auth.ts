import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { MODO_DEMO, pool } from '../db';

export interface UsuarioJWT {
  id: number;
  nombre: string;
  rol: string;
  sucursal_id: number | null;
  // SEC1 · Punto 3: versión de token, copiada de usuarios.token_version al
  // loguearse. Se revalida contra la base en cada pedido — si no coincide,
  // la contraseña cambió después de emitirse este token y ya no sirve.
  tv: number;
  // F7 · Punto 1: el mayorista ya no es un rol, es un permiso del usuario.
  puede_vender_mayorista: boolean;
  paneles_venta: string;
}

// SEC1 · Punto 3: la mayoría de los roles operan en el día a día de una
// sucursal (mostrador, reparto, camión) — 12h alcanza y de sobra, y limita
// la ventana de un token robado o de un dispositivo perdido. Dueño/Admin
// suelen dejar el Tablero abierto todo el día en la oficina, sesión más
// larga (7d) para no pedirles login constantemente. F7 · Punto 3: `tv` se
// suma acá por el mismo motivo que antes tenía sesión larga con rol `dueno`
// — el televisor de la sala administrativa queda prendido todo el día.
const ROLES_SESION_LARGA = new Set(['dueno', 'admin', 'tv']);
// Tipado explícito como '12h' | '7d' (no `string` general): es lo que pide
// la firma de `jsonwebtoken` para `expiresIn` en las versiones nuevas de
// @types/jsonwebtoken (StringValue, un literal, no cualquier string).
export function expiracionParaRol(rol: string): '12h' | '7d' {
  return ROLES_SESION_LARGA.has(rol) ? '7d' : '12h';
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      usuario?: UsuarioJWT;
    }
  }
}

function extraerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice('Bearer '.length).trim();
}

// Demo pública (sin DATABASE_URL): no hay login. El "token" es `demo-<id>`
// y solo identifica qué usuario de ejemplo eligió el visitante. Fuera del
// modo demo este camino no existe y todo token tiene que ser un JWT firmado.
async function verificarToken(token: string): Promise<UsuarioJWT> {
  if (MODO_DEMO && /^demo-\d+$/.test(token)) {
    const { rows } = await pool.query(
      `select id, nombre, rol, sucursal_id, token_version as tv, puede_vender_mayorista, paneles_venta
       from usuarios where id = $1 and activo`,
      [Number(token.slice(5))]
    );
    if (!rows[0]) throw new Error('usuario de demo inexistente');
    return rows[0] as UsuarioJWT;
  }
  return jwt.verify(token, secretoJWT()) as UsuarioJWT;
}

function secretoJWT(): string {
  return process.env.JWT_SECRET || 'solo-desarrollo-local';
}

/**
 * Middleware de autenticación + autorización por rol.
 * Sin roles => solo exige un token válido.
 * Con roles => además exige que req.usuario.rol esté en la lista.
 *
 * SEC1 · Punto 3: además de verificar la firma/vencimiento del JWT, confirma
 * que su claim `tv` (token_version) todavía coincide con
 * usuarios.token_version — si alguien cambió esa contraseña después de que
 * se emitió este token (el propio usuario, o un reseteo de Dueño/Admin), el
 * token queda muerto al toque, sin esperar a que venza solo.
 */
export function requiereRol(...roles: string[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const token = extraerToken(req);
    if (!token) {
      return res.status(401).json({ error: 'No autenticado' });
    }
    let payload: UsuarioJWT;
    try {
      payload = await verificarToken(token);
    } catch {
      return res.status(401).json({ error: 'Token inválido o vencido' });
    }
    try {
      const { rows } = await pool.query<{ token_version: number }>(
        'select token_version from usuarios where id = $1',
        [payload.id]
      );
      const tokenVersionActual = rows[0]?.token_version;
      if (tokenVersionActual === undefined || tokenVersionActual !== payload.tv) {
        return res.status(401).json({ error: 'Token inválido o vencido' });
      }
    } catch (err) {
      console.error('Error verificando token_version:', err);
      return res.status(500).json({ error: 'Error interno' });
    }
    req.usuario = payload;
    if (roles.length > 0 && !roles.includes(payload.rol)) {
      return res.status(403).json({ error: 'No autorizado para este rol' });
    }
    return next();
  };
}

// C2 · Tablero TV: `/tv?token=…` se abre en un televisor sin sesión
// (docs/03-mapping.md, Fase 5). El token de solo lectura vive en
// `configuracion` (clave `tv_token`, generado desde Tablero → Configuración,
// PUT /api/configuracion/tv_token) — no es un JWT, no vence, no identifica a
// nadie: solo prueba que quien pide los datos conoce el token que el Dueño
// generó y le puso al televisor. Se compara contra la base en cada pedido
// (no contra una constante en memoria) para que "generar un token nuevo"
// invalide el anterior al toque, sin reiniciar la API.
async function tokenTvValido(token: string): Promise<boolean> {
  const { rows } = await pool.query<{ valor: string }>(
    `select valor from configuracion where clave = 'tv_token'`
  );
  const guardado = rows[0]?.valor;
  return !!guardado && guardado === token;
}

/**
 * Middleware de `/tv` (C2): deja pasar a quien tenga un JWT válido con un rol
 * habilitado (Dueño/Admin logueado, navegando desde el Tablero) O a quien
 * mande `?token=` igual al `tv_token` de `configuracion` (el televisor, sin
 * sesión). Ninguno de los dos → 401, como pide la VERIFICACIÓN del paquete
 * ("Sin token y sin sesión → 401"). Un JWT presente pero vencido/de otro rol
 * no corta la cadena: todavía puede colar por el token de TV (p. ej. un
 * navegador con un login viejo abriendo `/tv?token=…`).
 */
export function requiereRolOTokenTv(...roles: string[]) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const jwtToken = extraerToken(req);
    if (jwtToken) {
      try {
        const payload = await verificarToken(jwtToken);
        if (roles.length === 0 || roles.includes(payload.rol)) {
          const { rows } = await pool.query<{ token_version: number }>(
            'select token_version from usuarios where id = $1',
            [payload.id]
          );
          if (rows[0]?.token_version === payload.tv) {
            req.usuario = payload;
            return next();
          }
        }
      } catch {
        // Token inválido/vencido/token_version desactualizado: sigue probando el token de TV.
      }
    }

    const tvToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    if (tvToken) {
      try {
        if (await tokenTvValido(tvToken)) {
          return next();
        }
      } catch (err) {
        console.error('Error validando el token de /tv:', err);
        return res.status(500).json({ error: 'Error interno' });
      }
    }

    return res.status(401).json({ error: 'No autenticado' });
  };
}

export { secretoJWT };
