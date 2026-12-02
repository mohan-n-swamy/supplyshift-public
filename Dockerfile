FROM node:20-slim
WORKDIR /app
COPY package.json package-lock.json* ./
RUN npm ci --production=false
COPY tsconfig.json ./
COPY src/ ./src/
COPY public/ ./public/
RUN npm run build
EXPOSE 3800
CMD ["node", "dist/server.js"]
