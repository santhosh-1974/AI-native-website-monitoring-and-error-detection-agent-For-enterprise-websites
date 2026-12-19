FROM node:22.19.0-alpine3.21 AS base
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps/api/package.json apps/api/package.json
COPY packages/agent/package.json packages/agent/package.json
COPY packages/config/package.json packages/config/package.json
COPY packages/db/package.json packages/db/package.json
COPY packages/runner/package.json packages/runner/package.json
COPY packages/security/package.json packages/security/package.json
COPY packages/shared/package.json packages/shared/package.json
RUN npm ci --ignore-scripts

COPY apps/api apps/api
COPY packages packages
RUN npm run build

FROM node:22.19.0-alpine3.21 AS runtime
WORKDIR /app
ENV NODE_ENV=production
RUN addgroup -S app && adduser -S app -G app
COPY --from=base /app /app
USER app
EXPOSE 3000
CMD ["node", "apps/api/dist/index.js"]
