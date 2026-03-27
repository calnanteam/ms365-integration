import { Router } from "express";
import axios from "axios";
import dotenv from "dotenv";
import path from "path";
import fs from "fs";
import { resolveWritableDataFile } from "../lib/runtimePaths";

dotenv.config({ path: path.resolve(process.cwd(), ".env") });

const router = Router();

const EXPECTED_CALLBACK_URI = "http://localhost:3000/api/mailbox/connect/microsoft/callback";
const TOKENS_FILE_PATH = resolveWritableDataFile("ms_tokens.json");
const TOKEN_REFRESH_BUFFER_SECONDS = 60;
const INBOX_MESSAGES_URL = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox/messages?$top=500&$select=id,conversationId,subject,from,toRecipients,ccRecipients,bodyPreview,receivedDateTime,isRead,hasAttachments&$orderby=receivedDateTime DESC";
const INBOX_FOLDER_URL = "https://graph.microsoft.com/v1.0/me/mailFolders/inbox?$select=totalItemCount,unreadItemCount";
const MICROSOFT_SCOPES = "offline_access Mail.ReadWrite Mail.Send Calendars.ReadWrite";

interface StoredTokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  timestamp: number;
}

function toGraphUtcDateTime(value: string): string | null {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString().replace(/\.\d{3}Z$/, "");
}

function toIsoResponseDateTime(value?: string, timeZone?: string): string {
  if (!value) return "";
  const normalized = timeZone === "UTC" && !/[zZ]|[+\-]\d\d:\d\d$/.test(value) ? `${value}Z` : value;
  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
}

function normalizeCalendarEvent(event: any) {
  return {
    id: event.id || "",
    title: event.subject || "",
    start: toIsoResponseDateTime(event.start?.dateTime, event.start?.timeZone),
    end: toIsoResponseDateTime(event.end?.dateTime, event.end?.timeZone),
    location: event.location?.displayName || "",
    organizer: event.organizer?.emailAddress?.name || event.organizer?.emailAddress?.address || "",
    attendeeCount: Array.isArray(event.attendees) ? event.attendees.length : 0,
  };
}

function normalizeRecipients(value: any[]): Array<{ name: string; email: string }> {
  return Array.isArray(value)
    ? value
      .map((recipient: any) => ({
        name: String(recipient?.emailAddress?.name || "").trim(),
        email: String(recipient?.emailAddress?.address || "").trim().toLowerCase(),
      }))
      .filter((recipient) => !!recipient.email)
    : [];
}

function htmlToReadableText(value: string): string {
  return String(value || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<head[\s\S]*?<\/head>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<li>/gi, '\n- ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\r/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

async function resolveInlineCidImages(token: string, messageId: string, html: string): Promise<string> {
  const sourceHtml = String(html || '');
  if (!/src=["']cid:/i.test(sourceHtml)) return sourceHtml;

  const cidMatches = Array.from(sourceHtml.matchAll(/src=["']cid:([^"'>\s]+)["']/gi))
    .map((match) => String(match[1] || '').replace(/[<>]/g, '').trim().toLowerCase())
    .filter((value, index, arr) => value && arr.indexOf(value) === index);

  if (!cidMatches.length) return sourceHtml;

  try {
    const attachmentsResponse = await axios.get(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(messageId)}/attachments?$top=50&$select=id,name,contentType,isInline,contentId,contentBytes`,
      { headers: { Authorization: `Bearer ${token}` } }
    );

    const attachments = Array.isArray(attachmentsResponse.data?.value) ? attachmentsResponse.data.value : [];
    const cidMap = attachments.reduce((acc: Record<string, string>, attachment: any) => {
      const contentId = String(attachment?.contentId || '').replace(/[<>]/g, '').trim().toLowerCase();
      const contentType = String(attachment?.contentType || '').trim();
      const contentBytes = String(attachment?.contentBytes || '').trim();
      const isInline = attachment?.isInline === true;
      if (!isInline || !contentId || !contentBytes || !contentType.startsWith('image/')) return acc;
      acc[contentId] = `data:${contentType};base64,${contentBytes}`;
      return acc;
    }, {} as Record<string, string>);

    return sourceHtml.replace(/src=(["'])cid:([^"'>\s]+)\1/gi, (full, quote, cidValue) => {
      const normalizedCid = String(cidValue || '').replace(/[<>]/g, '').trim().toLowerCase();
      const resolved = cidMap[normalizedCid];
      return resolved ? `src=${quote}${resolved}${quote}` : full;
    });
  } catch (err: any) {
    console.error('[mailbox/message-content-inline-images]', err.response?.data || err.message);
    return sourceHtml;
  }
}

function parseAttendees(value: unknown) {
  if (typeof value !== "string") return [];

  return value
    .split(",")
    .map((email) => email.trim())
    .filter((email, index, arr) => email && arr.indexOf(email) === index)
    .map((email) => ({
      emailAddress: { address: email },
      type: "required",
    }));
}

function oauthConfig() {
  const clientId = process.env.MS_CLIENT_ID || process.env.MICROSOFT_CLIENT_ID || "";
  const clientSecret = process.env.MS_CLIENT_SECRET || process.env.MICROSOFT_CLIENT_SECRET || "";
  const tenantId = process.env.MS_TENANT_ID || process.env.MICROSOFT_TENANT_ID || "";
  const redirectUri = process.env.MS_REDIRECT_URI || process.env.MICROSOFT_REDIRECT_URI || EXPECTED_CALLBACK_URI;

  return { clientId, clientSecret, tenantId, redirectUri };
}

let tokenStore: StoredTokens | null = null;
let accessToken: string | null = null;

function ensureTokenFileDirectory() {
  const dirPath = path.dirname(TOKENS_FILE_PATH);
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function loadStoredTokens(): StoredTokens | null {
  try {
    if (!fs.existsSync(TOKENS_FILE_PATH)) return null;
    const raw = fs.readFileSync(TOKENS_FILE_PATH, "utf8");
    const parsed = JSON.parse(raw) as StoredTokens;

    if (!parsed?.refresh_token) return null;
    if (!parsed?.access_token && !parsed?.refresh_token) return null;
    if (!parsed?.expires_in || !parsed?.timestamp) return null;

    return parsed;
  } catch (err) {
    console.error("[OAuth tokens] failed to load token file", err);
    return null;
  }
}

function saveStoredTokens(tokens: StoredTokens) {
  try {
    ensureTokenFileDirectory();
    fs.writeFileSync(TOKENS_FILE_PATH, JSON.stringify(tokens, null, 2), "utf8");
  } catch (err) {
    console.error("[OAuth tokens] failed to save token file", err);
  }
}

function isAccessTokenExpired(tokens: StoredTokens): boolean {
  const expiresAt = tokens.timestamp + tokens.expires_in * 1000;
  const refreshAt = expiresAt - TOKEN_REFRESH_BUFFER_SECONDS * 1000;
  return Date.now() >= refreshAt;
}

async function refreshAccessTokenFromRefreshToken(refreshToken: string): Promise<StoredTokens> {
  const { clientId, clientSecret, tenantId } = oauthConfig();

  if (!clientId || !clientSecret || !tenantId) {
    throw new Error("OAuth config missing: client_id/client_secret/tenant_id");
  }

  const payload = new URLSearchParams({
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
    scope: MICROSOFT_SCOPES
  });

  const tokenResponse = await axios.post(
    `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`,
    payload,
    { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
  );

  const data = tokenResponse.data;

  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token || refreshToken,
    expires_in: data.expires_in,
    timestamp: Date.now(),
  };
}

export async function ensureValidAccessToken(): Promise<string | null> {
  if (!tokenStore) {
    tokenStore = loadStoredTokens();
    if (tokenStore?.access_token) {
      accessToken = tokenStore.access_token;
    }
  }

  if (!tokenStore?.refresh_token) {
    return null;
  }

  if (tokenStore.access_token && !isAccessTokenExpired(tokenStore)) {
    accessToken = tokenStore.access_token;
    return accessToken;
  }

  try {
    const refreshed = await refreshAccessTokenFromRefreshToken(tokenStore.refresh_token);
    tokenStore = refreshed;
    accessToken = refreshed.access_token;
    saveStoredTokens(refreshed);
    console.log("[OAuth tokens] access token refreshed");
    return accessToken;
  } catch (err: any) {
    console.error("[OAuth tokens] refresh failed, manual login required", err.response?.data || err.message);
    accessToken = null;
    tokenStore = null;
    return null;
  }
}

async function startupTokenRestore() {
  const existing = loadStoredTokens();
  if (!existing?.refresh_token) {
    console.log("[OAuth startup] no stored refresh token found");
    return;
  }

  tokenStore = existing;
  accessToken = existing.access_token || null;

  try {
    const refreshed = await refreshAccessTokenFromRefreshToken(existing.refresh_token);
    tokenStore = refreshed;
    accessToken = refreshed.access_token;
    saveStoredTokens(refreshed);
    console.log("[OAuth startup] restored session from refresh token");
  } catch (err: any) {
    console.error("[OAuth startup] token restore failed; manual login required", err.response?.data || err.message);
    accessToken = null;
    tokenStore = null;
  }
}

void startupTokenRestore();

// CONNECT
router.get("/connect/microsoft", (req, res) => {
  const { clientId, tenantId, redirectUri } = oauthConfig();

  if (!clientId || !tenantId) {
    return res.status(500).send("OAuth config missing: client ID or tenant ID not set");
  }

  const base = `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/authorize`;

  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: redirectUri,
    response_mode: "query",
    scope: MICROSOFT_SCOPES
  });

  res.redirect(`${base}?${params.toString()}`);
});

// CALLBACK
router.get("/connect/microsoft/callback", async (req, res) => {
  const code = req.query.code as string;
  const { clientId, clientSecret, tenantId, redirectUri } = oauthConfig();

  console.log("[OAuth debug] token exchange preflight", {
    clientIdDefined: !!clientId,
    clientSecretDefined: !!clientSecret,
    tenantIdDefined: !!tenantId,
    codeDefined: !!code,
    redirectUri,
    redirectUriMatchesExpected: redirectUri === EXPECTED_CALLBACK_URI,
  });

  if (!code) {
    return res.status(400).send("OAuth callback missing authorization code");
  }

  if (!clientId || !clientSecret || !tenantId) {
    return res.status(500).send("OAuth config missing: client_id/client_secret/tenant_id");
  }

  try {
    const tokenPayload = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      scope: MICROSOFT_SCOPES,
    });

    console.log("[OAuth debug] token payload check", {
      hasClientId: tokenPayload.has("client_id"),
      hasClientSecret: tokenPayload.has("client_secret"),
      hasCode: tokenPayload.has("code"),
      hasRedirectUri: tokenPayload.has("redirect_uri"),
      hasGrantType: tokenPayload.has("grant_type"),
      grantType: tokenPayload.get("grant_type"),
      redirectUri: tokenPayload.get("redirect_uri"),
    });

    const tokenResponse = await axios.post(
      `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`,
      tokenPayload,
      {
        headers: { "Content-Type": "application/x-www-form-urlencoded" }
      }
    );

    const data = tokenResponse.data;
    const stored: StoredTokens = {
      access_token: data.access_token,
      refresh_token: data.refresh_token || "",
      expires_in: data.expires_in,
      timestamp: Date.now(),
    };

    accessToken = stored.access_token;
    tokenStore = stored;
    saveStoredTokens(stored);

    if (!stored.refresh_token) {
      console.warn("[OAuth tokens] no refresh_token returned; re-login may be required on restart");
    }

    res.send("Connected. Now go to /api/mailbox/inbox/normalized");
  } catch (err: any) {
    const azureError = err.response?.data;
    console.error("[OAuth token exchange failed]", azureError || err.message);
    const description = azureError?.error_description || err.message || "Unknown OAuth error";
    res.status(500).send(`Token exchange failed: ${description}`);
  }
});

// NORMALIZED INBOX
router.get("/inbox/normalized", async (req, res) => {
  try {
    const token = await ensureValidAccessToken();

    if (!token) {
      return res.send("Not connected. Run /connect/microsoft first.");
    }

    const normalizeEmails = (msgs: any[]) => msgs.map((msg: any) => ({
      id: msg.id,
      conversationId: msg.conversationId || "",
      subject: msg.subject || "",
      fromName: msg.from?.emailAddress?.name || "",
      fromEmail: msg.from?.emailAddress?.address || "",
      toRecipients: normalizeRecipients(msg.toRecipients),
      ccRecipients: normalizeRecipients(msg.ccRecipients),
      preview: msg.bodyPreview || "",
      receivedAt: msg.receivedDateTime || "",
      unread: msg.isRead === false,
      hasAttachments: msg.hasAttachments === true,
      source: "microsoft"
    }));

    const [response, inboxFolderResponse] = await Promise.all([
      axios.get(
        INBOX_MESSAGES_URL,
        {
          headers: {
            Authorization: `Bearer ${token}`
          }
        }
      ),
      axios.get(
        INBOX_FOLDER_URL,
        {
          headers: {
            Authorization: `Bearer ${token}`
          }
        }
      )
    ]);

    const emails = normalizeEmails(response.data.value || []);
    const totalCount = typeof inboxFolderResponse.data?.totalItemCount === "number"
      ? inboxFolderResponse.data.totalItemCount
      : emails.length;

    res.json({
      ok: true,
      count: emails.length,
      totalCount,
      messages: emails
    });
  } catch (err: any) {
    // If token was rejected unexpectedly, attempt one forced refresh and retry once
    if (err.response?.status === 401 && tokenStore?.refresh_token) {
      try {
        const refreshed = await refreshAccessTokenFromRefreshToken(tokenStore.refresh_token);
        tokenStore = refreshed;
        accessToken = refreshed.access_token;
        saveStoredTokens(refreshed);

        const normalizeEmails = (msgs: any[]) => msgs.map((msg: any) => ({
          id: msg.id,
          conversationId: msg.conversationId || "",
          subject: msg.subject || "",
          fromName: msg.from?.emailAddress?.name || "",
          fromEmail: msg.from?.emailAddress?.address || "",
          toRecipients: normalizeRecipients(msg.toRecipients),
          ccRecipients: normalizeRecipients(msg.ccRecipients),
          preview: msg.bodyPreview || "",
          receivedAt: msg.receivedDateTime || "",
          unread: msg.isRead === false,
          hasAttachments: msg.hasAttachments === true,
          source: "microsoft"
        }));

        const [retryResponse, retryInboxFolderResponse] = await Promise.all([
          axios.get(
            INBOX_MESSAGES_URL,
            { headers: { Authorization: `Bearer ${refreshed.access_token}` } }
          ),
          axios.get(
            INBOX_FOLDER_URL,
            { headers: { Authorization: `Bearer ${refreshed.access_token}` } }
          )
        ]);

        const emails = normalizeEmails(retryResponse.data.value || []);
        const totalCount = typeof retryInboxFolderResponse.data?.totalItemCount === "number"
          ? retryInboxFolderResponse.data.totalItemCount
          : emails.length;

        return res.json({
          ok: true,
          count: emails.length,
          totalCount,
          messages: emails
        });
      } catch (retryErr: any) {
        console.error("[OAuth tokens] forced refresh retry failed", retryErr.response?.data || retryErr.message);
      }
    }

    console.error(err.response?.data || err.message);
    res.status(500).send("Failed to fetch inbox");
  }
});

// LIST ATTACHMENTS for a message (non-inline only)
router.get("/messages/:id/attachments", async (req, res) => {
  try {
    const token = await ensureValidAccessToken();
    if (!token) return res.status(401).json({ error: "Not connected." });
    const response = await axios.get(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(req.params.id)}/attachments?$select=id,name,contentType,size,isInline`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const attachments = (response.data?.value || [])
      .filter((att: any) => !att.isInline)
      .map((att: any) => ({
        id: att.id,
        name: String(att.name || "attachment"),
        contentType: String(att.contentType || "application/octet-stream"),
        size: typeof att.size === "number" ? att.size : null,
      }));
    return res.json({ ok: true, attachments });
  } catch (err: any) {
    console.error("[mailbox/attachments]", err.response?.data || err.message);
    return res.status(500).json({ error: "Failed to fetch attachments" });
  }
});

// DOWNLOAD ATTACHMENT
router.get("/messages/:id/attachments/:attachmentId/download", async (req, res) => {
  try {
    const token = await ensureValidAccessToken();
    if (!token) return res.status(401).json({ error: "Not connected." });
    const response = await axios.get(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(req.params.id)}/attachments/${encodeURIComponent(req.params.attachmentId)}`,
      { headers: { Authorization: `Bearer ${token}` } }
    );
    const att = response.data;
    const buffer = Buffer.from(String(att?.contentBytes || ""), "base64");
    res.setHeader("Content-Disposition", `attachment; filename="${String(att?.name || "attachment").replace(/"/g, "")}"`);
    res.setHeader("Content-Type", String(att?.contentType || "application/octet-stream"));
    res.setHeader("Content-Length", String(buffer.length));
    return res.end(buffer);
  } catch (err: any) {
    console.error("[mailbox/download]", err.response?.data || err.message);
    return res.status(500).json({ error: "Failed to download attachment" });
  }
});

// LIST FOLDERS (for move action)
router.get("/folders", async (_req, res) => {
  try {
    const token = await ensureValidAccessToken();
    if (!token) return res.status(401).json({ error: "Not connected. Run /connect/microsoft first." });

    const response = await axios.get(
      "https://graph.microsoft.com/v1.0/me/mailFolders?$top=200&$select=id,displayName,totalItemCount,unreadItemCount",
      { headers: { Authorization: `Bearer ${token}` } }
    );

    const folders = (response.data.value ?? []).map((f: any) => ({
      id: f.id,
      name: f.displayName,
      unreadCount: f.unreadItemCount ?? 0,
      totalCount: f.totalItemCount ?? 0,
    }));

    res.json({ ok: true, folders });
  } catch (err: any) {
    console.error("[mailbox/folders]", err.response?.data || err.message);
    res.status(500).json({ error: "Failed to load folders" });
  }
});

// DELETE MESSAGE (move to Deleted Items)
router.post("/messages/:id/delete", async (req, res) => {
  try {
    const token = await ensureValidAccessToken();
    if (!token) return res.status(401).json({ error: "Not connected. Run /connect/microsoft first." });

    await axios.post(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(req.params.id)}/move`,
      { destinationId: "deleteditems" },
      { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }
    );

    res.json({ ok: true });
  } catch (err: any) {
    console.error("[mailbox/delete]", err.response?.data || err.message);
    res.status(500).json({ error: "Failed to delete message" });
  }
});

// ARCHIVE MESSAGE (move to Archive folder)
router.post("/messages/:id/archive", async (req, res) => {
  try {
    const token = await ensureValidAccessToken();
    if (!token) return res.status(401).json({ error: "Not connected. Run /connect/microsoft first." });

    const archiveFolder = await axios.get("https://graph.microsoft.com/v1.0/me/mailFolders/archive?$select=id", {
      headers: { Authorization: `Bearer ${token}` },
    });

    const archiveId = archiveFolder.data?.id;
    if (!archiveId) return res.status(500).json({ error: "Archive folder not found" });

    await axios.post(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(req.params.id)}/move`,
      { destinationId: archiveId },
      { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }
    );

    res.json({ ok: true });
  } catch (err: any) {
    console.error("[mailbox/archive]", err.response?.data || err.message);
    res.status(500).json({ error: "Failed to archive message" });
  }
});

// MARK READ / UNREAD
router.post("/messages/:id/read-state", async (req, res) => {
  try {
    const token = await ensureValidAccessToken();
    if (!token) return res.status(401).json({ error: "Not connected. Run /connect/microsoft first." });

    const isRead = req.body?.isRead;
    if (typeof isRead !== "boolean") return res.status(400).json({ error: "isRead boolean is required" });

    await axios.patch(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(req.params.id)}`,
      { isRead },
      { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }
    );

    res.json({ ok: true, isRead });
  } catch (err: any) {
    console.error("[mailbox/read-state]", err.response?.data || err.message);
    res.status(500).json({ error: "Failed to update read state" });
  }
});

// MOVE MESSAGE TO FOLDER
router.post("/messages/:id/move", async (req, res) => {
  try {
    const token = await ensureValidAccessToken();
    if (!token) return res.status(401).json({ error: "Not connected. Run /connect/microsoft first." });

    const destinationId = req.body?.destinationId;
    if (!destinationId || typeof destinationId !== "string") {
      return res.status(400).json({ error: "destinationId is required" });
    }

    await axios.post(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(req.params.id)}/move`,
      { destinationId },
      { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }
    );

    res.json({ ok: true, destinationId });
  } catch (err: any) {
    console.error("[mailbox/move]", err.response?.data || err.message);
    res.status(500).json({ error: "Failed to move message" });
  }
});

// GET THREAD MESSAGES FOR A MESSAGE (same conversationId)
router.get("/messages/:id/thread", async (req, res) => {
  try {
    const token = await ensureValidAccessToken();
    if (!token) return res.status(401).json({ error: "Not connected. Run /connect/microsoft first." });

    const sourceMessageResponse = await axios.get(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(req.params.id)}?$select=id,conversationId`,
      { headers: { Authorization: `Bearer ${token}` } }
    );

    const conversationId = sourceMessageResponse.data?.conversationId;
    if (!conversationId) {
      return res.json({ ok: true, conversationId: null, messages: [] });
    }

    const conversationFilter = conversationId.replace(/'/g, "''");
    const threadResponse = await axios.get(
      `https://graph.microsoft.com/v1.0/me/messages?$top=100&$select=id,conversationId,subject,from,bodyPreview,body,receivedDateTime,isRead&$filter=conversationId eq '${conversationFilter}'`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Prefer: 'outlook.body-content-type="text"',
        },
      }
    );

    const threadMessages = (threadResponse.data?.value ?? [])
      .map((msg: any) => ({
        id: msg.id,
        conversationId: msg.conversationId || "",
        subject: msg.subject || "",
        fromName: msg.from?.emailAddress?.name || "",
        fromEmail: msg.from?.emailAddress?.address || "",
        preview: msg.bodyPreview || "",
        bodyText: msg.body?.content || msg.bodyPreview || "",
        receivedAt: msg.receivedDateTime || "",
        unread: msg.isRead === false,
      }))
      .sort((a: any, b: any) => {
        const aTime = a.receivedAt ? new Date(a.receivedAt).getTime() : 0;
        const bTime = b.receivedAt ? new Date(b.receivedAt).getTime() : 0;
        return aTime - bTime;
      });

    res.json({ ok: true, conversationId, messages: threadMessages });
  } catch (err: any) {
    console.error("[mailbox/thread]", err.response?.data || err.message);
    res.status(500).json({ error: "Failed to load thread" });
  }
});

// GET FULL MESSAGE CONTENT FOR READING PANE
router.get("/messages/:id/content", async (req, res) => {
  try {
    const token = await ensureValidAccessToken();
    if (!token) return res.status(401).json({ error: "Not connected. Run /connect/microsoft first." });

    const response = await axios.get(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(req.params.id)}?$select=id,body,bodyPreview`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      }
    );

    const contentType = String(response.data?.body?.contentType || "text").toLowerCase();
    const bodyContent = String(response.data?.body?.content || "");
    const bodyHtml = contentType === "html"
      ? await resolveInlineCidImages(token, String(response.data?.id || req.params.id), bodyContent)
      : "";
    const bodyText = contentType === "html"
      ? (htmlToReadableText(bodyHtml) || String(response.data?.bodyPreview || ""))
      : (bodyContent || String(response.data?.bodyPreview || ""));

    return res.json({
      ok: true,
      id: response.data?.id || req.params.id,
      contentType,
      bodyText,
      bodyHtml,
    });
  } catch (err: any) {
    console.error("[mailbox/message-content]", err.response?.data || err.message);
    return res.status(500).json({ error: "Failed to load message content" });
  }
});

// UPCOMING CALENDAR EVENTS
router.get("/calendar/upcoming", async (req, res) => {
  try {
    const token = await ensureValidAccessToken();
    if (!token) return res.status(401).json({ error: "Not connected. Run /connect/microsoft first." });

    const now = new Date();
    const end = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

    const response = await axios.get(
      "https://graph.microsoft.com/v1.0/me/calendarView",
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Prefer: 'outlook.timezone="UTC"',
        },
        params: {
          startDateTime: now.toISOString(),
          endDateTime: end.toISOString(),
          $top: 25,
          $orderby: "start/dateTime",
          $select: "id,subject,start,end,location,organizer,attendees",
        },
      }
    );

    const events = (response.data?.value ?? [])
      .map(normalizeCalendarEvent)
      .sort((a: any, b: any) => {
        const aTime = a.start ? new Date(a.start).getTime() : 0;
        const bTime = b.start ? new Date(b.start).getTime() : 0;
        return aTime - bTime;
      });
    res.json({ ok: true, windowStart: now.toISOString(), windowEnd: end.toISOString(), events });
  } catch (err: any) {
    console.error("[calendar/upcoming]", err.response?.data || err.message);
    res.status(500).json({ error: "Failed to load upcoming events" });
  }
});

// CREATE CALENDAR EVENT
router.post("/calendar/events", async (req, res) => {
  try {
    const token = await ensureValidAccessToken();
    if (!token) return res.status(401).json({ error: "Not connected. Run /connect/microsoft first." });

    const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
    const start = typeof req.body?.start === "string" ? req.body.start : "";
    const end = typeof req.body?.end === "string" ? req.body.end : "";
    const location = typeof req.body?.location === "string" ? req.body.location.trim() : "";
    const attendees = parseAttendees(req.body?.attendees);
    const notes = typeof req.body?.body === "string" ? req.body.body.trim() : "";

    if (!title || !start || !end) {
      return res.status(400).json({ error: "title, start, and end are required" });
    }

    const graphStart = toGraphUtcDateTime(start);
    const graphEnd = toGraphUtcDateTime(end);
    if (!graphStart || !graphEnd) {
      return res.status(400).json({ error: "Invalid start or end datetime" });
    }

    if (new Date(start).getTime() >= new Date(end).getTime()) {
      return res.status(400).json({ error: "End must be after start" });
    }

    const response = await axios.post(
      "https://graph.microsoft.com/v1.0/me/events",
      {
        subject: title,
        start: { dateTime: graphStart, timeZone: "UTC" },
        end: { dateTime: graphEnd, timeZone: "UTC" },
        location: location ? { displayName: location } : undefined,
        attendees: attendees.length ? attendees : undefined,
        body: notes ? { contentType: "text", content: notes } : undefined,
      },
      {
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Prefer: 'outlook.timezone="UTC"',
        },
      }
    );

    res.json({ ok: true, event: normalizeCalendarEvent(response.data) });
  } catch (err: any) {
    console.error("[calendar/create]", err.response?.data || err.message);
    res.status(500).json({ error: "Failed to create calendar event" });
  }
});

// SEND REPLY
router.post("/messages/:id/reply", async (req, res) => {
  try {
    const token = await ensureValidAccessToken();
    if (!token) return res.status(401).json({ error: "Not connected." });

    const body = req.body?.body;
    if (typeof body !== "string" || !body.trim()) {
      return res.status(400).json({ error: "Reply body is required" });
    }

    const htmlContent = body
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;")
      .replace(/\r\n|\r|\n/g, "<br>");

    await axios.post(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(req.params.id)}/reply`,
      {
        message: {
          body: {
            contentType: "HTML",
            content: htmlContent,
          },
        },
      },
      { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }
    );

    res.json({ ok: true });
  } catch (err: any) {
    console.error("[mailbox/reply]", err.response?.data || err.message);
    res.status(500).json({ error: "Failed to send reply" });
  }
});

// SEND REPLY ALL
router.post("/messages/:id/reply-all", async (req, res) => {
  try {
    const token = await ensureValidAccessToken();
    if (!token) return res.status(401).json({ error: "Not connected." });

    const body = req.body?.body;
    if (typeof body !== "string" || !body.trim()) {
      return res.status(400).json({ error: "Reply body is required" });
    }

    const htmlContent = body
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\"/g, "&quot;")
      .replace(/'/g, "&#39;")
      .replace(/\r\n|\r|\n/g, "<br>");

    await axios.post(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(req.params.id)}/replyAll`,
      {
        message: {
          body: {
            contentType: "HTML",
            content: htmlContent,
          },
        },
      },
      { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }
    );

    res.json({ ok: true });
  } catch (err: any) {
    console.error("[mailbox/reply-all]", err.response?.data || err.message);
    res.status(500).json({ error: "Failed to send reply-all" });
  }
});

export default router;
