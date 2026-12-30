FROM node:26-alpine AS build
RUN npm install --global corepack && corepack enable
WORKDIR /app
COPY package.json yarn.lock .yarnrc.yml ./
COPY web/package.json web/
RUN yarn install --immutable
COPY . .
RUN mkdir -p web/dist && if grep -q '"build"' web/package.json; then yarn workspace demo-todo-web build; fi
# Leaves only what the server needs to run.
RUN yarn workspaces focus demo-todo --production

FROM node:26-alpine
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/contracts contracts
COPY --from=build /app/server server
COPY --from=build /app/web/dist web/dist
USER node
EXPOSE 4100
CMD ["node", "server/src/main.ts"]
