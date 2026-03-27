# Vercel Preview Deployment

## Deployment model

This project deploys to Vercel as a custom Express application using `src/server.ts`. The assistant UI remains a static file in `public/assistant.html`, and Vercel rewrites `/assistant` and `/focus` to that file for preview deployments.

## Build and runtime

- Install command: `npm install`
- Build command: `npm run build`
- Runtime entry: `src/server.ts`
- Local start command: `npm run dev`

On Vercel, long-running timers are disabled. The daily summary automation job should continue to run only in local/server environments, not inside a Vercel Function.

## Required Vercel environment variables

| Variable | Required | Used for | Environments |
| --- | --- | --- | --- |
| `MS_TENANT_ID` | Yes | Microsoft Entra tenant for Graph OAuth | Preview, Production |
| `MS_CLIENT_ID` | Yes | Microsoft OAuth app client ID | Preview, Production |
| `MS_CLIENT_SECRET` | Yes | Microsoft OAuth app client secret | Preview, Production |
| `MS_REDIRECT_URI` | Yes | OAuth callback URL for Microsoft sign-in | Preview, Production |
| `OPENAI_API_KEY` | Recommended | AI summaries, reply drafts, and assistant reasoning | Preview, Production |

## Preview notes

- Set `MS_REDIRECT_URI` to your preview callback URL: `https://<your-preview-host>/api/mailbox/connect/microsoft/callback`
- Add that exact callback URL to the Microsoft Entra app registration before testing OAuth
- Vercel Functions do not provide durable local disk storage. This repo now uses `/tmp/ms365-assistant-data` on Vercel so preview flows do not fail on write, but OAuth tokens and assistant state remain temporary and instance-local
- For durable production behavior, move token and assistant state storage out of the filesystem

## Post-deploy checks

1. Open `/` and confirm the health response loads
2. Open `/assistant` and confirm the assistant UI renders with version `v0.5.1-vercel-ready`
3. Open `/focus` directly and confirm the focus view loads on first paint
4. Verify browser requests to `/api/mailbox/*` and `/api/assistant/*` return expected responses
5. Test Microsoft OAuth using `/connect/microsoft` after the preview callback URL is registered
