# Base images are pinned by digest for supply-chain integrity (audit finding F-18).
# The sha256 below is the multi-arch index digest of node:26-alpine, so the build
# still resolves the correct per-architecture image while the tag stays immutable.
#
# Update cadence: Dependabot (docker ecosystem, see .github/dependabot.yml) opens a
# PR weekly to bump these digests. To update manually, run:
#   docker buildx imagetools inspect node:26-alpine --format '{{.Manifest.Digest}}'
# and replace the sha256 on all three FROM lines below.

# ---- Dependencies ----
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# ---- Builder ----
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Generate Prisma client
RUN npx prisma generate

ARG NEXT_PUBLIC_GOOGLE_MAPS_API_KEY
ENV NEXT_PUBLIC_GOOGLE_MAPS_API_KEY=$NEXT_PUBLIC_GOOGLE_MAPS_API_KEY

# Encrypts Server Action references. Must be the SAME value at build and runtime
# and stable across deploys, otherwise a tab from a previous build can no longer
# invoke actions (its encrypted args fail to decrypt). If unset, Next generates
# a fresh key per build — which is what breaks open tabs on every deploy.
ARG NEXT_SERVER_ACTIONS_ENCRYPTION_KEY
ENV NEXT_SERVER_ACTIONS_ENCRYPTION_KEY=$NEXT_SERVER_ACTIONS_ENCRYPTION_KEY

# Selects the branding preset in src/lib/branding.ts ("muenchen" by default,
# "hamburg-demo" for the demo instance). NEXT_PUBLIC_* values are compiled into
# the client bundle, so this has to be set at BUILD time — passing it only at
# runtime leaves the image branded for whoever built it.
ARG NEXT_PUBLIC_ORG=muenchen
ENV NEXT_PUBLIC_ORG=$NEXT_PUBLIC_ORG

# Build Next.js (standalone output)
RUN npm run build

# ---- Runner ----
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Alpine's security fixes (busybox, OpenSSL, ...) come out before the official
# node image is rebuilt with them, and Dependabot's weekly digest bump only
# follows that image. So the stage that production runs upgrades its Alpine
# packages itself, as root, before anything else; the deps and builder stages
# don't, since none of their OS packages reach this image. Every deploy
# installs Alpine's current fixes: the deploy workflow builds this stage
# without cache (`no-cache-filters: runner`), and CI's image build has no
# cache at all. Dependabot still bumps the digest weekly. The Trivy scan of the
# running image shows what is left (DECISIONS.md, "The runner stage upgrades
# Alpine's packages at build time").
RUN apk upgrade --no-cache

# No JavaScript package manager at runtime: the app needs only Node. The base
# image ships npm and npx (no corepack, yarn or pnpm); nothing in this stage
# runs them, and every package in the image is one more to keep patched. The
# deps and builder stages above keep npm. CI ("Docker Image Build") fails if
# the built image has one again. Alpine's apk stays; removing it is a separate
# decision.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

# Copy standalone server
COPY --from=builder /app/.next/standalone ./
# Copy static assets
COPY --from=builder /app/.next/static ./.next/static
# Copy public assets
COPY --from=builder /app/public ./public
# What `prisma migrate deploy` needs at start: the Prisma CLI (in node_modules)
# and the migrations
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/prisma ./prisma

USER nextjs

EXPOSE 3000

# Apply the pending migrations, then start the server. The Prisma CLI runs with
# node, since the image has no npx. `exec` makes the server PID 1, so it gets
# Docker's stop signal itself: Next.js stops taking requests, finishes the open
# ones and exits. If a migration fails, the server never starts and the deploy
# stops before it switches traffic.
CMD ["sh", "-c", "node node_modules/prisma/build/index.js migrate deploy && exec node server.js"]
