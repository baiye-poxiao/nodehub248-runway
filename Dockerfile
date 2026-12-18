FROM node:22-alpine
WORKDIR /app
COPY package.json index.js ./
USER 65534:65534
EXPOSE 3000
ENV PORT=3000 NODE_ENV=production
CMD ["node", "--max-old-space-size=64", "index.js"]
