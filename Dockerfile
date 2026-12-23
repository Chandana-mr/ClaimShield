FROM node:24-alpine
WORKDIR /app

COPY package.json server.js ./
COPY lib ./lib
COPY db/database.js ./db/database.js
COPY etl ./etl
COPY ml ./ml
COPY data ./data
COPY public ./public

ENV NODE_ENV=production
ENV PORT=3456
EXPOSE 3456

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3456/api/health || exit 1

CMD ["node", "server.js"]
