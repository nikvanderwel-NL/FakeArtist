# Spellen (Fake Artist + 30 Seconds) - container voor Google Cloud Run
FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=8080 \
    DATA_DIR=/data \
    ROOMS_SNAPSHOT_PATH=/tmp/rooms.json \
    THIRTY_ROOMS_SNAPSHOT_PATH=/tmp/rooms-30-seconds.json

WORKDIR /app

# Geen npm-afhankelijkheden nodig: alleen de broncode kopieren
COPY --chown=node:node package.json server.js ./
COPY --chown=node:node shared ./shared
COPY --chown=node:node public ./public
COPY --chown=node:node fake-artist/package.json fake-artist/server.js ./fake-artist/
COPY --chown=node:node fake-artist/lib ./fake-artist/lib
COPY --chown=node:node fake-artist/public ./fake-artist/public
COPY --chown=node:node 30-seconds/server.js ./30-seconds/
COPY --chown=node:node 30-seconds/lib ./30-seconds/lib
COPY --chown=node:node 30-seconds/kaarten ./30-seconds/kaarten
COPY --chown=node:node 30-seconds/public ./30-seconds/public

RUN mkdir -p /data && chown node:node /data

USER node
EXPOSE 8080
CMD ["node", "server.js"]
