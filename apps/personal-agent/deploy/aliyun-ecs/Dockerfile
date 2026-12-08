FROM public.ecr.aws/docker/library/node:22.19-bookworm-slim

WORKDIR /workspace

# Keep dependency installation cached when only application or package source files change.
COPY package.json package-lock.json tsconfig.json tsconfig.base.json ./
COPY packages/agent/package.json ./packages/agent/package.json
COPY packages/ai/package.json ./packages/ai/package.json
COPY packages/chord/package.json ./packages/chord/package.json
COPY packages/codemode/package.json ./packages/codemode/package.json
COPY packages/coding-agent/package.json ./packages/coding-agent/package.json
COPY packages/durable/package.json ./packages/durable/package.json
COPY packages/env/package.json ./packages/env/package.json
COPY packages/evals/package.json ./packages/evals/package.json
COPY packages/mcp/package.json ./packages/mcp/package.json
COPY packages/schema/package.json ./packages/schema/package.json
COPY packages/telemetry/package.json ./packages/telemetry/package.json
COPY packages/tui/package.json ./packages/tui/package.json
COPY apps/p2/package.json ./apps/p2/package.json
COPY apps/personal-agent/package.json ./apps/personal-agent/package.json
COPY packages/chord/test/examples/61-tutorial/package.json ./packages/chord/test/examples/61-tutorial/package.json
COPY packages/coding-agent/examples/extensions/with-deps/package.json ./packages/coding-agent/examples/extensions/with-deps/package.json
COPY packages/coding-agent/examples/extensions/custom-provider-anthropic/package.json ./packages/coding-agent/examples/extensions/custom-provider-anthropic/package.json
COPY packages/coding-agent/examples/extensions/gondolin/package.json ./packages/coding-agent/examples/extensions/gondolin/package.json

RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts

# The monorepo build needs package sources, build scripts, and TypeScript configuration.
# Keep these layers ahead of the Personal Agent sources so application-only updates reuse them.
COPY scripts/ ./scripts/
COPY packages/ ./packages/
COPY nix/model-catalog.json ./nix/model-catalog.json
RUN node scripts/update-model-catalog-pin.mjs --hydrate && npm run build:offline

COPY apps/personal-agent/ ./apps/personal-agent/

ENV NODE_ENV=production
ENV PORT=4317
ENV AGENT_HOST=0.0.0.0

EXPOSE 4317

CMD ["npm", "run", "start", "--workspace=pi-personal-agent"]
