FROM node:20-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    fluidsynth \
    ffmpeg \
    ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json server.js ./
RUN npm install --omit=dev

ENV PORT=7860
EXPOSE 7860
CMD ["node", "server.js"]
