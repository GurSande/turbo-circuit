# Turbo Circuit: one container serves the game client AND the multiplayer server.
# TLS (HTTPS / WSS) is terminated by the hosting platform or a reverse proxy in front of it.

# ---- build stage: client bundle + server bundle
FROM node:20-alpine AS build
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm install --no-audit --no-fund
COPY . .
# Empty VITE_SERVER_URL = the client connects to the origin it was served from.
ARG VITE_SERVER_URL=
ENV VITE_SERVER_URL=$VITE_SERVER_URL
RUN npm run build && node server/build.mjs server/dist

# ---- runtime stage: no node_modules needed (the server bundle is self-contained)
FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production \
    PORT=8080 \
    STATIC_DIR=/app/public \
    DATA_DIR=/data
COPY --from=build /app/server/dist/server.mjs ./server.mjs
COPY --from=build /app/dist ./public
# player profiles (coins, unlocks) live here: mount a persistent volume at /data
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/health || exit 1
CMD ["node", "server.mjs"]
