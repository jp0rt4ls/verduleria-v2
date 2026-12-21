import type { SelectHTMLAttributes } from 'react';

// F2 · Punto 2: antes había selects con clase `select-oscuro` puesta a mano
// en algunos lugares, sin ella en otros (algunos quedaban con el estilo del
// navegador porque el contenedor no era `.form-panel`, p. ej. "Modo" en
// Transferencias) — un mismo tipo de control con más de una pinta según la
// pantalla. Este es el único componente para un `<select>` en el sistema:
// todo "Modo"/"Medio"/"Tipo" (y cualquier otro selector) pasa por acá.
export function Selector({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  const clases = className ? `select-oscuro ${className}` : 'select-oscuro';
  return <select className={clases} {...props} />;
}
