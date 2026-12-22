# Bot Dashboard Agent

Outbound bridge for connecting an existing WhatsApp bot to the Bot Dashboard. The bot opens the authenticated connection to the dashboard; no inbound port is required on the bot host.

## Install from GitHub

```sh
npm install git+https://github.com/Aine-Team/bot-agent.git
```

The repository includes the built ESM and CommonJS bundles in `dist/`, so installing from GitHub does not require a build step or npm registry publication.

## Configure

Set these variables in the bot process environment (for example, its private `.env`):

```env
BD_DASHBOARD_URL=https://your-dashboard.example
BD_AGENT_TOKEN=one-time-token-from-dashboard-admin
BD_BOT_NAME=My bot
BD_AGENT_ENGINE=zapo-js
```

Use the dashboard origin only; do not add `/agent`, `/bot`, or `/socket.io`. Keep the token secret and never commit it.

## Start in an existing bot

Import `startBotAgent` from the installed package after the bot connection is initialized:

```js
import { startBotAgent } from '@aine/bot-agent'

await startBotAgent({
  engine: process.env.BD_AGENT_ENGINE || 'zapo-js',
  botName: process.env.BD_BOT_NAME,
})
```

`startBotAgent` reads `BD_DASHBOARD_URL` and `BD_AGENT_TOKEN` from the environment. The engine adapters need access to the bot's own live client and stores. See `src/adapters/` for supported adapters and capability mappings.

## Admin enrollment

1. In the dashboard open **Admin → Agent & host → Daftarkan agent**.
2. Choose an engine and create an enrollment token.
3. Copy it once into the bot process environment.
4. Restart the bot and confirm the agent appears online.
5. Assign the resulting bot to its owner from **Admin → Bots**.

## Development

```sh
bun install
bun run build
bun run test
```
