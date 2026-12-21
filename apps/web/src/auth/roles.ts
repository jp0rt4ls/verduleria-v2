export type Rol =
  | 'dueno'
  | 'admin'
  | 'cajero'
  | 'encargada'
  | 'vendedora'
  | 'repartidor'
  | 'camionero'
  // F7 · Punto 3: rol de solo lectura para el televisor de la sala
  // administrativa. Sin menú, sin plata, sin costos — solo /tv.
  | 'tv';

// A qué ruta cae cada rol después de loguearse (y adónde lo mandamos si
// intenta entrar a una pantalla que no es la suya).
export const RUTA_POR_ROL: Record<Rol, string> = {
  dueno: '/tablero',
  admin: '/tablero',
  cajero: '/caja',
  encargada: '/sucursal',
  vendedora: '/mostrador',
  repartidor: '/reparto',
  camionero: '/compra',
  tv: '/tv',
};

// Color de borde por rol (marca: assets/verduleria-tokens.css). Dueño no tiene
// token propio — comparte el verde de Admin, que es el color principal de marca.
// `tv` no tiene pantalla con borde por rol (sin menú, sin panel-seccion): el
// valor de acá nunca se pinta, pero el tipo exige una entrada para cada rol.
export const COLOR_ROL: Record<Rol, string> = {
  dueno: 'var(--rol-admin)',
  admin: 'var(--rol-admin)',
  cajero: 'var(--rol-cajero)',
  encargada: 'var(--rol-encargada)',
  vendedora: 'var(--rol-vendedora)',
  repartidor: 'var(--rol-repartidor)',
  camionero: 'var(--rol-camionero)',
  tv: 'var(--dtinta2)',
};

export const NOMBRE_ROL: Record<Rol, string> = {
  dueno: 'dueño',
  admin: 'admin',
  cajero: 'cajero',
  encargada: 'encargada',
  vendedora: 'vendedora',
  repartidor: 'repartidor',
  camionero: 'camionero',
  tv: 'televisor',
};
