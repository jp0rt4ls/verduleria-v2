// Carga los datos base de db/seed (sucursales, usuarios, productos y
// proveedores). Todo es inventado. La usan `npm run db:seed` (contra un
// Postgres real) y la base en memoria de las pruebas y la demo.
//
// Las contraseñas NO están en el repo: si se pasa `password` (por ejemplo
// SEED_PASSWORD en el .env), todos los usuarios de ejemplo quedan con esa
// contraseña; si no, quedan con una contraseña al azar que nadie conoce.
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const SEED = path.resolve(__dirname, '../../../../db/seed');

interface Ejecutor {
  query: (texto: string, valores?: unknown[]) => Promise<{ rows: any[]; rowCount: number | null }>;
}

function leer<T>(archivo: string): T {
  return JSON.parse(fs.readFileSync(path.join(SEED, archivo), 'utf-8')) as T;
}

interface Sucursal { id: number; nombre: string; es_central: boolean; activa: boolean; tipo: string }
interface Usuario {
  nombre: string;
  email: string;
  rol: string;
  sucursal_id: number | null;
  puede_vender_mayorista?: boolean;
  paneles_venta?: string;
}
interface Producto {
  nombre: string;
  unidad_compra: string;
  unidad_venta: string;
  factor_conversion: number;
  precio_costo: number;
  costo_norte: number | null;
  costo_sur: number | null;
  costo_central: number | null;
  ingreso_semanal_bultos: number | null;
  oferta: string | null;
  precio_minorista: number;
  precio_medio_bulto: number | null;
  precio_bulto: number | null;
  precio_deposito: number | null;
  precio_mayorista: number;
  precio_traspaso: number;
  categoria: string | null;
  activo: boolean;
}
interface Proveedor { nombre: string; mercado: string; activo: boolean }

export async function cargarSemilla(db: Ejecutor, password?: string, avisar: (m: string) => void = () => {}) {
  const sucursales = leer<Sucursal[]>('sucursales.json');
  const usuarios = leer<Usuario[]>('usuarios.json');
  const productos = leer<Producto[]>('productos.json');
  const proveedores = leer<Proveedor[]>('proveedores.json');

  avisar(`Cargando ${sucursales.length} sucursales...`);
  for (const s of sucursales) {
    await db.query(
      `insert into sucursales (id, nombre, es_central, activa, tipo)
       values ($1, $2, $3, $4, $5)
       on conflict (id) do update set
         nombre = excluded.nombre, es_central = excluded.es_central,
         activa = excluded.activa, tipo = excluded.tipo`,
      [s.id, s.nombre, s.es_central, s.activa, s.tipo]
    );
  }
  // Para que el próximo INSERT sin id explícito no choque con los ids del seed.
  await db.query(
    `select setval(pg_get_serial_sequence('sucursales', 'id'), greatest((select max(id) from sucursales), 1))`
  );

  avisar(`Cargando ${usuarios.length} usuarios...`);
  const clave = password || crypto.randomBytes(24).toString('base64url');
  const hash = await bcrypt.hash(clave, 10);
  for (const u of usuarios) {
    await db.query(
      `insert into usuarios (nombre, email, password_hash, rol, sucursal_id, activo, puede_vender_mayorista, paneles_venta)
       values ($1, $2, $3, $4, $5, true, $6, $7)
       on conflict (email) do update set
         nombre = excluded.nombre, password_hash = excluded.password_hash, rol = excluded.rol,
         sucursal_id = excluded.sucursal_id, activo = true,
         puede_vender_mayorista = excluded.puede_vender_mayorista, paneles_venta = excluded.paneles_venta`,
      [u.nombre, u.email, hash, u.rol, u.sucursal_id, u.puede_vender_mayorista ?? false, u.paneles_venta ?? 'minorista']
    );
  }

  avisar(`Cargando ${productos.length} productos...`);
  for (const p of productos) {
    await db.query(
      `insert into productos
         (nombre, unidad_compra, unidad_venta, factor_conversion, precio_costo, precio_minorista,
          precio_mayorista, precio_traspaso, precio_medio_bulto, precio_bulto, precio_deposito,
          oferta, categoria, ingreso_semanal_bultos, costo_norte, costo_sur, costo_central, activo)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)
       on conflict (nombre) do update set
         unidad_compra = excluded.unidad_compra, unidad_venta = excluded.unidad_venta,
         factor_conversion = excluded.factor_conversion, precio_costo = excluded.precio_costo,
         precio_minorista = excluded.precio_minorista, precio_mayorista = excluded.precio_mayorista,
         precio_traspaso = excluded.precio_traspaso, precio_medio_bulto = excluded.precio_medio_bulto,
         precio_bulto = excluded.precio_bulto, precio_deposito = excluded.precio_deposito,
         oferta = excluded.oferta, categoria = excluded.categoria,
         ingreso_semanal_bultos = excluded.ingreso_semanal_bultos, costo_norte = excluded.costo_norte,
         costo_sur = excluded.costo_sur, costo_central = excluded.costo_central, activo = excluded.activo`,
      [
        p.nombre, p.unidad_compra, p.unidad_venta, p.factor_conversion, p.precio_costo, p.precio_minorista,
        p.precio_mayorista, p.precio_traspaso, p.precio_medio_bulto, p.precio_bulto, p.precio_deposito,
        p.oferta, p.categoria, p.ingreso_semanal_bultos, p.costo_norte, p.costo_sur, p.costo_central, p.activo,
      ]
    );
  }

  avisar(`Cargando ${proveedores.length} proveedores...`);
  for (const pr of proveedores) {
    await db.query(
      `insert into proveedores (nombre, mercado, activo) values ($1, $2, $3)
       on conflict (nombre) do update set mercado = excluded.mercado, activo = excluded.activo`,
      [pr.nombre, pr.mercado, pr.activo]
    );
  }
}
