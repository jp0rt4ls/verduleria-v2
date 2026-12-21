export function TarjetaPlaceholder({ colorRol, texto }: { colorRol: string; texto: string }) {
  return (
    <div className="tarjeta-placeholder" style={{ borderLeftColor: colorRol }}>
      <p>{texto}</p>
    </div>
  );
}
