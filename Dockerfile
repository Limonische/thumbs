FROM node:24.24.0-bookworm-slim AS base
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./

FROM base AS dependencies
RUN pnpm install --prod --frozen-lockfile --ignore-scripts

FROM base AS build
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src src
RUN pnpm build

FROM node:24.24.0-bookworm-slim
RUN apt-get update \
  && apt-get install --yes --no-install-recommends ffmpeg tini \
  && rm -rf /var/lib/apt/lists/* \
  && ln -s /app/dist/cli.js /usr/local/bin/thumbs \
  && install --directory --owner=node --group=node /data
COPY --from=dependencies /app/node_modules /app/node_modules
COPY --from=build /app/dist /app/dist
COPY package.json /app/
ENV NODE_ENV=production
USER node
WORKDIR /data
ENTRYPOINT ["tini", "--", "thumbs"]
CMD ["--help"]
