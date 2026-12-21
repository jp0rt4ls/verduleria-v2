import type { ReactNode } from 'react';

export function SueloOscuro({ children }: { children: ReactNode }) {
  return <div className="suelo-oscuro pantalla-oscura">{children}</div>;
}
