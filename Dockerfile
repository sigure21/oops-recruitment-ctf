FROM node:24-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
      ca-certificates chromium chromium-sandbox fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*
RUN printf '%s\n' '#!/bin/sh' 'exec /usr/bin/chromium --no-sandbox "$@"' \
      > /usr/local/bin/ctf-chromium \
    && chmod 0755 /usr/local/bin/ctf-chromium

WORKDIR /srv/ctf
COPY --chown=node:node package.json ./
COPY --chown=node:node web/ ./web/
COPY --chown=node:node scripts/ ./scripts/
COPY --chown=node:node config/flags.json ./config/flags.json
COPY --chown=node:node assets/manifest.json ./assets/manifest.json
COPY --chown=node:node assets/*.jpg ./assets/

RUN node -e "const fs=require('node:fs'),p=require('node:path'),c=require('node:crypto'); const m=JSON.parse(fs.readFileSync('assets/manifest.json','utf8')); const root=p.resolve('assets'),file=p.resolve(root,m.image_file); if(!file.startsWith(root+p.sep)) throw Error('photo path escapes assets'); if(fs.statSync(file).size!==m.image_bytes) throw Error('photo byte count mismatch: run git lfs pull'); const hash=c.createHash('sha256'); fs.createReadStream(file).on('data',part=>hash.update(part)).on('end',()=>{if(hash.digest('hex')!==m.image_sha256) throw Error('photo SHA-256 mismatch'); console.log('photo asset verified')}).on('error',e=>{throw e})"

RUN mkdir -p /srv/ctf/data && chown node:node /srv/ctf/data

USER node
ENV NODE_ENV=production CHROME_PATH=/usr/local/bin/ctf-chromium
EXPOSE 3100 3200 3104
CMD ["node", "web/server.mjs"]
