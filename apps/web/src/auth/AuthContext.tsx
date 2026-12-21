import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Rol } from './roles';

export interface Usuario {
  id: number;
  nombre: string;
  rol: Rol;
  sucursal_id: number | null;
  // F7 · Punto 1: el mayorista ya no es un rol, es un permiso.
  puede_vender_mayorista: boolean;
  paneles_venta: 'minorista' | 'mayorista' | 'ambos';
}

interface AuthState {
  usuario: Usuario | null;
  token: string | null;
  cargando: boolean;
  login: (email: string, password: string) => Promise<void>;
  // Demo pública: entra como el usuario de ejemplo elegido, sin contraseña.
  entrarDemo: (id: number) => Promise<void>;
  logout: () => void;
}

export const CLAVE_TOKEN = 'verduleria_token';
const CLAVE_USUARIO = 'verduleria_usuario';

const AuthContext = createContext<AuthState | undefined>(undefined);

// SEC1 · Punto 3: renovación silenciosa. Decodificamos el `exp` del JWT a
// mano (base64, sin librería nueva) para saber cuánto le queda — si son
// menos de 2h, pedimos uno nuevo a /api/auth/refresh sin que la persona note
// nada (nadie quiere que la sesión se corte a media venta). Si el token no
// se puede decodificar, no hacemos nada: que falle como corresponda cuando
// de verdad venza.
function segundosParaVencer(token: string): number | null {
  try {
    const partes = token.split('.');
    if (partes.length !== 3) return null;
    const payload = JSON.parse(atob(partes[1].replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: number };
    if (!payload.exp) return null;
    return payload.exp - Math.floor(Date.now() / 1000);
  } catch {
    return null;
  }
}

const DOS_HORAS_SEG = 2 * 60 * 60;
const CADA_10_MIN_MS = 10 * 60 * 1000;

export function AuthProvider({ children }: { children: ReactNode }) {
  const [usuario, setUsuario] = useState<Usuario | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [cargando, setCargando] = useState(true);

  useEffect(() => {
    try {
      const tokenGuardado = localStorage.getItem(CLAVE_TOKEN);
      const usuarioGuardado = localStorage.getItem(CLAVE_USUARIO);
      if (tokenGuardado && usuarioGuardado) {
        setToken(tokenGuardado);
        setUsuario(JSON.parse(usuarioGuardado));
      }
    } finally {
      setCargando(false);
    }
  }, []);

  async function login(email: string, password: string) {
    // F5 · Punto 4: distinguimos "usuario/contraseña mal" (401) de cualquier
    // otro problema (servidor caído, sin internet) — el front decide el
    // mensaje según esto, no según el texto de la respuesta.
    let res: Response;
    try {
      res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
    } catch {
      throw new Error('conexion');
    }

    if (!res.ok) {
      throw new Error(res.status === 401 ? 'credenciales' : 'conexion');
    }

    const data = (await res.json()) as { token: string; usuario: Usuario };
    setToken(data.token);
    setUsuario(data.usuario);
    localStorage.setItem(CLAVE_TOKEN, data.token);
    localStorage.setItem(CLAVE_USUARIO, JSON.stringify(data.usuario));
  }

  async function entrarDemo(id: number) {
    const res = await fetch('/api/auth/demo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    if (!res.ok) throw new Error('conexion');
    const data = (await res.json()) as { token: string; usuario: Usuario };
    setToken(data.token);
    setUsuario(data.usuario);
    localStorage.setItem(CLAVE_TOKEN, data.token);
    localStorage.setItem(CLAVE_USUARIO, JSON.stringify(data.usuario));
  }

  function logout() {
    setToken(null);
    setUsuario(null);
    localStorage.removeItem(CLAVE_TOKEN);
    localStorage.removeItem(CLAVE_USUARIO);
  }

  // SEC1 · Punto 3: cada 10 minutos revisa si al token le quedan menos de 2h
  // y, si es así, pide uno nuevo. Sin esto, a alguien con sesión larga (12h)
  // se le podría cortar en medio de un mostrador lleno.
  useEffect(() => {
    if (!token) return;

    async function renovarSiHaceFalta(tokenActual: string) {
      const restan = segundosParaVencer(tokenActual);
      if (restan === null || restan > DOS_HORAS_SEG) return;
      try {
        const res = await fetch('/api/auth/refresh', {
          method: 'POST',
          headers: { Authorization: `Bearer ${tokenActual}` },
        });
        if (!res.ok) return;
        const data = (await res.json()) as { token: string };
        setToken(data.token);
        localStorage.setItem(CLAVE_TOKEN, data.token);
      } catch {
        // Sin conexión momentánea: se reintenta solo en el próximo chequeo.
      }
    }

    renovarSiHaceFalta(token);
    const intervalo = setInterval(() => renovarSiHaceFalta(token), CADA_10_MIN_MS);
    return () => clearInterval(intervalo);
  }, [token]);

  return (
    <AuthContext.Provider value={{ usuario, token, cargando, login, entrarDemo, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth debe usarse dentro de <AuthProvider>');
  }
  return ctx;
}
