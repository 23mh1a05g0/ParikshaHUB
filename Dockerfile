# Shared multi-stage Dockerfile for ParikshaHub services, workers, and simulators
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.base.json tsconfig.json ./
COPY packages/shared/package.json packages/shared/tsconfig.json packages/shared/
COPY packages/domain/package.json packages/domain/tsconfig.json packages/domain/
COPY simulators/package.json simulators/tsconfig.json simulators/
COPY services/package.json services/tsconfig.json services/
COPY workers/package.json workers/tsconfig.json workers/
COPY runner/package.json runner/tsconfig.json runner/

RUN npm ci --no-audit --no-fund

COPY packages ./packages
COPY simulators ./simulators
COPY services ./services
COPY workers ./workers
COPY runner ./runner

RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=builder /app ./
CMD ["node", "services/dist/api-gateway.js"]
