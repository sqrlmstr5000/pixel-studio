FROM node:24-bookworm-slim

ENV UV_LINK_MODE=copy \
    NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    python3 \
    && rm -rf /var/lib/apt/lists/*

# Install uv for deterministic Python 3.14 / Pillow pixel pipeline setup
RUN curl -LsSf https://astral.sh/uv/install.sh | sh
ENV PATH="/root/.local/bin:${PATH}"

WORKDIR /app

# npm ci precisa apenas dos manifests; manter nesta camada preserva o cache
# quando só o código muda.
COPY package.json package-lock.json ./
RUN npm ci

COPY . .

# Modo inseguro do cliente (http na LAN): NEXT_PUBLIC_* é embutido na compilação.
ARG NEXT_PUBLIC_PIXEL_STUDIO_INSECURE_MODE
ENV NEXT_PUBLIC_PIXEL_STUDIO_INSECURE_MODE=${NEXT_PUBLIC_PIXEL_STUDIO_INSECURE_MODE}

# Provision Python 3.14 + Pillow dependencies and build Next.js app
RUN npm run python:setup -- --locked --python 3.14 \
    && npm run build

EXPOSE 3000

# Contêiner único (docker run): migra, semeia os perfis, sobe o worker em
# segundo plano e o servidor web em primeiro plano. Com `docker compose`, cada
# papel roda em seu próprio serviço (compose.yaml).
CMD ["sh", "-c", "npm run db:migrate && (npm run worker &) && exec npx next start -H 0.0.0.0 -p 3000"]
