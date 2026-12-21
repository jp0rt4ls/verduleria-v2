import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from './AuthContext';
import { RUTA_POR_ROL, type Rol } from './roles';

export function RutaProtegida({ roles, children }: { roles: Rol[]; children: ReactNode }) {
  const { usuario, cargando } = useAuth();

  if (cargando) return null;

  if (!usuario) {
    return <Navigate to="/login" replace />;
  }

  if (!roles.includes(usuario.rol)) {
    // El rol no corresponde a esta pantalla: lo mandamos a la suya.
    return <Navigate to={RUTA_POR_ROL[usuario.rol]} replace />;
  }

  return <>{children}</>;
}
