# Lightweight static build for ParikshaHub Web UI (~15MB final nginx image)
FROM node:22-alpine AS builder
WORKDIR /app
COPY package.json ./
COPY index.html vite.config.ts ./
COPY src ./src
RUN npm install --no-audit --no-fund && npm run build

FROM nginx:alpine AS runtime
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html
EXPOSE 80
