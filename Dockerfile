# syntax=docker/dockerfile:1
#
# Imagen única de la aplicación: el mismo código corre como web (next start),
# workers, programador, servidor de tiempo real e indexador del RAG; cada
# servicio de docker-compose.yml elige su comando.
#
# Los secretos NO quedan en la imagen: .env.local se monta solo durante el
# `next build` (secreto de BuildKit) y en ejecución llega con env_file.

FROM node:22-bookworm-slim

# socat: reenvía dentro del contenedor los puertos de 127.0.0.1 a los demás
# servicios (ver infra/app/arrancar.sh), para que .env.local sirva sin cambios.
RUN apt-get update \
  && apt-get install -y --no-install-recommends socat \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
# Con las dependencias de desarrollo: los workers corren TypeScript con tsx.
RUN npm ci --no-audit --no-fund

COPY . .

# Las variables NEXT_PUBLIC_* se incrustan en el build: se leen de .env.local,
# montado solo durante este paso.
RUN --mount=type=secret,id=entorno,target=/app/.env.local \
  NEXT_TELEMETRY_DISABLED=1 npm run build

ENV NEXT_TELEMETRY_DISABLED=1
ENTRYPOINT ["bash", "/app/infra/app/arrancar.sh"]
CMD ["node_modules/.bin/next", "start", "-H", "0.0.0.0", "-p", "3000"]
