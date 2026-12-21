import { useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import TableroGeneral from './tablero/TableroGeneral';
import TableroVentas from './tablero/TableroVentas';

type SubTablero = 'ventas' | 'general';

// S11 · Tablero del Dueño/Admin: "dos tableros, Ventas y General" (paquete),
// como pestañas dentro de la misma pantalla — la entrada "Inicio" del menú
// de TableroLayout ya apunta acá, no hacía falta agregar dos rutas nuevas.
export default function Tablero() {
  const { usuario } = useAuth();
  const [tab, setTab] = useState<SubTablero>('ventas');
  if (!usuario) return null;

  return (
    <div>
      <div className="tablero-subtabs">
        <button
          type="button"
          className={`tablero-subtabs__item${tab === 'ventas' ? ' tablero-subtabs__item--activo' : ''}`}
          onClick={() => setTab('ventas')}
        >
          Ventas
        </button>
        <button
          type="button"
          className={`tablero-subtabs__item${tab === 'general' ? ' tablero-subtabs__item--activo' : ''}`}
          onClick={() => setTab('general')}
        >
          General
        </button>
      </div>
      {tab === 'ventas' ? <TableroVentas /> : <TableroGeneral />}
    </div>
  );
}
