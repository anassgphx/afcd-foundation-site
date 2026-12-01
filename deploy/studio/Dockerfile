# AFCD Studio on the VPS: Node (Studio server + site build) and Python (src/content.py).
# Node 22 or later: its time-zone data must be current (Morocco left permanent UTC+1 in 2026; Node 20 still had it).
# The site checkout is bind-mounted at /app (see docker-compose.yml), so Studio rebuilds the real site files.
FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 ca-certificates tini rsync \
 && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
WORKDIR /app/studio
EXPOSE 4400
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["npm", "start"]
