import { type FormEvent, useEffect, useState } from 'react';
import { apiFetch, ApiError } from '../../api/cliente';
import { Modal } from '../../componentes/Modal';
import { Selector } from '../../componentes/Selector';

type Mercado = 'norte' | 'sur' | 'central';

interface Proveedor {
  id: number;
  nombre: string;
  mercado: Mercado;
  activo: boolean;
}

const NOMBRE_MERCADO: Record<Mercado, string> = {
  norte: 'Norte',
  sur: 'Sur',
  central: 'Mercado Central',
};

interface FormProveedor {
  nombre: string;
  mercado: Mercado;
  activo: boolean;
}

const FORM_VACIO: FormProveedor = { nombre: '', mercado: 'norte', activo: true };

export default function Proveedores() {
  const [proveedores, setProveedores] = useState<Proveedor[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  const [editando, setEditando] = useState<Proveedor | null>(null);
  const [mostrarForm, setMostrarForm] = useState(false);
  const [form, setForm] = useState<FormProveedor>(FORM_VACIO);
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState('');

  async function cargar() {
    setCargando(true);
    setError('');
    try {
      const data = await apiFetch<Proveedor[]>('/api/proveedores');
      setProveedores(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los proveedores');
    } finally {
      setCargando(false);
    }
  }

  useEffect(() => {
    cargar();
  }, []);

  function abrirNuevo() {
    setEditando(null);
    setForm(FORM_VACIO);
    setErrorForm('');
    setMostrarForm(true);
  }

  function abrirEditar(p: Proveedor) {
    setEditando(p);
    setForm({ nombre: p.nombre, mercado: p.mercado, activo: p.activo });
    setErrorForm('');
    setMostrarForm(true);
  }

  async function guardar(e: FormEvent) {
    e.preventDefault();
    setErrorForm('');

    const cuerpo = { nombre: form.nombre.trim(), mercado: form.mercado, activo: form.activo };

    setGuardando(true);
    try {
      if (editando) {
        await apiFetch(`/api/proveedores/${editando.id}`, {
          method: 'PUT',
          body: JSON.stringify(cuerpo),
        });
      } else {
        await apiFetch('/api/proveedores', { method: 'POST', body: JSON.stringify(cuerpo) });
      }
      setMostrarForm(false);
      await cargar();
    } catch (err) {
      setErrorForm(err instanceof ApiError ? err.message : 'No se pudo guardar el proveedor');
    } finally {
      setGuardando(false);
    }
  }

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Proveedores</h1>
        <button type="button" className="btn btn-principal" onClick={abrirNuevo}>
          Nuevo
        </button>
      </div>

      {cargando && <p>Cargando…</p>}
      {error && <p className="texto-error">{error}</p>}

      {!cargando && !error && (
        <table className="tabla-numeros">
          <thead>
            <tr>
              <th>Nombre</th>
              <th>Mercado</th>
              <th>Activo</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {proveedores.map((p) => (
              <tr key={p.id} className={p.activo ? undefined : 'fila-inactiva'}>
                <td>{p.nombre}</td>
                <td>{NOMBRE_MERCADO[p.mercado]}</td>
                <td>{p.activo ? 'Sí' : 'No'}</td>
                <td className="tabla__acciones">
                  <button type="button" className="btn btn-secundario" onClick={() => abrirEditar(p)}>
                    Editar
                  </button>
                </td>
              </tr>
            ))}
            {proveedores.length === 0 && (
              <tr>
                <td colSpan={4}>Todavía no hay proveedores cargados.</td>
              </tr>
            )}
          </tbody>
        </table>
      )}

      {mostrarForm && (
        <Modal
          titulo={editando ? 'Editar proveedor' : 'Nuevo proveedor'}
          onCerrar={() => setMostrarForm(false)}
        >
          <form className="form-panel" onSubmit={guardar}>
            <label>
              Nombre
              <input
                value={form.nombre}
                onChange={(e) => setForm({ ...form, nombre: e.target.value })}
                placeholder="Puesto 12 — Norte"
                required
              />
            </label>
            <label>
              Mercado
              <Selector
                value={form.mercado}
                onChange={(e) => setForm({ ...form, mercado: e.target.value as Mercado })}
              >
                <option value="norte">Norte</option>
                <option value="sur">Sur</option>
                <option value="central">Mercado Central</option>
              </Selector>
            </label>
            {editando && (
              <label className="form-panel__checkbox">
                <input
                  type="checkbox"
                  checked={form.activo}
                  onChange={(e) => setForm({ ...form, activo: e.target.checked })}
                />
                Activo (desmarcar da de baja — no se borra)
              </label>
            )}
            {errorForm && <p className="texto-error">{errorForm}</p>}
            <div className="form-panel__acciones">
              <button type="button" className="btn btn-secundario" onClick={() => setMostrarForm(false)}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-principal" disabled={guardando}>
                {guardando ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </section>
  );
}
