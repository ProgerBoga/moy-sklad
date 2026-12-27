FROM node:24-bookworm-slim AS build

ENV NEXT_TELEMETRY_DISABLED=1
WORKDIR /frontend

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

FROM node:24-bookworm-slim

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /frontend

COPY --from=build --chown=node:node /frontend/.next/standalone ./
COPY --from=build --chown=node:node /frontend/.next/static ./.next/static
COPY --from=build --chown=node:node /frontend/public ./public

USER node
CMD ["node", "server.js"]
