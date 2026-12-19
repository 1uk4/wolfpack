# Per-run tracer image: ONLY the repo on top of the shared base (see Dockerfile.base). Built by run-tracer.sh from a clean `git archive` export.
#   docker build -f infra/tracer/Dockerfile --build-arg BASE=wolfpack-tracer-base:<hash> <export dir>
ARG BASE
FROM ${BASE}
WORKDIR /opt/wolfpack
# Manifests first (root package.json + lockfile + every workspace package.json, staged by run-tracer.sh via stage-manifests.mjs from the "workspaces" globs),
# so `pnpm install` is only invalidated by dependency changes, not by source edits.
COPY .manifests/ ./
# `pnpm install --frozen-lockfile` over the whole workspace is deliberate: it is the Linux-clean-lockfile check (git+https bridge dep included). The pnpm store is a BuildKit cache mount.
RUN corepack enable
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY packages ./packages
COPY apps ./apps
COPY extensions ./extensions
RUN pnpm exec tsc --build
COPY infra/tracer/kb-ext-entry.ts ./kb-ext-entry.ts
# --kb mode: the real memory/tasks extension sources as one ESM file (packages stay external, resolved from /opt/wolfpack/node_modules)
RUN pnpm exec esbuild kb-ext-entry.ts --bundle --platform=node --format=esm --packages=external --outfile=kb-ext.mjs --log-level=warning
# no recursive chmod over /opt (it copied the whole tree into a new 140s layer): root writes with umask 022, so everything is already world-readable
COPY --chmod=755 infra/tracer /opt/tracer
ENTRYPOINT ["/opt/tracer/entrypoint.sh"]
