FROM node:22.19.0-alpine3.21 AS base
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/worker/package.json apps/worker/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci --ignore-scripts

COPY apps/worker apps/worker
COPY packages/config packages/config
COPY packages/db packages/db
COPY packages/shared packages/shared
RUN npm run build -w @product-name/shared -w @product-name/config -w @product-name/db -w @product-name/worker

FROM node:22.19.0-alpine3.21 AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S app && adduser -S app -G app
COPY --from=base /app /app
USER app
CMD ["node", "apps/worker/dist/index.js"]
