import { decryptToken } from './crypto'
import { prisma } from './prisma'

const TOKEN_URL = `https://login.microsoftonline.com/${process.env.MS_TENANT_ID}/oauth2/v2.0/token`

interface TokenResponse {
  access_token: string
  refresh_token?: string
  expires_in: number
}

// Exchange auth code for tokens (called once on OAuth callback)
export async function exchangeCode(code: string, codeVerifier: string): Promise<TokenResponse> {
  const params = new URLSearchParams({
    client_id: process.env.MS_CLIENT_ID!,
    client_secret: process.env.MS_CLIENT_SECRET!,
    code,
    redirect_uri: process.env.MS_REDIRECT_URI!,
    grant_type: 'authorization_code',
    code_verifier: codeVerifier,
    scope: 'Mail.Read Mail.ReadWrite Mail.Send offline_access openid profile',
  })
  const res = await fetch(TOKEN_URL, { method: 'POST', body: params })
  if (!res.ok) throw new Error(`Token exchange failed: ${await res.text()}`)
  return res.json()
}

// Refresh access token using stored refresh token
export async function refreshAccessToken(mailboxId: string): Promise<string> {
  const conn = await prisma.mailboxConnection.findUniqueOrThrow({ where: { id: mailboxId } })
  const refreshToken = decryptToken(conn.refreshTokenEncrypted)

  const params = new URLSearchParams({
    client_id: process.env.MS_CLIENT_ID!,
    client_secret: process.env.MS_CLIENT_SECRET!,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
    scope: 'Mail.Read Mail.ReadWrite Mail.Send offline_access',
  })

  const res = await fetch(TOKEN_URL, { method: 'POST', body: params })
  if (!res.ok) {
    await prisma.mailboxConnection.update({
      where: { id: mailboxId },
      data: { tokenStatus: 'REFRESH_FAILED' },
    })
    throw new Error(`Token refresh failed: ${await res.text()}`)
  }

  const data: TokenResponse = await res.json()

  // Store new refresh token if rotated
  if (data.refresh_token) {
    const { encryptToken } = await import('./crypto')
    await prisma.mailboxConnection.update({
      where: { id: mailboxId },
      data: {
        refreshTokenEncrypted: encryptToken(data.refresh_token),
        lastRefreshedAt: new Date(),
        tokenStatus: 'ACTIVE',
      },
    })
  }

  return data.access_token
}

// Fetch user profile from Graph
export async function getGraphUser(accessToken: string) {
  const res = await fetch('https://graph.microsoft.com/v1.0/me', {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!res.ok) throw new Error(`Graph /me failed: ${await res.text()}`)
  return res.json()
}

// Read unread messages (used for polling and test)
export async function getUnreadMessages(accessToken: string, top = 25) {
  const url = `https://graph.microsoft.com/v1.0/me/messages?$filter=isRead eq false&$top=${top}&$orderby=receivedDateTime desc&$select=id,conversationId,internetMessageId,subject,from,toRecipients,ccRecipients,receivedDateTime,bodyPreview,body,hasAttachments`
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!res.ok) throw new Error(`Graph messages failed: ${await res.text()}`)
  return res.json()
}

// Send an approved draft via Graph
export async function sendApprovedDraft(accessToken: string, payload: {
  toRecipients: { name: string; email: string }[]
  ccRecipients?: { name: string; email: string }[]
  subject: string
  bodyText: string
}) {
  const toRecipients = payload.toRecipients.map(r => ({
    emailAddress: { name: r.name, address: r.email }
  }))
  const ccRecipients = (payload.ccRecipients ?? []).map(r => ({
    emailAddress: { name: r.name, address: r.email }
  }))

  const res = await fetch('https://graph.microsoft.com/v1.0/me/sendMail', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      message: {
        subject: payload.subject,
        body: { contentType: 'Text', content: payload.bodyText },
        toRecipients,
        ccRecipients,
      },
      saveToSentItems: true,
    }),
  })
  if (!res.ok) throw new Error(`Graph sendMail failed: ${await res.text()}`)
}
