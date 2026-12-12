FROM node:20-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN npm install --omit=dev
COPY . .
# Install the official Binance Square publishing skill; its scripts handle upload/publish flows.
RUN git clone --depth 1 https://github.com/binance/binance-skills-hub.git /opt/binance-skills-hub
ENV BINANCE_SQUARE_SKILL_DIR=/opt/binance-skills-hub/skills/binance/square-post
EXPOSE 3000
CMD ["npm", "start"]
