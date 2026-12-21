import { useEffect, useRef, useState } from 'react';

// Captura de firma en pantalla (S8, "remito con firma"): un <canvas> que
// dibuja con el dedo (touch) o el mouse. `onCambiar` avisa cada trazo con el
// PNG en base64 (sin el prefijo data:), o null si el trazo se borró y el
// canvas quedó en blanco de nuevo — así quien lo usa sabe si ya hay firma o
// no sin tener que leer el canvas por su cuenta.
export function FirmaCanvas({ onCambiar }: { onCambiar: (base64: string | null) => void }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const dibujandoRef = useRef(false);
  const [tieneTrazo, setTieneTrazo] = useState(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    // Doble resolución para que no se vea pixelado en pantallas retina, sin
    // cambiar el tamaño visible (CSS manda el ancho/alto en pantalla).
    const ratio = window.devicePixelRatio || 1;
    const ancho = canvas.clientWidth;
    const alto = canvas.clientHeight;
    canvas.width = ancho * ratio;
    canvas.height = alto * ratio;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#10261a';
  }, []);

  function posicion(e: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function empezar(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    try {
      // Si esto tira (puede pasar con algunos dispositivos/entornos), no
      // tiene que frenar el trazo: sin captura el dedo/mouse sigue dibujando
      // igual mientras no se levante fuera del canvas.
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // sin captura de puntero, seguimos igual
    }
    dibujandoRef.current = true;
    const { x, y } = posicion(e);
    ctx.beginPath();
    ctx.moveTo(x, y);
  }

  function dibujar(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!dibujandoRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { x, y } = posicion(e);
    ctx.lineTo(x, y);
    ctx.stroke();
    if (!tieneTrazo) setTieneTrazo(true);
  }

  function terminar() {
    if (!dibujandoRef.current) return;
    dibujandoRef.current = false;
    const canvas = canvasRef.current;
    if (!canvas) return;
    onCambiar(canvas.toDataURL('image/png').split(',')[1] ?? null);
  }

  function limpiar() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setTieneTrazo(false);
    onCambiar(null);
  }

  return (
    <div className="firma-canvas">
      <canvas
        ref={canvasRef}
        className="firma-canvas__lienzo"
        onPointerDown={empezar}
        onPointerMove={dibujar}
        onPointerUp={terminar}
        onPointerLeave={terminar}
      />
      <div className="firma-canvas__acciones">
        <span className="firma-canvas__ayuda">Firmá acá con el dedo</span>
        <button type="button" className="btn btn-secundario" onClick={limpiar} disabled={!tieneTrazo}>
          Borrar firma
        </button>
      </div>
    </div>
  );
}
