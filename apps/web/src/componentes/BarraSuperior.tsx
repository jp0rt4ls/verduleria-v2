import { useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { apiFetch } from '../api/cliente';
import { useAuth } from '../auth/AuthContext';
import { Modal } from './Modal';

// `extra` es opcional (S2): un indicador de estado propio de la pantalla
// (p. ej. "Sin conexión" del Camionero) que se muestra antes del nombre de
// usuario. Sin `extra`, la barra queda idéntica a como estaba en S0/S1.
export function BarraSuperior({ titulo, extra }: { titulo: string; extra?: ReactNode }) {
  const { usuario, token, logout } = useAuth();
  // Demo pública: la sesión de demo no tiene contraseña que cambiar.
  const esDemo = token?.startsWith('demo-') ?? false;
  const navigate = useNavigate();
  const [mostrarCuenta, setMostrarCuenta] = useState(false);

  function salir() {
    logout();
    navigate('/login', { replace: true });
  }

  return (
    <header className="barra-superior">
      <img src="/logo/logo.svg" alt="Verdulería Ejemplo" className="barra-superior__logo" />
      <span className="barra-superior__titulo">{titulo}</span>
      {extra}
      {esDemo && <span className="barra-superior__demo">Demo · datos inventados</span>}
      <span className="barra-superior__usuario">{usuario?.nombre}</span>
      {!esDemo && (
        <button type="button" className="btn btn-secundario" onClick={() => setMostrarCuenta(true)}>
          Mi cuenta
        </button>
      )}
      <button type="button" className="btn btn-secundario" onClick={salir}>
        {esDemo ? 'Cambiar usuario' : 'Salir'}
      </button>
      {mostrarCuenta && <ModalMiCuenta onCerrar={() => setMostrarCuenta(false)} />}
    </header>
  );
}

// F5 · Punto 6: cualquier usuario cambia su propia contraseña acá (pide la
// actual + la nueva, mínimo 8 caracteres). El reset de la contraseña de
// OTRO usuario (Dueño/Admin desde Usuarios) es un camino aparte, en la API.
function ModalMiCuenta({ onCerrar }: { onCerrar: () => void }) {
  const [passwordActual, setPasswordActual] = useState('');
  const [passwordNueva, setPasswordNueva] = useState('');
  const [passwordNuevaRepetida, setPasswordNuevaRepetida] = useState('');
  const [error, setError] = useState('');
  const [exito, setExito] = useState(false);
  const [guardando, setGuardando] = useState(false);

  async function guardar(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (passwordNueva.length < 8) {
      setError('La contraseña nueva tiene que tener al menos 8 caracteres');
      return;
    }
    if (passwordNueva !== passwordNuevaRepetida) {
      setError('Las contraseñas nuevas no coinciden');
      return;
    }
    setGuardando(true);
    try {
      await apiFetch('/api/usuarios/me/password', {
        method: 'PUT',
        body: JSON.stringify({ passwordActual, passwordNueva }),
      });
      setExito(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo cambiar la contraseña');
    } finally {
      setGuardando(false);
    }
  }

  return (
    <Modal titulo="Mi cuenta" onCerrar={onCerrar}>
      {exito ? (
        <div className="form-panel">
          <p>Contraseña actualizada.</p>
          <div className="form-panel__acciones">
            <button type="button" className="btn btn-principal" onClick={onCerrar}>
              Cerrar
            </button>
          </div>
        </div>
      ) : (
        <form className="form-panel" onSubmit={guardar}>
          <label>
            Contraseña actual
            <input
              type="password"
              value={passwordActual}
              onChange={(e) => setPasswordActual(e.target.value)}
              autoComplete="current-password"
              required
            />
          </label>
          <label>
            Contraseña nueva
            <input
              type="password"
              value={passwordNueva}
              onChange={(e) => setPasswordNueva(e.target.value)}
              autoComplete="new-password"
              minLength={8}
              required
            />
          </label>
          <label>
            Repetir contraseña nueva
            <input
              type="password"
              value={passwordNuevaRepetida}
              onChange={(e) => setPasswordNuevaRepetida(e.target.value)}
              autoComplete="new-password"
              minLength={8}
              required
            />
          </label>
          {error && <p className="texto-error">{error}</p>}
          <div className="form-panel__acciones">
            <button type="button" className="btn btn-secundario" onClick={onCerrar}>
              Cancelar
            </button>
            <button type="submit" className="btn btn-principal" disabled={guardando}>
              {guardando ? 'Guardando…' : 'Guardar'}
            </button>
          </div>
        </form>
      )}
    </Modal>
  );
}
