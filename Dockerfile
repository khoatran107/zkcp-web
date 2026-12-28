FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY src ./src
COPY public ./public
RUN npm run build && npm prune --omit=dev

FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=5173 DATA_DIR=/data
COPY package.json server.mjs storage.mjs ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/src ./src
COPY --from=build /app/public ./public
# A new volume takes this folder's permissions, so the node user can write to it
RUN mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 5173
CMD ["node", "server.mjs"]
