#!/usr/bin/env bash
# Restaura un backup generado por scripts/backup.sh. Ver docs/backup.md.
#
# Uso:
#   scripts/restore.sh <archivo.json.gz.enc>                    # restaura en schema "public" (LA BASE REAL: pide confirmación)
#   scripts/restore.sh <archivo.json.gz.enc> --schema ensayo    # restaura en un schema aparte (prueba, no toca datos reales)
#   scripts/restore.sh <archivo.json.gz.enc> --yes              # salta la confirmación interactiva (solo para cron/automatización, usar con cuidado)
#
# BACKUP_PASSPHRASE debe ser la misma frase con la que se generó el backup.
# DATABASE_URL sale del .env de la raíz (o pasá --database-url para apuntar a otra base).
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

archivo="${1:-}"
if [ -z "$archivo" ] || [ ! -f "$archivo" ]; then
  echo "Uso: scripts/restore.sh <archivo.json.gz.enc> [--schema NOMBRE] [--yes] [--database-url URL]" >&2
  exit 1
fi
shift

schema="public"
confirmar="no"
database_url_args=()

while [ $# -gt 0 ]; do
  case "$1" in
    --schema)
      schema="$2"
      shift 2
      ;;
    --yes)
      confirmar="si"
      shift
      ;;
    --database-url)
      database_url_args=(--database-url "$2")
      shift 2
      ;;
    *)
      echo "Argumento desconocido: $1" >&2
      exit 1
      ;;
  esac
done

if [ -z "${BACKUP_PASSPHRASE:-}" ]; then
  echo "Falta BACKUP_PASSPHRASE (la misma frase con la que se generó el backup)." >&2
  exit 1
fi

confirmo_produccion_arg=()
if [ "$schema" = "public" ]; then
  confirmo_produccion_arg=(--confirmo-produccion)
  if [ "$confirmar" != "si" ]; then
    echo "ADVERTENCIA: vas a restaurar sobre el schema \"public\" — la base real."
    echo "Esto borra los datos actuales de cada tabla y los reemplaza por los del backup."
    echo "No se puede deshacer (salvo restaurando otro backup más nuevo)."
    read -r -p 'Escribí CONFIRMO para continuar: ' respuesta
    if [ "$respuesta" != "CONFIRMO" ]; then
      echo "Cancelado. No se tocó la base."
      exit 1
    fi
  fi
fi

tmp_gz="$(mktemp)"
tmp_json="$(mktemp)"
limpiar() {
  rm -f "$tmp_gz" "$tmp_json"
}
trap limpiar EXIT

echo "Descifrando y descomprimiendo..."
openssl enc -d -aes-256-cbc -pbkdf2 -pass env:BACKUP_PASSPHRASE -in "$archivo" -out "$tmp_gz"
gunzip -c "$tmp_gz" > "$tmp_json"

echo "Restaurando en schema \"$schema\"..."
npx tsx db/scripts/restore.ts --in "$tmp_json" --schema "$schema" "${confirmo_produccion_arg[@]}" "${database_url_args[@]}"

echo "Listo."
