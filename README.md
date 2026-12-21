# Bale to Telegram File Transfer Bot

This is a Cloudflare Worker script that acts as a bridge to forward files from a Bale bot to a Telegram bot securely. Only authorized users defined in the configuration can use this bot.

## Features
- **File Forwarding**: Forwards Documents, Photos, Videos, and Audio files from Bale to Telegram.
- **Authorization**: Restricts usage to specific mapped users, preventing abuse.
- **Max File Size**: Supports transferring files up to 20 MB (Bale API limit for bots).
- **Serverless**: Runs on Cloudflare Workers (No need for a VPS).

---

## Prerequisites
1. **Cloudflare Account**: [Sign up here](https://dash.cloudflare.com/sign-up).
2. **Telegram Bot Token**: Get it from [@BotFather](https://t.me/BotFather).
3. **Bale Bot Token**: Get it from [@BotFather](https://ble.ir/botfather) in the Bale messenger.
4. **User IDs**: 
   - Get the Telegram User ID (e.g., using [@userinfobot](https://t.me/userinfobot))
   - Get the Bale User ID (e.g., using [@userinfo_idbot](https://ble.ir/userinfo_idbot))

---

## Configuration

**Never put tokens in `worker.js`.** All credentials are Worker secrets:

| Name | Value |
|---|---|
| `TELEGRAM_BOT_TOKEN` | Telegram bot token from @BotFather |
| `BALE_BOT_TOKEN` | Bale bot token from @BotFather |
| `WEBHOOK_SECRET` | Random string, e.g. `openssl rand -hex 32`. Bale's Bot API has no `secret_token` header, so the webhook lives on the secret path `/endpoint/<WEBHOOK_SECRET>`; treat the full webhook URL as a password and rotate this secret if it leaks. |
| `ADMIN_SECRET` | Another random string; required in the `x-admin-secret` header to call `/rw`. |
| `USER_MAPPING` | JSON object mapping Bale user IDs to Telegram user IDs, e.g. `{"123456789":"987654321"}` |

Set them with Wrangler:

```bash
npx wrangler secret put TELEGRAM_BOT_TOKEN
npx wrangler secret put BALE_BOT_TOKEN
npx wrangler secret put WEBHOOK_SECRET
npx wrangler secret put ADMIN_SECRET
npx wrangler secret put USER_MAPPING
```

Or in the Cloudflare Dashboard: your Worker → **Settings → Variables and Secrets → Add** (choose type **Secret**).

For local development, copy the same names into a `.dev.vars` file. It is git-ignored; never commit it.

---

## Deployment

### Method 1: Using npm (Wrangler) - Recommended

1. Install dependencies: `npm install`
2. Log in: `npx wrangler login`
3. Set the secrets above.
4. Deploy: `npm run deploy`

### Method 2: Manual Deployment via Cloudflare Dashboard

1. Log in to the [Cloudflare Dashboard](https://dash.cloudflare.com/) → **Workers & Pages** → **Create Worker** → **Deploy**.
2. Click **Edit Code**, replace the default code with `worker.js`, and **Save and Deploy**.
3. Add the five secrets under **Settings → Variables and Secrets** (do not paste tokens into the code).

---

## Setting Up the Webhook

After deploying and setting secrets, register the webhook by calling `/rw` **with your admin secret header**:

```bash
curl -H "x-admin-secret: YOUR_ADMIN_SECRET" https://YOUR_WORKER_DOMAIN.workers.dev/rw
```

Expected response: `{"ok":true}`. Without the header the endpoint returns 404 on purpose.

---

## Usage
1. Open your Bale bot.
2. Send `/start` to verify the bot is responding.
3. Send any file, photo, video, or audio (under 20MB). 
4. The bot will download it and automatically upload it to the corresponding Telegram user.
