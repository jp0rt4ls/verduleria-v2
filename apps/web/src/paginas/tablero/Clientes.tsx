import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { apiFetch, ApiError } from '../../api/cliente';
import { Modal } from '../../componentes/Modal';
import { formatoFecha, formatearPesos } from '../../utilidades/formato';

interface Cliente {
  id: number;
  tipo: 'minorista' | 'mayorista';
  nombre: string;
  telefono: string | null;
  observaciones: string | null;
  activo: boolean;
  creado_en: string;
  cantidad_compras_30d: number;
  total_comprado_30d: string;
}

const ETIQUETA_TIPO: Record<string, string> = {
  minorista: 'Minorista',
  mayorista: 'Mayorista',
};

interface FormEditar {
  nombre: string;
  telefono: string;
  activo: boolean;
}

export default function Clientes() {
  const [clientes, setClientes] = useState<Cliente[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [busqueda, setBusqueda] = useState('');

  const [editando, setEditando] = useState<Cliente | null>(null);
  const [form, setForm] = useState<FormEditar>({ nombre: '', telefono: '', activo: true });
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState('');

  async function cargar() {
    setCargando(true);
    setError('');
    try {
      const data = await apiFetch<Cliente[]>('/api/clientes');
      setClientes(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los clientes');
    } finally {
      setCargando(false);
    }
  }

  useEffect(() => {
    cargar();
  }, []);

  const clientesFiltrados = useMemo(() => {
    const texto = busqueda.trim().toLowerCase();
    if (!texto) return clientes;
    return clientes.filter(
      (c) => c.nombre.toLowerCase().includes(texto) || (c.telefono ?? '').includes(texto)
    );
  }, [clientes, busqueda]);

  function abrirEditar(c: Cliente) {
    setEditando(c);
    setForm({ nombre: c.nombre, telefono: c.telefono ?? '', activo: c.activo });
    setErrorForm('');
  }

  async function guardar(e: FormEvent) {
    e.preventDefault();
    if (!editando) return;
    setErrorForm('');
    setGuardando(true);
    try {
      await apiFetch(`/api/clientes/${editando.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          nombre: form.nombre.trim(),
          telefono: form.telefono.trim() ? form.telefono.trim() : null,
          activo: form.activo,
        }),
      });
      setEditando(null);
      await cargar();
    } catch (err) {
      setErrorForm(err instanceof ApiError ? err.message : 'No se pudo guardar el cliente');
    } finally {
      setGuardando(false);
    }
  }

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Clientes</h1>
      </div>

      <input
        className="compra__buscador"
        type="text"
        placeholder="Buscar por nombre o teléfono…"
        value={busqueda}
        onChange={(e) => setBusqueda(e.target.value)}
      />

      {cargando && <p>Cargando…</p>}
      {error && <p className="texto-error">{error}</p>}

      {!cargando && !error && (
        <div className="tabla-scroll">
          <table className="tabla-numeros">
            <thead>
              <tr>
                <th>Nombre</th>
                <th>Teléfono</th>
                <th>Tipo</th>
                <th>Compras (30 días)</th>
                <th>Total comprado (30 días)</th>
                <th>Cliente desde</th>
                <th>Activo</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {clientesFiltrados.map((c) => (
                <tr key={c.id} className={c.activo ? undefined : 'fila-inactiva'}>
                  <td>{c.nombre}</td>
                  <td>{c.telefono ?? '—'}</td>
                  <td>{ETIQUETA_TIPO[c.tipo] ?? c.tipo}</td>
                  <td>{c.cantidad_compras_30d}</td>
                  <td className="celda-precio">{formatearPesos(c.total_comprado_30d)}</td>
                  <td>{formatoFecha(c.creado_en)}</td>
                  <td>{c.activo ? 'Sí' : 'No'}</td>
                  <td className="tabla__acciones">
                    <button type="button" className="btn btn-secundario" onClick={() => abrirEditar(c)}>
                      Editar
                    </button>
                  </td>
                </tr>
              ))}
              {clientesFiltrados.length === 0 && (
                <tr>
                  <td colSpan={8}>Todavía no hay clientes cargados.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {editando && (
        <Modal titulo="Editar cliente" onCerrar={() => setEditando(null)}>
          <form className="form-panel" onSubmit={guardar}>
            <label>
              Nombre
              <input
                value={form.nombre}
                onChange={(e) => setForm({ ...form, nombre: e.target.value })}
                required
              />
            </label>
            <label>
              Teléfono
              <input value={form.telefono} onChange={(e) => setForm({ ...form, telefono: e.target.value })} />
            </label>
            <label className="form-panel__checkbox">
              <input
                type="checkbox"
                checked={form.activo}
                onChange={(e) => setForm({ ...form, activo: e.target.checked })}
              />
              Activo (desmarcar da de baja — no se borra)
            </label>
            {errorForm && <p className="texto-error">{errorForm}</p>}
            <div className="form-panel__acciones">
              <button type="button" className="btn btn-secundario" onClick={() => setEditando(null)}>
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
