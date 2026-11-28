FROM node:24-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends fontconfig fonts-dejavu-core && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
ENV NODE_ENV=production HOST=0.0.0.0 DB_PATH=/data/admin.sqlite CNH_STORAGE_DIR=/data/cnh_pdfs HITCHHIKE_BACKGROUND_ENABLED=false HITCHHIKE_REQUIRE_RESTORED_DB=true
CMD ["npm", "start"]
