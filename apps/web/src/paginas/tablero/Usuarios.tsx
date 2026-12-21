import { type FormEvent, useEffect, useState } from 'react';
import { apiFetch, ApiError } from '../../api/cliente';
import { Modal } from '../../componentes/Modal';
import { NOMBRE_ROL, type Rol } from '../../auth/roles';
import { Selector } from '../../componentes/Selector';

// F7 · Punto 1: valores válidos de `paneles_venta` (mismo check que
// `usuarios_paneles_venta_check` en db/schema.sql).
type PanelVenta = 'minorista' | 'mayorista' | 'ambos';

const NOMBRE_PANEL_VENTA: Record<PanelVenta, string> = {
  minorista: 'Minorista',
  mayorista: 'Mayorista',
  ambos: 'Minorista y Mayorista',
};

interface Usuario {
  id: number;
  nombre: string;
  email: string;
  rol: Rol;
  sucursal_id: number | null;
  activo: boolean;
  puede_vender_mayorista: boolean;
  paneles_venta: PanelVenta;
}

interface Sucursal {
  id: number;
  nombre: string;
  es_central: boolean;
}

const ROLES: Rol[] = [
  'dueno',
  'admin',
  'cajero',
  'encargada',
  'vendedora',
  'repartidor',
  'camionero',
];

// F2 · Punto 4: estos tres roles trabajan siempre en una sucursal puntual
// (mostrador, "Se tira", cierre de caja) — la API rechaza guardarlos sin
// sucursal; acá se valida lo mismo antes de mandar el POST/PUT, para que el
// error aparezca al lado del campo y no como un 400 genérico.
const ROLES_CON_SUCURSAL_OBLIGATORIA: Rol[] = ['vendedora', 'encargada', 'cajero'];

interface FormUsuario {
  nombre: string;
  email: string;
  password: string;
  rol: Rol;
  sucursal_id: string; // '' = Central / todas
  activo: boolean;
  puede_vender_mayorista: boolean;
  paneles_venta: PanelVenta;
}

const FORM_VACIO: FormUsuario = {
  nombre: '',
  email: '',
  password: '',
  rol: 'vendedora',
  sucursal_id: '',
  activo: true,
  puede_vender_mayorista: false,
  paneles_venta: 'minorista',
};

export default function Usuarios() {
  const [usuarios, setUsuarios] = useState<Usuario[]>([]);
  const [sucursales, setSucursales] = useState<Sucursal[]>([]);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');

  const [editando, setEditando] = useState<Usuario | null>(null);
  const [mostrarForm, setMostrarForm] = useState(false);
  const [form, setForm] = useState<FormUsuario>(FORM_VACIO);
  const [guardando, setGuardando] = useState(false);
  const [errorForm, setErrorForm] = useState('');

  async function cargar() {
    setCargando(true);
    setError('');
    try {
      const [u, s] = await Promise.all([
        apiFetch<Usuario[]>('/api/usuarios'),
        apiFetch<Sucursal[]>('/api/sucursales'),
      ]);
      setUsuarios(u);
      setSucursales(s);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudieron cargar los usuarios');
    } finally {
      setCargando(false);
    }
  }

  useEffect(() => {
    cargar();
  }, []);

  function nombreSucursal(id: number | null) {
    if (id === null) return 'Central / todas';
    return sucursales.find((s) => s.id === id)?.nombre ?? `#${id}`;
  }

  function abrirNuevo() {
    setEditando(null);
    setForm(FORM_VACIO);
    setErrorForm('');
    setMostrarForm(true);
  }

  function abrirEditar(u: Usuario) {
    setEditando(u);
    setForm({
      nombre: u.nombre,
      email: u.email,
      password: '',
      rol: u.rol,
      sucursal_id: u.sucursal_id === null ? '' : String(u.sucursal_id),
      activo: u.activo,
      puede_vender_mayorista: u.puede_vender_mayorista,
      paneles_venta: u.paneles_venta,
    });
    setErrorForm('');
    setMostrarForm(true);
  }

  async function guardar(e: FormEvent) {
    e.preventDefault();
    setErrorForm('');
    setGuardando(true);

    const sucursalId = form.sucursal_id === '' ? null : Number(form.sucursal_id);

    if (sucursalId === null && ROLES_CON_SUCURSAL_OBLIGATORIA.includes(form.rol)) {
      setErrorForm('La sucursal es obligatoria para vendedora, encargada y cajero');
      setGuardando(false);
      return;
    }

    try {
      // F7 · Punto 1: el permiso y los paneles solo tienen sentido para una
      // vendedora — si el rol no es vendedora, se mandan siempre en false /
      // minorista, para no dejar guardado un permiso "fantasma" sobre un rol
      // que no vende en /mostrador.
      const puedeVenderMayorista = form.rol === 'vendedora' ? form.puede_vender_mayorista : false;
      const panelesVenta = form.rol === 'vendedora' ? form.paneles_venta : 'minorista';

      if (editando) {
        const cuerpo: Record<string, unknown> = {
          nombre: form.nombre.trim(),
          rol: form.rol,
          sucursal_id: sucursalId,
          activo: form.activo,
          puede_vender_mayorista: puedeVenderMayorista,
          paneles_venta: panelesVenta,
        };
        if (form.password) cuerpo.password = form.password;
        await apiFetch(`/api/usuarios/${editando.id}`, { method: 'PUT', body: JSON.stringify(cuerpo) });
      } else {
        await apiFetch('/api/usuarios', {
          method: 'POST',
          body: JSON.stringify({
            nombre: form.nombre.trim(),
            email: form.email.trim(),
            password: form.password,
            rol: form.rol,
            sucursal_id: sucursalId,
            activo: form.activo,
            puede_vender_mayorista: puedeVenderMayorista,
            paneles_venta: panelesVenta,
          }),
        });
      }
      setMostrarForm(false);
      await cargar();
    } catch (err) {
      setErrorForm(err instanceof ApiError ? err.message : 'No se pudo guardar el usuario');
    } finally {
      setGuardando(false);
    }
  }

  return (
    <section>
      <div className="seccion__cabecera">
        <h1>Usuarios</h1>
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
              <th>Email</th>
              <th>Rol</th>
              <th>Sucursal</th>
              <th>Activo</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {usuarios.map((u) => (
              <tr key={u.id} className={u.activo ? undefined : 'fila-inactiva'}>
                <td>{u.nombre}</td>
                <td>{u.email}</td>
                <td>
                  {NOMBRE_ROL[u.rol]}
                  {u.puede_vender_mayorista && ' (mayorista)'}
                </td>
                <td>{nombreSucursal(u.sucursal_id)}</td>
                <td>{u.activo ? 'Sí' : 'No'}</td>
                <td className="tabla__acciones">
                  <button type="button" className="btn btn-secundario" onClick={() => abrirEditar(u)}>
                    Editar
                  </button>
                </td>
              </tr>
            ))}
            {usuarios.length === 0 && (
              <tr>
                <td colSpan={6}>Todavía no hay usuarios cargados.</td>
              </tr>
            )}
          </tbody>
        </table>
      )}

      {mostrarForm && (
        <Modal titulo={editando ? 'Editar usuario' : 'Nuevo usuario'} onCerrar={() => setMostrarForm(false)}>
          <form className="form-panel" onSubmit={guardar}>
            <label>
              Nombre
              <input
                value={form.nombre}
                onChange={(e) => setForm({ ...form, nombre: e.target.value })}
                required
              />
            </label>
            {!editando && (
              <label>
                Email
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setForm({ ...form, email: e.target.value })}
                  required
                />
              </label>
            )}
            <label>
              Rol
              <Selector value={form.rol} onChange={(e) => setForm({ ...form, rol: e.target.value as Rol })}>
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {NOMBRE_ROL[r]}
                  </option>
                ))}
              </Selector>
            </label>
            <label>
              Sucursal{ROLES_CON_SUCURSAL_OBLIGATORIA.includes(form.rol) ? ' (obligatoria)' : ''}
              <Selector
                value={form.sucursal_id}
                onChange={(e) => setForm({ ...form, sucursal_id: e.target.value })}
                required={ROLES_CON_SUCURSAL_OBLIGATORIA.includes(form.rol)}
              >
                {!ROLES_CON_SUCURSAL_OBLIGATORIA.includes(form.rol) && (
                  <option value="">Central / todas</option>
                )}
                {ROLES_CON_SUCURSAL_OBLIGATORIA.includes(form.rol) && form.sucursal_id === '' && (
                  <option value="">Elegí una sucursal…</option>
                )}
                {sucursales.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.nombre}
                  </option>
                ))}
              </Selector>
            </label>
            <label>
              {editando ? 'Nueva contraseña (opcional)' : 'Contraseña'}
              <input
                type="password"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                required={!editando}
                minLength={6}
              />
            </label>
            <label className="form-panel__checkbox">
              <input
                type="checkbox"
                checked={form.activo}
                onChange={(e) => setForm({ ...form, activo: e.target.checked })}
              />
              Activo
            </label>
            {form.rol === 'vendedora' && (
              <>
                <label className="form-panel__checkbox">
                  <input
                    type="checkbox"
                    checked={form.puede_vender_mayorista}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        puede_vender_mayorista: e.target.checked,
                        // F7 · Punto 1: sin el permiso, no tiene sentido dejar
                        // elegido un panel mayorista — vuelve a Minorista.
                        paneles_venta: e.target.checked ? form.paneles_venta : 'minorista',
                      })
                    }
                  />
                  Puede vender a precio libre (mayorista)
                </label>
                {form.puede_vender_mayorista && (
                  <label>
                    Paneles que ve en Mostrador
                    <Selector
                      value={form.paneles_venta}
                      onChange={(e) => setForm({ ...form, paneles_venta: e.target.value as PanelVenta })}
                    >
                      {(Object.keys(NOMBRE_PANEL_VENTA) as PanelVenta[]).map((p) => (
                        <option key={p} value={p}>
                          {NOMBRE_PANEL_VENTA[p]}
                        </option>
                      ))}
                    </Selector>
                  </label>
                )}
              </>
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
