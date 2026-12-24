# Build from the repository root: docker build -f deploy/master/Dockerfile -t gse-master .
FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json tsconfig.base.json ./
COPY packages ./packages
RUN npm ci --no-audit --no-fund && npm run build -w @gse/net && npm prune --omit=dev
USER node
ENV GSE_MASTER_HOST=0.0.0.0
EXPOSE 20090
CMD ["node", "packages/net/dist/masterMain.js"]
