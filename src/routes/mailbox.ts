import { Router, Request, Response } from 'express'
import { randomBytes, createHash } from 'crypto'
import { exchangeCode, getGraphUser, getUnreadMessages } from '../lib/graph'
import { encryptToken } from '../lib/crypto'
import { prisma } from '../lib/prisma'

export const mailboxRouter = Router()

const TENANT_ID = process.env.MS_TENANT_ID!
const CLIENT_ID = process.env.MS_CLIENT_ID!
const REDIRECT_URI = process.env.MS_REDIRECT_URI!
const SCOPES = 'Mail.Read Mail.ReadWrite Mail.Send offline_access openid profile'

// ── GET /api/mailbox/connect/microsoft ──────────────────────────────────────
// Initiates OAuth flow — redirects to Microsoft login
mailboxRouter.get('/connect/microsoft', (req: Request, res: Response) => {
  // PKCE
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const state = randomBytes(16).toString('hex')

  req.session.oauthState = state
  req.session.oauthVerifier = verifier

  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    scope: SCOPES,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  })

  const authUrl = `https://login.microsoftonline.com/${TENANT_ID}/oauth2/v2.0/authorize?${params}`
  res.redirect(authUrl)
})

// ── GET /api/mailbox/connect/microsoft/callback ─────────────────────────────
// OAuth callback — exchanges code, stores mailbox connection
mailboxRouter.get('/connect/microsoft/callback', async (req: Request, res: Response) => {
  try {
    const { code, state, error } = req.query as Record<string, string>

    if (error) return res.status(400).json({ error, description: req.query.error_description })
    if (!code) return res.status(400).json({ error: 'No code received' })
    if (state !== req.session.oauthState) return res.status(400).json({ error: 'State mismatch' })

    const verifier = req.session.oauthVerifier
    if (!verifier) return res.status(400).json({ error: 'No PKCE verifier in session' })

    // Exchange code for tokens
    const tokens = await exchangeCode(code, verifier)
    if (!tokens.refresh_token) throw new Error('No refresh token returned — ensure offline_access scope is granted')

    // Fetch user profile
    const user = await getGraphUser(tokens.access_token)

    // Upsert mailbox connection
    const conn = await prisma.mailboxConnection.upsert({
      where: { emailAddress: user.mail ?? user.userPrincipalName },
      update: {
        refreshTokenEncrypted: encryptToken(tokens.refresh_token),
        tokenStatus: 'ACTIVE',
        lastRefreshedAt: new Date(),
        isActive: true,
      },
      create: {
        provider: 'microsoft',
        emailAddress: user.mail ?? user.userPrincipalName,
        providerUserId: user.id,
        tenantId: TENANT_ID,
        scopesGranted: SCOPES.split(' '),
        refreshTokenEncrypted: encryptToken(tokens.refresh_token),
        tokenStatus: 'ACTIVE',
        connectedAt: new Date(),
        lastRefreshedAt: new Date(),
        isActive: true,
      },
    })

    // Clear session PKCE values
    delete req.session.oauthState
    delete req.session.oauthVerifier

    res.json({ ok: true, mailboxId: conn.id, email: conn.emailAddress })
  } catch (err: any) {
    console.error('[OAuth callback error]', err)
    res.status(500).json({ error: err.message })
  }
})

// ── GET /api/mailbox ────────────────────────────────────────────────────────
mailboxRouter.get('/', async (_req: Request, res: Response) => {
  const connections = await prisma.mailboxConnection.findMany({
    select: {
      id: true, emailAddress: true, provider: true,
      tokenStatus: true, isActive: true,
      connectedAt: true, lastRefreshedAt: true,
    },
  })
  res.json(connections)
})

// ── GET /api/mailbox/:id/test ───────────────────────────────────────────────
// Test Graph mail access — reads first 5 unread messages
mailboxRouter.get('/:id/test', async (req: Request, res: Response) => {
  try {
    const { refreshAccessToken } = await import('../lib/graph')
    const accessToken = await refreshAccessToken(req.params.id)
    const data = await getUnreadMessages(accessToken, 5)
    res.json({
      ok: true,
      unreadCount: data.value?.length ?? 0,
      messages: (data.value ?? []).map((m: any) => ({
        id: m.id,
        conversationId: m.conversationId,
        subject: m.subject,
        from: m.from?.emailAddress,
        receivedAt: m.receivedDateTime,
      })),
    })
  } catch (err: any) {
    res.status(500).json({ error: err.message })
  }
})

// ── DELETE /api/mailbox/:id ─────────────────────────────────────────────────
mailboxRouter.delete('/:id', async (req: Request, res: Response) => {
  await prisma.mailboxConnection.update({
    where: { id: req.params.id },
    data: { isActive: false, tokenStatus: 'REVOKED' },
  })
  res.json({ ok: true })
})
