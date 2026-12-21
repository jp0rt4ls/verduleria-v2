import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db';
import { requiereRol } from '../middleware/auth';

const router = Router();

// Todos los roles operativos necesitan leer el maestro de productos desde
// S2 en adelante (compra, validación, venta, transferencias). Solo
// dueño/admin pueden dar de alta o editar.
const LECTURA_ROLES = [
  'dueno',
  'admin',
  'cajero',
  'encargada',
  'vendedora',
  'repartidor',
  'camionero',
] as const;

const CAMPOS_PRECIO = [
  'precio_costo',
  'precio_minorista',
  'precio_mayorista',
  'precio_traspaso',
  'precio_medio_bulto',
  'precio_bulto',
  'precio_deposito',
] as const;

const productoSchema = z.object({
  nombre: z.string().trim().min(1, 'El nombre es obligatorio'),
  unidad_compra: z.string().trim().min(1, 'La unidad de compra es obligatoria'),
  unidad_venta: z.string().trim().min(1, 'La unidad de venta es obligatoria'),
  factor_conversion: z.number().positive('El factor de conversión tiene que ser mayor a cero'),
  precio_costo: z.number().nonnegative('El costo no puede ser negativo'),
  precio_minorista: z.number().nonnegative('El precio minorista no puede ser negativo'),
  precio_mayorista: z.number().nonnegative('El precio mayorista no puede ser negativo'),
  precio_traspaso: z.number().nonnegative('El precio de traspaso no puede ser negativo'),
  // Precios de la base de productos (½ bulto, bulto, depósito) y la
  // oferta: no todos los productos los tienen, quedan null si no se cargan.
  precio_medio_bulto: z.number().nonnegative('El precio de ½ bulto no puede ser negativo').nullable().optional(),
  precio_bulto: z.number().nonnegative('El precio de bulto no puede ser negativo').nullable().optional(),
  precio_deposito: z.number().nonnegative('El precio de depósito no puede ser negativo').nullable().optional(),
  oferta: z.string().trim().nullable().optional(),
  activo: z.boolean().optional(),
});

router.get('/', requiereRol(...LECTURA_ROLES), async (_req, res) => {
  try {
    const { rows } = await pool.query('select * from productos order by nombre');
    res.json(rows);
  } catch (err) {
    console.error('Error listando productos:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

router.get('/:id/historial', requiereRol('dueno', 'admin'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  try {
    const { rows } = await pool.query(
      `select h.id, h.producto_id, h.campo, h.valor_anterior, h.valor_nuevo, h.fecha_hora,
              h.usuario_id, u.nombre as usuario_nombre
       from precios_historial h
       join usuarios u on u.id = h.usuario_id
       where h.producto_id = $1
       order by h.fecha_hora desc, h.id desc`,
      [id]
    );
    res.json(rows);
  } catch (err) {
    console.error('Error listando historial de precios:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

router.post('/', requiereRol('dueno', 'admin'), async (req, res) => {
  const parsed = productoSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  try {
    const { rows } = await pool.query(
      `insert into productos
         (nombre, unidad_compra, unidad_venta, factor_conversion, precio_costo, precio_minorista, precio_mayorista, precio_traspaso,
          precio_medio_bulto, precio_bulto, precio_deposito, oferta, activo, creado_por)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       returning *`,
      [
        d.nombre,
        d.unidad_compra,
        d.unidad_venta,
        d.factor_conversion,
        d.precio_costo,
        d.precio_minorista,
        d.precio_mayorista,
        d.precio_traspaso,
        d.precio_medio_bulto ?? null,
        d.precio_bulto ?? null,
        d.precio_deposito ?? null,
        d.oferta ?? null,
        d.activo ?? true,
        usuarioId,
      ]
    );
    res.status(201).json(rows[0]);
  } catch (err: unknown) {
    if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
      return res.status(409).json({ error: 'Ya existe un producto con ese nombre' });
    }
    console.error('Error creando producto:', err);
    res.status(500).json({ error: 'Error interno' });
  }
});

router.put('/:id', requiereRol('dueno', 'admin'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) {
    return res.status(400).json({ error: 'id inválido' });
  }
  const parsed = productoSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Datos inválidos' });
  }
  const d = parsed.data;
  const usuarioId = req.usuario!.id;

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const actualRes = await client.query('select * from productos where id = $1 for update', [id]);
    const actual = actualRes.rows[0];
    if (!actual) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Producto no encontrado' });
    }

    await client.query(
      `update productos set
         nombre = $1, unidad_compra = $2, unidad_venta = $3, factor_conversion = $4,
         precio_costo = $5, precio_minorista = $6, precio_mayorista = $7, precio_traspaso = $8,
         precio_medio_bulto = $9, precio_bulto = $10, precio_deposito = $11, oferta = $12,
         activo = $13
       where id = $14`,
      [
        d.nombre,
        d.unidad_compra,
        d.unidad_venta,
        d.factor_conversion,
        d.precio_costo,
        d.precio_minorista,
        d.precio_mayorista,
        d.precio_traspaso,
        d.precio_medio_bulto ?? null,
        d.precio_bulto ?? null,
        d.precio_deposito ?? null,
        d.oferta ?? null,
        d.activo ?? actual.activo,
        id,
      ]
    );

    // Historial: una fila por cada campo de precio que efectivamente cambió.
    // Los precios nuevos (½ bulto, bulto, depósito) pueden ser null si el
    // producto no tiene ese precio: se tratan como 0 para la comparación.
    for (const campo of CAMPOS_PRECIO) {
      const anterior = Number(actual[campo] ?? 0);
      const nuevo = Number(d[campo] ?? 0);
      if (anterior !== nuevo) {
        await client.query(
          `insert into precios_historial (producto_id, campo, valor_anterior, valor_nuevo, usuario_id)
           values ($1, $2, $3, $4, $5)`,
          [id, campo, anterior, nuevo, usuarioId]
        );
      }
    }

    await client.query('COMMIT');

    const { rows } = await pool.query('select * from productos where id = $1', [id]);
    res.json(rows[0]);
  } catch (err: unknown) {
    await client.query('ROLLBACK');
    if (err && typeof err === 'object' && 'code' in err && err.code === '23505') {
      return res.status(409).json({ error: 'Ya existe un producto con ese nombre' });
    }
    console.error('Error actualizando producto:', err);
    res.status(500).json({ error: 'Error interno' });
  } finally {
    client.release();
  }
});

export default router;
