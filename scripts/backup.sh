#!/usr/bin/env bash
# Copia nocturna cifrada de la base (incluye los adjuntos: fotos de ticket,
# firmas de remito, etc. viven en la tabla `adjuntos`, ver apps/api/src/
# storage.ts) al segundo lugar físico (NAS). Pensado para correr por cron en
# el servidor de Casa Central. Ver docs/backup.md.
#
# Uso:
#   BACKUP_PASSPHRASE=<frase-larga> BACKUP_DIR=/mnt/nas/verduleria-backups scripts/backup.sh
#
# Variables de entorno:
#   BACKUP_PASSPHRASE      obligatoria. Frase para cifrar el backup (AES-256).
#   BACKUP_DIR             dónde queda el backup cifrado. Default ./backups
#                           (en el servidor real: el punto de montaje del NAS).
#   BACKUP_RETENTION_DIAS  cuántos días de backups guardar. Default 35.
#
# DATABASE_URL sale del .env de la raíz del repo, igual que db:schema/db:seed.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

: "${BACKUP_DIR:=./backups}"
: "${BACKUP_RETENTION_DIAS:=35}"
if [ -z "${BACKUP_PASSPHRASE:-}" ]; then
  echo "Falta BACKUP_PASSPHRASE (frase para cifrar el backup)." >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

fecha="$(date +%Y-%m-%d_%H%M%S)"
nombre_base="verduleria-${fecha}"
tmp_json="$(mktemp)"
tmp_gz="$(mktemp)"
destino="${BACKUP_DIR}/${nombre_base}.json.gz.enc"

limpiar() {
  rm -f "$tmp_json" "$tmp_gz"
}
trap limpiar EXIT

echo "Generando volcado de la base..."
npx tsx db/scripts/backup.ts --out "$tmp_json"

echo "Comprimiendo y cifrando..."
gzip -c "$tmp_json" > "$tmp_gz"
openssl enc -aes-256-cbc -pbkdf2 -salt -pass env:BACKUP_PASSPHRASE -in "$tmp_gz" -out "$destino"

tamano="$(du -h "$destino" | cut -f1)"
echo "Backup listo: $destino ($tamano)"

echo "Borrando backups de más de ${BACKUP_RETENTION_DIAS} días en ${BACKUP_DIR}..."
find "$BACKUP_DIR" -maxdepth 1 -name 'verduleria-*.json.gz.enc' -mtime "+${BACKUP_RETENTION_DIAS}" -print -delete || true

echo "$(date -Iseconds) OK ${destino} (${tamano})" >> "${BACKUP_DIR}/backup.log"
echo "Listo."
