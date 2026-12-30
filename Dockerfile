FROM node:26-alpine
RUN npm install --global corepack && corepack enable
WORKDIR /app
COPY package.json yarn.lock .yarnrc.yml ./
COPY web/package.json web/
RUN yarn install --immutable
COPY . .
USER node
EXPOSE 4100
CMD ["node", "server/src/main.ts"]
