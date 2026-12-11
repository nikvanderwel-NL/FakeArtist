# Fake Artist - container voor Google Cloud Run
FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data \
    ROOMS_SNAPSHOT_PATH=/tmp/rooms.json

WORKDIR /app

# Geen npm-afhankelijkheden nodig: alleen de broncode kopieren
COPY --chown=node:node package.json server.js ./
COPY --chown=node:node lib ./lib
COPY --chown=node:node public ./public

RUN mkdir -p /data && chown node:node /data

USER node
EXPOSE 8080
CMD ["node", "server.js"]
