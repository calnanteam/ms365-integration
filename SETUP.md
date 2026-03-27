# Setup & First Run

## 1. Install dependencies
```bash
cd src
npm install
```

## 2. Configure environment
```bash
cp ../.env.example .env
```

Fill in:
- `MS_CLIENT_SECRET` — from Azure registration
- `TOKEN_ENCRYPTION_KEY` — generate: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`
- `SESSION_SECRET` — any random string
- `DATABASE_URL` — your PostgreSQL connection string
- `OPENAI_API_KEY` — for classification

## 3. Run database migration
```bash
npx prisma migrate dev --name init --schema=../schema.prisma
npx prisma generate --schema=../schema.prisma
```

## 4. Start Redis
```bash
# Docker:
docker run -d -p 6379:6379 redis:alpine
```

## 5. Start server
```bash
npm run dev
```

## 6. Connect matt@calnan.co
Open in browser:
```
http://localhost:3000/api/mailbox/connect/microsoft
```
Sign in as Matt → authorize → you'll get a JSON response with `mailboxId`.

## 7. Test mail read
```
GET http://localhost:3000/api/mailbox/{mailboxId}/test-read
```
Returns last 5 unread messages. Confirm `messageCount` > 0.

## 8. Ingestion
Polling starts automatically on server start for any active mailbox.
Check BullMQ — messages processed from `mail-poll` → `mail-process`.
Messages land in `InboundMessage` table classified and ready for review.
