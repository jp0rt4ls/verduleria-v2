// Módulo de almacenamiento de adjuntos (fotos de ticket, remito, etc.).
//
// Fase 1: los archivos viven en la propia base (tabla `adjuntos`, columna
// `datos` bytea). Ninguna ruta toca esa tabla directamente: todas pasan por
// `guardar()` / `obtener()` de este módulo, así que el día que se cambie a
// Supabase Storage (o disco del servidor) alcanza con reescribir estas dos
// funciones sin tocar `routes/compras.ts` ni ningún otro lugar que las use.
import type { Pool, PoolClient } from 'pg';
import { pool } from './db';

export interface GuardarAdjuntoInput {
  entidad: string;
  entidad_id: number;
  nombre: string;
  mime: string;
  buffer: Buffer;
  usuario_id: number;
}

export interface AdjuntoGuardado {
  nombre: string;
  mime: string;
  datos: Buffer;
}

/**
 * Guarda un adjunto y devuelve su id.
 *
 * `ejecutor` es opcional y solo existe para poder insertar el adjunto dentro
 * de la misma transacción que la fila que lo referencia (ver
 * routes/compras.ts); si no se pasa, usa el pool normal. No forma parte del
 * contrato hacia afuera: quien llama a `guardar()` sin transacción no lo usa.
 */
export async function guardar(
  input: GuardarAdjuntoInput,
  ejecutor: Pool | PoolClient = pool
): Promise<number> {
  const { rows } = await ejecutor.query(
    `insert into adjuntos (entidad, entidad_id, nombre, mime, datos, subido_por)
     values ($1, $2, $3, $4, $5, $6)
     returning id`,
    [input.entidad, input.entidad_id, input.nombre, input.mime, input.buffer, input.usuario_id]
  );
  return rows[0].id;
}

export async function obtener(id: number): Promise<AdjuntoGuardado | null> {
  const { rows } = await pool.query('select nombre, mime, datos from adjuntos where id = $1', [id]);
  return rows[0] ?? null;
}
