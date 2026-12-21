import { type FormEvent, useEffect, useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../auth/AuthContext';
import { RUTA_POR_ROL } from '../auth/roles';

export default function Login() {
  const { usuario, login, entrarDemo } = useAuth();
  // Demo pública: la API devuelve los usuarios de ejemplo y se entra con uno
  // de ellos, sin contraseña. Con una base real esta ruta da 404 y queda el
  // formulario de siempre.
  const [demo, setDemo] = useState<UsuarioDemo[] | null>(null);
  useEffect(() => {
    fetch('/api/auth/demo')
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { usuarios: UsuarioDemo[] } | null) => setDemo(d?.usuarios ?? null))
      .catch(() => setDemo(null));
  }, []);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  if (usuario) {
    return <Navigate to={RUTA_POR_ROL[usuario.rol]} replace />;
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');
    setEnviando(true);
    try {
      await login(email, password);
    } catch (err) {
      // F5 · Punto 4: 401 → mal usuario/contraseña; cualquier otra cosa
      // (servidor caído, sin internet) → avisar que es un problema del sistema.
      setError(
        err instanceof Error && err.message === 'credenciales'
          ? 'Email o contraseña incorrectos'
          : 'No se pudo conectar con el sistema. Avisá al administrador.'
      );
    } finally {
      setEnviando(false);
    }
  }

  async function elegir(id: number) {
    setError('');
    setEnviando(true);
    try {
      await entrarDemo(id);
    } catch {
      setError('No se pudo conectar con el sistema.');
    } finally {
      setEnviando(false);
    }
  }

  if (demo) {
    return (
      <div className="pantalla-login">
        <div className="pantalla-login__logo-wrap">
          <img src="/logo/logo.svg" alt="Verdulería Ejemplo" className="pantalla-login__logo" />
        </div>
        <div className="pantalla-login__form pantalla-login__demo">
          <p className="pantalla-login__demo-aviso">
            Demo con datos inventados. Elegí con qué usuario entrar: cada uno ve las pantallas de su rol.
            Podés recorrer todo, pero no se guardan cambios.
          </p>
          <div className="pantalla-login__demo-lista">
            {demo
              .filter((u) => u.rol !== 'tv')
              .map((u) => (
                <button
                  key={u.id}
                  type="button"
                  className="pantalla-login__demo-usuario"
                  disabled={enviando}
                  onClick={() => elegir(u.id)}
                >
                  <strong>{u.nombre}</strong>
                  <span>{NOMBRE_ROL[u.rol] ?? u.rol}{u.sucursal ? ` · ${u.sucursal}` : ''}</span>
                </button>
              ))}
          </div>
          {error && <p className="pantalla-login__error">{error}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="pantalla-login">
      <div className="pantalla-login__logo-wrap">
        <img src="/logo/logo.svg" alt="Verdulería Ejemplo" className="pantalla-login__logo" />
      </div>
      <form className="pantalla-login__form" onSubmit={onSubmit}>
        <label>
          Email
          <input
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="username"
            required
          />
        </label>
        <label>
          Contraseña
          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            required
          />
        </label>
        {error && <p className="pantalla-login__error">{error}</p>}
        <button type="submit" className="btn btn-principal btn-xl" disabled={enviando}>
          {enviando ? 'Entrando…' : 'Entrar'}
        </button>
      </form>
    </div>
  );
}

interface UsuarioDemo {
  id: number;
  nombre: string;
  rol: string;
  sucursal: string | null;
}

const NOMBRE_ROL: Record<string, string> = {
  dueno: 'Dueño',
  admin: 'Administración',
  cajero: 'Caja general',
  encargada: 'Encargada de local',
  vendedora: 'Vendedora',
  camionero: 'Camionero (compras)',
  repartidor: 'Repartidor',
};
