# Build from the project root: docker build -f server/Dockerfile -t {{name}}-server .
# Run "gse sync" first, so .gse/packages exists.
FROM node:24-slim
WORKDIR /app
COPY package.json ./
COPY .gse/packages ./.gse/packages
RUN npm install --omit=dev
COPY shared ./shared
COPY server ./server
USER node
EXPOSE 20100
CMD ["node", "server/main.{{ext}}"]
