# Runtime for one fleet cache server. The library itself is mounted from
# ../dist at run time, so rebuilding it never needs a new image.
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund --loglevel=error && npm cache clean --force
