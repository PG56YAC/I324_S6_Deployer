FROM node:24-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
# Version inscrite dans l'image par le pipeline (affichée en haut de la page)
ARG VERSION=locale
ENV VERSION=$VERSION
EXPOSE 3000
CMD ["node", "src/index.js"]
