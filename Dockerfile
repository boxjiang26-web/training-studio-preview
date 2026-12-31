FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY shared/ ./shared/
COPY server/ ./server/
COPY web-coach/ ./web-coach/
RUN npm run build

FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/server/*.mjs ./server/
RUN test -f server/synthesis.mjs && test -f server/training-metrics.mjs && test -f server/floor.mjs && test -f server/bookings.mjs
COPY --from=build /app/server/catalog.json ./server/
COPY --from=build /app/shared/ ./shared/
COPY --from=build /app/web-coach/index.html /app/web-coach/style.css /app/web-coach/theme.css /app/web-coach/workout.css /app/web-coach/icon.png /app/web-coach/hero-atmosphere.jpg /app/web-coach/muscle-sculpture-dual.jpg ./web-coach/
COPY --from=build /app/web-coach/dist/app.js ./web-coach/dist/app.js
COPY --from=build /app/node_modules ./node_modules
ENV HOST=0.0.0.0 DATA_DIR=/var/data/studio PORT=4186
EXPOSE 4186
CMD ["node", "server/server-postgres.mjs"]
