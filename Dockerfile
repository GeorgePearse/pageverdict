FROM node:24-bookworm-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && mkdir /data && chown node:node /data
COPY html.js server.js example.html ./
COPY public/ public/
ENV NODE_ENV=production HOST=0.0.0.0 DATA_DIR=/data PORT=3000
USER node
EXPOSE 3000
CMD ["node","server.js"]
