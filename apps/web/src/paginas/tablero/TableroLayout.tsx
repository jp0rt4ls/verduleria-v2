import { useState } from 'react';
import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { BarraSuperior } from '../../componentes/BarraSuperior';
import { SueloOscuro } from '../../layouts/SueloOscuro';

interface ItemMenu {
  to: string;
  end: boolean;
  texto: string;
}

interface GrupoMenu {
  titulo: string;
  items: ItemMenu[];
}

// F5 · Punto 2: 18 secciones + Inicio ya no entran en una sola fila sin
// scroll horizontal — se agrupan en 5 menús desplegables. "Inicio" queda
// suelto, como primer ítem, fuera de cualquier grupo.
const GRUPOS: GrupoMenu[] = [
  {
    titulo: 'Compras',
    items: [
      { to: '/tablero/compras', end: false, texto: 'Compras' },
      { to: '/tablero/listado-compra', end: false, texto: 'Listado de compra' },
      { to: '/tablero/lista-compra', end: false, texto: 'Lista de compra' },
      { to: '/tablero/proveedores', end: false, texto: 'Proveedores' },
    ],
  },
  {
    titulo: 'Stock y reparto',
    items: [
      { to: '/tablero/stock', end: false, texto: 'Stock' },
      { to: '/tablero/merma', end: false, texto: 'Merma' },
      { to: '/tablero/pedidos-sucursal', end: false, texto: 'Pedidos' },
      { to: '/tablero/transferencias', end: false, texto: 'Transferencias' },
    ],
  },
  {
    titulo: 'Ventas',
    items: [
      { to: '/tablero/clientes', end: false, texto: 'Clientes' },
      { to: '/tablero/pedidos-mayoristas', end: false, texto: 'Pedidos mayoristas' },
      { to: '/tablero/lista-precios', end: false, texto: 'Lista de precios' },
      { to: '/tablero/cierres-caja', end: false, texto: 'Cierres de caja' },
    ],
  },
  {
    titulo: 'Plata',
    items: [
      // C1: misma ruta que "Caja general" (una sola pantalla, sin copia).
      { to: '/caja', end: false, texto: 'Caja general' },
      // "Cuentas corrientes" vive adentro de /caja, pestaña "Caja Central"
      // (S9) — Caja.tsx lee `?tab=` al montar y abre esa pestaña directo.
      { to: '/caja?tab=central', end: false, texto: 'Cuentas corrientes' },
      { to: '/tablero/gastos', end: false, texto: 'Gastos' },
    ],
  },
  {
    titulo: 'Sistema',
    items: [
      { to: '/tablero/productos', end: false, texto: 'Productos' },
      { to: '/tablero/usuarios', end: false, texto: 'Usuarios' },
      { to: '/tablero/configuracion', end: false, texto: 'Configuración' },
      // SEC1 · Punto 5: auditoría de accesos y anulaciones, solo Dueño/Admin.
      { to: '/tablero/accesos', end: false, texto: 'Accesos' },
      // C2: pantalla completa aparte (`/tv`), no una sección anidada.
      { to: '/tv', end: false, texto: 'Tablero TV' },
    ],
  },
];

function itemActivo(pathname: string, item: ItemMenu): boolean {
  const [ruta] = item.to.split('?');
  return item.end ? pathname === ruta : pathname.startsWith(ruta);
}

export default function TableroLayout() {
  const [menuMovilAbierto, setMenuMovilAbierto] = useState(false);
  const location = useLocation();

  return (
    <SueloOscuro>
      <BarraSuperior titulo="Tablero" />
      <nav className="tablero-menu">
        <NavLink
          to="/tablero"
          end
          className={({ isActive }) =>
            `tablero-menu__item${isActive ? ' tablero-menu__item--activo' : ''}`
          }
        >
          Inicio
        </NavLink>

        <button
          type="button"
          className="tablero-menu__hamburguesa"
          aria-label="Abrir menú"
          aria-expanded={menuMovilAbierto}
          onClick={() => setMenuMovilAbierto((v) => !v)}
        >
          ☰
        </button>

        <div className={`tablero-menu__grupos${menuMovilAbierto ? ' tablero-menu__grupos--abierto' : ''}`}>
          {GRUPOS.map((grupo) => {
            const grupoActivo = grupo.items.some((item) => itemActivo(location.pathname, item));
            return (
              <details key={grupo.titulo} className="tablero-menu__grupo">
                <summary
                  className={`tablero-menu__grupo-titulo${grupoActivo ? ' tablero-menu__grupo-titulo--activo' : ''}`}
                >
                  {grupo.titulo}
                </summary>
                <div className="tablero-menu__grupo-items">
                  {grupo.items.map((item) => (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.end}
                      onClick={() => setMenuMovilAbierto(false)}
                      className={`tablero-menu__item${
                        itemActivo(location.pathname, item) ? ' tablero-menu__item--activo' : ''
                      }`}
                    >
                      {item.texto}
                    </NavLink>
                  ))}
                </div>
              </details>
            );
          })}
        </div>
      </nav>
      <main className="contenido contenido--ancho">
        <Outlet />
      </main>
    </SueloOscuro>
  );
}
