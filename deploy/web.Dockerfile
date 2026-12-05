# The web image: the built client and the reverse proxy in front of the API.
# Build it from the repository root:
#
#   docker build -f deploy/web.Dockerfile -t market-auction-web \
#     --build-arg VITE_SOCKET_URL=https://example.co.il .
#
# Everything the client needs to know is baked in at build time (VITE_* arguments).

FROM node:24-bookworm-slim AS build
WORKDIR /app/client
COPY client/package.json client/package-lock.json ./
RUN npm ci --legacy-peer-deps
COPY client ./
# The client and the API are served from one address, so the API is simply /api.
ARG VITE_API_URL=/api
# The site's own address, where the live connection (websocket) is opened.
ARG VITE_SOCKET_URL
ARG VITE_TURNSTILE_SITE_KEY=
ARG VITE_LEGAL_OPERATOR_NAME=
ARG VITE_LEGAL_OPERATOR_ID=
ARG VITE_LEGAL_ADDRESS=
ARG VITE_LEGAL_CONTACT_EMAIL=
ARG VITE_LEGAL_CONTACT_PHONE=
ARG VITE_ACCESSIBILITY_COORDINATOR_NAME=
ARG VITE_ACCESSIBILITY_COORDINATOR_EMAIL=
ARG VITE_ACCESSIBILITY_COORDINATOR_PHONE=
ARG VITE_LEGAL_LAST_UPDATED=
ARG VITE_LEGAL_REVIEWED=false
ENV VITE_API_URL=$VITE_API_URL VITE_SOCKET_URL=$VITE_SOCKET_URL VITE_TURNSTILE_SITE_KEY=$VITE_TURNSTILE_SITE_KEY \
    VITE_LEGAL_OPERATOR_NAME=$VITE_LEGAL_OPERATOR_NAME VITE_LEGAL_OPERATOR_ID=$VITE_LEGAL_OPERATOR_ID \
    VITE_LEGAL_ADDRESS=$VITE_LEGAL_ADDRESS VITE_LEGAL_CONTACT_EMAIL=$VITE_LEGAL_CONTACT_EMAIL \
    VITE_LEGAL_CONTACT_PHONE=$VITE_LEGAL_CONTACT_PHONE \
    VITE_ACCESSIBILITY_COORDINATOR_NAME=$VITE_ACCESSIBILITY_COORDINATOR_NAME \
    VITE_ACCESSIBILITY_COORDINATOR_EMAIL=$VITE_ACCESSIBILITY_COORDINATOR_EMAIL \
    VITE_ACCESSIBILITY_COORDINATOR_PHONE=$VITE_ACCESSIBILITY_COORDINATOR_PHONE \
    VITE_LEGAL_LAST_UPDATED=$VITE_LEGAL_LAST_UPDATED VITE_LEGAL_REVIEWED=$VITE_LEGAL_REVIEWED
# A build made for production must not pick up a developer's local .env files.
RUN rm -f .env .env.* && npx vite build

FROM caddy:2-alpine
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/client/dist /srv/client
