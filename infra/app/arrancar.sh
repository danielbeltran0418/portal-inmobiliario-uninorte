#!/usr/bin/env bash
# Punto de entrada de la imagen de la aplicación.
#
# .env.local apunta a 127.0.0.1:<puerto publicado> (así funciona igual en el
# host). Dentro del contenedor esos puertos no existen, así que se reenvían a
# cada servicio por la red de docker-compose. El navegador usa los mismos
# puertos publicados en el host: la URL de Supabase es la misma en los dos lados
# y las cookies de sesión coinciden.
set -euo pipefail

reenviar() {
  socat "TCP-LISTEN:$1,bind=127.0.0.1,fork,reuseaddr" "TCP:$2" &
}

reenviar 56321 gateway:80       # API de Supabase (auth + rest)
reenviar 56322 db:5432          # Postgres
reenviar 56325 correo:1025      # SMTP de Mailpit
reenviar 56334 ollama:11434     # Ollama
reenviar 56372 rabbitmq:5672    # RabbitMQ

# Espera a que los reenvíos escuchen antes de arrancar el proceso.
for puerto in 56321 56322 56325 56334 56372; do
  for _ in $(seq 1 50); do
    (exec 3<>"/dev/tcp/127.0.0.1/$puerto") 2>/dev/null && break
    sleep 0.1
  done
done

exec "$@"
