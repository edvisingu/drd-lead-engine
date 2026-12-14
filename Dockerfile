# Node 22.5+ required: the app uses the built-in node:sqlite module.
FROM node:22-alpine

WORKDIR /app

# No runtime dependencies. The optional Anthropic SDK is installed only when
# asked for at build time (--build-arg INSTALL_AI_SDK=1), and a failed install
# fails the build. It used to end in "|| true", which hid any failure.
ARG INSTALL_AI_SDK=0
COPY package.json ./
RUN if [ "$INSTALL_AI_SDK" = "1" ]; then npm install --omit=dev --no-audit --no-fund; fi

# Only what the server needs at runtime; .dockerignore keeps tests, scratch
# data, env files and docs out of the image.
COPY . .

# The database lives on a mounted volume so it survives redeploys. The process
# runs as the unprivileged "node" user from the base image, never as root.
RUN mkdir -p /data && chown -R node:node /data /app
ENV DRD_DB_PATH=/data/drd.db \
    NODE_ENV=production \
    DRD_PUBLIC=1 \
    PORT=8080 \
    HOST=0.0.0.0 \
    NODE_NO_WARNINGS=1
USER node
VOLUME ["/data"]
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server/api/server.js"]
