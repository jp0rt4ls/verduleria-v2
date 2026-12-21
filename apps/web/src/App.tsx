import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './auth/AuthContext';
import { RutaProtegida } from './auth/RutaProtegida';
import Accesos from './paginas/tablero/Accesos';
import Caja from './paginas/Caja';
import Compra from './paginas/Compra';
import Login from './paginas/Login';
import Mostrador from './paginas/Mostrador';
import Reparto from './paginas/Reparto';
import Sucursal from './paginas/Sucursal';
import Tablero from './paginas/Tablero';
import Tv from './paginas/Tv';
import CierresCaja from './paginas/tablero/CierresCaja';
import Clientes from './paginas/tablero/Clientes';
import Compras from './paginas/tablero/Compras';
import Configuracion from './paginas/tablero/Configuracion';
import Gastos from './paginas/tablero/Gastos';
import ListaCompra from './paginas/tablero/ListaCompra';
import ListadoCompra from './paginas/tablero/ListadoCompra';
import ListaPrecios from './paginas/tablero/ListaPrecios';
import Merma from './paginas/tablero/Merma';
import PedidosMayoristas from './paginas/tablero/PedidosMayoristas';
import PedidosSucursal from './paginas/tablero/PedidosSucursal';
import Productos from './paginas/tablero/Productos';
import Proveedores from './paginas/tablero/Proveedores';
import Stock from './paginas/tablero/Stock';
import TableroLayout from './paginas/tablero/TableroLayout';
import Transferencias from './paginas/tablero/Transferencias';
import Usuarios from './paginas/tablero/Usuarios';

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route
            path="/tablero"
            element={
              <RutaProtegida roles={['dueno', 'admin']}>
                <TableroLayout />
              </RutaProtegida>
            }
          >
            <Route index element={<Tablero />} />
            <Route path="productos" element={<Productos />} />
            <Route path="proveedores" element={<Proveedores />} />
            <Route path="usuarios" element={<Usuarios />} />
            <Route path="compras" element={<Compras />} />
            <Route path="listado-compra" element={<ListadoCompra />} />
            <Route path="lista-compra" element={<ListaCompra />} />
            <Route path="lista-precios" element={<ListaPrecios />} />
            <Route path="pedidos-sucursal" element={<PedidosSucursal />} />
            <Route path="pedidos-mayoristas" element={<PedidosMayoristas />} />
            <Route path="transferencias" element={<Transferencias />} />
            <Route path="stock" element={<Stock />} />
            <Route path="merma" element={<Merma />} />
            <Route path="clientes" element={<Clientes />} />
            <Route path="gastos" element={<Gastos />} />
            <Route path="cierres-caja" element={<CierresCaja />} />
            <Route path="configuracion" element={<Configuracion />} />
            <Route path="accesos" element={<Accesos />} />
          </Route>
          <Route
            // C2: /tv se abre con `?token=` de configuracion.tv_token, SIN
            // sesión (un televisor de la sala administrativa) — no puede ir
            // adentro de <RutaProtegida>, que exige login. Cuando lo abre
            // Dueño/Admin logueado (desde el ítem "Tablero TV" del menú),
            // Tv.tsx igual manda su JWT (apiFetch ya lo hace solo) y la API
            // lo acepta con el mismo criterio (requiereRolOTokenTv). Sin
            // token y sin sesión, la pantalla pide los datos igual y la API
            // responde 401 — Tv.tsx lo muestra como "No autorizado".
            path="/tv"
            element={<Tv />}
          />
          <Route
            path="/caja"
            element={
              // C1: Dueño/Admin ven la misma pantalla que el Cajero, no una
              // copia — mismo componente, mismo estado, misma ruta.
              <RutaProtegida roles={['cajero', 'dueno', 'admin']}>
                <Caja />
              </RutaProtegida>
            }
          />
          <Route
            path="/sucursal"
            element={
              <RutaProtegida roles={['encargada']}>
                <Sucursal />
              </RutaProtegida>
            }
          />
          <Route
            path="/mostrador"
            element={
              <RutaProtegida roles={['vendedora']}>
                <Mostrador />
              </RutaProtegida>
            }
          />
          <Route
            path="/reparto"
            element={
              <RutaProtegida roles={['repartidor']}>
                <Reparto />
              </RutaProtegida>
            }
          />
          <Route
            path="/compra"
            element={
              <RutaProtegida roles={['camionero']}>
                <Compra />
              </RutaProtegida>
            }
          />
          <Route path="*" element={<Navigate to="/login" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}
