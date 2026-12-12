# SquarePilot AI

Mobile-first private PWA for AI-assisted Binance Square publishing.

## What is included

- Mobile dashboard and installable PWA shell.
- Admin password login.
- Encrypted-at-rest Binance Square and Gemini API credentials (AES-256-GCM).
- Google Gemini text generation.
- Binance USDT-M Futures public market data.
- RSS news monitoring with duplicate URL tracking.
- 3 daily server-side scheduled posts in Asia/Dhaka (09:00, 14:00, 20:00).
- Breaking-news scan every 30 minutes; maximum 4 successful posts/day by default.
- Post history stored in PostgreSQL.
- Optional Gemini-generated image and publishing through the official Binance Square Skill.
- Optional Futures affiliate URL insertion.

## Important Binance limitation

This project installs and calls Binance's official `binance-skills-hub/skills/binance/square-post` scripts. The official current skill supports text, image (up to 4), article-cover and video publishing. It does **not** expose a documented native Futures chart-widget attachment, Square post-history read API, or scheduling endpoint. Therefore:
- The app stores its own post history.
- The app can include `$BTC` cashtags and a normal Binance Futures market URL.
- It cannot honestly claim to attach the native `BTCUSDT Perp` interactive chart card. That requires a supported Binance API feature.
- The Binance posting key is only for Square publishing; it is not a trading key. This app does not place trades.

Official skill: https://github.com/binance/binance-skills-hub/tree/main/skills/binance/square-post

## Deploy (recommended)

1. Create a private GitHub repository named `squarepilot-ai`.
2. Upload this project.
3. Create a PostgreSQL database on Render.
4. Create a Render Web Service from the repository using the included `Dockerfile`, or use the included `render.yaml` Blueprint.
5. Set these environment variables:
   - `APP_ENCRYPTION_KEY`: exactly 64 hex characters. Generate with `openssl rand -hex 32`.
   - `SESSION_SECRET`: a long random secret. Generate with `openssl rand -base64 48`.
   - `ADMIN_PASSWORD_HASH`: bcrypt hash of your chosen admin password.
   - `DATABASE_URL`: PostgreSQL connection string (Render supplies it through the Blueprint).
   - `COOKIE_SECURE=true`, `NODE_ENV=production`.
6. Generate a bcrypt password hash locally:
   ```bash
   node -e "const b=require('bcryptjs'); console.log(b.hashSync('YOUR-STRONG-PASSWORD', 12))"
   ```
   Replace the example password immediately; do not commit it.
7. Deploy. Open the service URL on your phone. In Safari/Chrome choose **Add to Home Screen**.
8. In **API Settings**, paste:
   - Binance Square Posting API Key from https://www.binance.com/square/creator-center/home
   - Google Gemini API key from Google AI Studio.
9. Save settings, then use **Test Gemini** and **Check Binance setup**.
10. Enable automation only after checking your API keys, daily settings and generated drafts.

## Local development

Requires Node.js 20+, PostgreSQL and Git.

```bash
cp .env.example .env
npm install
# Install the official skill into ./vendor/binance-skills-hub
git clone --depth 1 https://github.com/binance/binance-skills-hub.git vendor/binance-skills-hub
npm run dev
```

Set `BINANCE_SQUARE_SKILL_DIR=./vendor/binance-skills-hub/skills/binance/square-post` if needed.

## Security

- Never commit `.env`, API keys, database passwords or generated credentials.
- Use a private repository.
- Use a strong unique admin password.
- Use a long random `SESSION_SECRET` and a fresh `APP_ENCRYPTION_KEY`.
- If the encryption key is lost, encrypted API settings cannot be decrypted.
- Rotate keys immediately if they are exposed.
- Use a dedicated Square posting key; do not use a Binance trading key.
- This MVP is intended for one private admin. Add stronger account management and backups before sharing it with other users.

## Automation behavior

- Scheduled posts run at 09:00, 14:00 and 20:00 Asia/Dhaka.
- RSS feeds are checked every 30 minutes.
- At most one detected breaking-news item is posted per scan.
- `dailyMax` defaults to 4. The first 3 posts are scheduled; a breaking-news post can use the fourth slot.
- The current RSS importance filter is intentionally simple and should be refined before unattended production use.
- The UI's "Check Binance setup" does not send a test post.

## Native Futures chart card

The Square API skill does not document a way to attach the interactive chart card shown in the Binance mobile composer. The generated post may contain a coin cashtag and a normal market URL, but that is not the same as a native embedded chart. Do not use browser automation or undocumented endpoints with account credentials to fake this feature.
