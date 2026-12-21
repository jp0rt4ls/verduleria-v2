import type { ReactNode } from 'react';

export function Modal({
  titulo,
  onCerrar,
  children,
  ancho,
}: {
  titulo: string;
  onCerrar: () => void;
  children: ReactNode;
  // Modales anchos (F1): Nuevo/Editar/Historial de Productos, mínimo 720px
  // en escritorio para que no haya que bajar tanto — ver global.css.
  ancho?: boolean;
}) {
  return (
    <div className="modal__fondo" onClick={onCerrar}>
      <div
        className={`modal__panel${ancho ? ' modal__panel--ancho' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal__cabecera">
          <h2>{titulo}</h2>
          <button type="button" className="modal__cerrar" onClick={onCerrar} aria-label="Cerrar">
            ×
          </button>
        </div>
        <div className="modal__cuerpo">{children}</div>
      </div>
    </div>
  );
}
