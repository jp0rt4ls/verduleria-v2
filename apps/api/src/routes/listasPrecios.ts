import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

// F4 [#5]: historial de la Lista de precios (R4). El PDF y la imagen ya
// vienen generados desde el navegador (mismo canvas de siempre, ver
// apps/web/src/utilidades/listaPrecios.ts) — acá solo se guardan los bytes
// tal cual, para poder volver a bajar una lista anterior sin rearmarla.
const ROLES = ['dueno', 'admin'] as const;

// Un PDF/imagen de una lista con muchos productos pesa más que una foto de
// ticket (3 MB de S2/S8): 10 MB da margen para las ~250 filas del catálogo
// real sin acercarse al límite de apps/api/src/app.ts (10 MB).
const MAX_ARCHIVO_BYTES = 10 * 1024 * 1024;

const archivoSchema = z.object({
  mime: z.string().trim().min(1),
  datos_base64: z.string().min(1),
});

const crearSchema = z.object({
  fecha: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida'),
  productos_json: z
    .array(
      z.object({
        id: z.number().int().positive(),
        nombre: z.string().trim().min(1),
      })
    )
    .min(1, 'Elegí al menos un producto'),
  pdf: archivoSchema,
  imagen: archivoSchema,
});

// GET /api/listas-precios — historial, más nueva primero. Solo cabecera
// (sin los bytes): la pantalla pide el PDF/imagen puntual recién al tocar
// "Descargar".
router.get('/', requiereRol(...ROLES), async (_req, res) => {
  try {
    const { rows } = await pool.query(
      `select l.id, l.fecha, l.generada_por, u.nombre as generada_por_nombre,
              jsonb_array_length(l.productos_json) as cantidad_productos, l.creado_en
         from listas_precios l
         join usuarios u on u.id = l.generada_por
         order by l.fecha desc, l.id desc`
    );
    res.json(rows);
  } catch (err) {
    console.error('Error listando el historial de listas de precios:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// POST /api/listas-precios — "Guardar en historial" desde ListaPrecios.tsx.
router.post('/', requiereRol(...ROLES), async (req, res) => {
  const parsed = crearSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;

  let pdfBuffer: Buffer;
  let imagenBuffer: Buffer;
  try {
    pdfBuffer = Buffer.from(d.pdf.datos_base64, 'base64');
    imagenBuffer = Buffer.from(d.imagen.datos_base64, 'base64');
  } catch {
    return res.status(400).json({ error: 'El PDF o la imagen no son válidos' });
  }
  if (pdfBuffer.length === 0 || imagenBuffer.length === 0) {
    return res.status(400).json({ error: 'El PDF o la imagen están vacíos' });
  }
  if (pdfBuffer.length > MAX_ARCHIVO_BYTES || imagenBuffer.length > MAX_ARCHIVO_BYTES) {
    return res.status(400).json({ error: 'El PDF o la imagen no pueden pesar más de 10 MB' });
  }

  try {
    const { rows } = await pool.query<{ id: number; fecha: string; creado_en: string }>(
      `insert into listas_precios (fecha, generada_por, productos_json, pdf, imagen)
       values ($1, $2, $3, $4, $5)
       returning id, fecha, creado_en`,
      [d.fecha, req.usuario!.id, JSON.stringify(d.productos_json), pdfBuffer, imagenBuffer]
    );
    res.status(201).json({
      id: rows[0].id,
      fecha: rows[0].fecha,
      creado_en: rows[0].creado_en,
      cantidad_productos: d.productos_json.length,
    });
  } catch (err) {
    console.error('Error guardando la lista de precios en el historial:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

// GET /api/listas-precios/:id/pdf y /imagen — bytes tal cual, mismo criterio
// que apps/api/src/routes/adjuntos.ts.
router.get('/:id/pdf', requiereRol(...ROLES), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  try {
    const { rows } = await pool.query<{ pdf: Buffer }>('select pdf from listas_precios where id = $1', [id]);
    if (!rows[0]) {
      return res.status(404).json({ error: 'No encontrada' });
    }
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.type('application/pdf').send(rows[0].pdf);
  } catch (err) {
    console.error('Error leyendo el PDF de la lista de precios:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

router.get('/:id/imagen', requiereRol(...ROLES), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  try {
    const { rows } = await pool.query<{ imagen: Buffer }>('select imagen from listas_precios where id = $1', [id]);
    if (!rows[0]) {
      return res.status(404).json({ error: 'No encontrada' });
    }
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.type('image/png').send(rows[0].imagen);
  } catch (err) {
    console.error('Error leyendo la imagen de la lista de precios:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

export default router;
