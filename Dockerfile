FROM node:22-slim

WORKDIR /app

# Install OpenSSL for Prisma
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Install dependencies (including prisma CLI for migrate deploy & nest build)
COPY package*.json ./
RUN npm ci

# Copy application source and Prisma schema/migrations
COPY . .

# Generate Prisma Client and build NestJS into dist/main.js
RUN npm run build && test -f dist/main.js

ENV NODE_ENV=production
EXPOSE 3000

CMD ["sh", "-c", "npx prisma migrate deploy && npm run start:prod"]
