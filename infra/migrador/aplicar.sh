#!/usr/bin/env bash
# Aplica supabase/migrations en orden de nombre y registra cada una en
# supabase_migrations.schema_migrations (la misma tabla que usa la CLI de Supabase),
# así un segundo arranque no reaplica nada. Cada migración corre en su propia
# transacción y cualquier error detiene el proceso.
set -euo pipefail

psql -v ON_ERROR_STOP=1 -q <<'SQL'
CREATE SCHEMA IF NOT EXISTS supabase_migrations;
CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
  version text PRIMARY KEY,
  name text,
  aplicada_en timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON SCHEMA supabase_migrations FROM PUBLIC, anon, authenticated;
SQL

# Tablas de storage que las migraciones históricas esperan (ver el archivo).
# Corre como supabase_admin: en esta imagen postgres no es superusuario.
psql -U supabase_admin -v ON_ERROR_STOP=1 -q -f /infra/storage-compat.sql

# Base recién creada = ninguna migración registrada todavía.
previas=$(psql -tA -c "SELECT count(*) FROM supabase_migrations.schema_migrations")

aplicadas=0
for archivo in $(ls /supabase/migrations/*.sql | sort); do
  base=$(basename "$archivo" .sql)
  version=${base%%_*}
  ya=$(psql -tA -c "SELECT 1 FROM supabase_migrations.schema_migrations WHERE version = '$version'")
  if [ "$ya" = "1" ]; then
    continue
  fi
  echo "Aplicando $base"
  psql -v ON_ERROR_STOP=1 -q --single-transaction \
    -f "$archivo" \
    -c "INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('$version', '$base')"
  aplicadas=$((aplicadas + 1))
done
echo "Migraciones nuevas aplicadas: $aplicadas"

# El seed solo corre sobre una base recién creada y si SEMBRAR=true: borra y
# recrea las cuentas de prueba, así que reaplicarlo destruiría datos de desarrollo.
if [ "$previas" = "0" ] && [ "${SEMBRAR}" = "true" ] && [ -f /supabase/seed.sql ]; then
  # seed_env.sql marca app.entorno = 'local' para que la guarda de seed.sql deje
  # pasar. Debe correr antes, igual que en `supabase db reset` (config.toml).
  if [ -f /supabase/seed_env.sql ]; then
    echo "Aplicando seed_env.sql"
    psql -v ON_ERROR_STOP=1 -q -f /supabase/seed_env.sql
  fi
  echo "Aplicando seed.sql"
  psql -v ON_ERROR_STOP=1 -q -f /supabase/seed.sql
fi

# PostgREST cachea el esquema: avisarle que lo recargue.
psql -q -c "NOTIFY pgrst, 'reload schema'"
echo "Listo"
