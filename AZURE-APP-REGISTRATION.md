# Azure App Registration — Step-by-Step Guide
## OpenClaw Communications System / Microsoft Graph Integration

_Last updated: 2026-03-21_
_Audience: Non-identity-expert operator_

---

## 1. Purpose

You are registering an application in Microsoft Entra ID (formerly Azure Active Directory) so that OpenClaw can connect to matt@calnan.co via Microsoft Graph and:

- Read incoming mail
- Read conversation/thread context
- Create draft replies
- Send only approved messages (never automatically)

This is a delegated OAuth 2.0 flow — meaning OpenClaw acts on behalf of Matt, after Matt has explicitly signed in and authorized it. The app will never act on its own.

---

## 2. What You Need Before Starting

- [ ] A Microsoft account with access to the Azure Portal for the calnan.co Microsoft 365 tenant
  - This should be a Global Administrator or Application Administrator account
  - If you're not sure who has this, check with whoever manages your Microsoft 365 / IT setup
- [ ] The URL where OpenClaw will eventually be hosted (for production redirect URI)
  - If you don't have it yet, you can set localhost for now and add production later
- [ ] About 15 minutes

**Go to:** [https://portal.azure.com](https://portal.azure.com)
Sign in with your admin account.

---

## 3. Exact Azure Portal Steps

---

### Step 1 — Open App Registrations

1. In the top search bar, type: **App registrations**
2. Click **App registrations** (under Services)
3. Click **+ New registration** (top left)

---

### Step 2 — Name the App

In the **Name** field, enter:

```
OpenClaw Communications
```

> Recommendation: Use a name that's clear and specific. If you ever add more apps to your Entra tenant, you'll want to know what this one is at a glance. "OpenClaw Communications" is clean and identifiable.

---

### Step 3 — Choose Account Type (Supported Account Types)

Select:

> ✅ **Accounts in this organizational directory only (calnan.co only — Single tenant)**

**Why single-tenant:**
This app connects to your organization's mailboxes only. There is no reason to allow sign-ins from other organizations or personal Microsoft accounts. Single-tenant is more secure and simpler to manage.

Do **not** select:
- ❌ Accounts in any organizational directory (Multitenant)
- ❌ Accounts in any organizational directory and personal Microsoft accounts
- ❌ Personal Microsoft accounts only

---

### Step 4 — Set the Redirect URI

Under **Redirect URI:**

- Platform dropdown: select **Web**
- URI field: enter your redirect URI

**For local development:**
```
http://localhost:3000/api/mailbox/connect/microsoft/callback
```

**For production** (add this when you have a domain):
```
https://your-openclaw-host.com/api/mailbox/connect/microsoft/callback
```

> You can add both now, or add production later. We'll add the second one in a moment.

Click **Register**.

---

### Step 5 — Copy Your Client ID and Tenant ID

You are now on the app's Overview page.

Copy and save these two values:

| Value | Where to find it | Field name in Azure |
|-------|-----------------|---------------------|
| **Client ID** | Overview page | Application (client) ID |
| **Tenant ID** | Overview page | Directory (tenant) ID |

> Copy them somewhere safe right now. You'll need to send them back after this is complete.

---

### Step 6 — Add Additional Redirect URIs (If Needed)

If you want to add both localhost and production:

1. In the left sidebar, click **Authentication**
2. Under **Web → Redirect URIs**, click **Add URI**
3. Add any additional URIs
4. Click **Save**

---

### Step 7 — Add Microsoft Graph API Permissions

1. In the left sidebar, click **API permissions**
2. Click **+ Add a permission**
3. Click **Microsoft Graph**
4. Click **Delegated permissions** (not Application permissions)
5. Search for and select each of the following permissions:

| Permission | Search term | Why |
|------------|-------------|-----|
| `Mail.Read` | Mail.Read | Read incoming messages |
| `Mail.ReadWrite` | Mail.ReadWrite | Create and manage drafts |
| `Mail.Send` | Mail.Send | Send approved messages |

6. After selecting all three, click **Add permissions**
7. Click **Grant admin consent for calnan.co** if the button is available — then click **Yes**

> `openid`, `profile`, and `offline_access` do not need to be added manually here. They are standard OIDC scopes requested at runtime during the OAuth flow and are handled automatically.

**Do not add:**
- ❌ Any Application permissions
- ❌ Any `.All` permission variants (e.g. `Mail.ReadWrite.All`, `Mail.Send.All`)

---

### Step 8 — Create the Client Secret

1. In the left sidebar, click **Certificates & secrets**
2. Click **+ New client secret**
3. Description: `OpenClaw Production`
4. Expires: Select **24 months** (recommended — balance between security and maintenance)
5. Click **Add**

**⚠️ CRITICAL — Do this immediately:**
The secret value is shown **only once**. Copy it right now before you leave this page.

| Value | What it looks like |
|-------|-------------------|
| **Client Secret Value** | Long alphanumeric string — copy this |
| Client Secret ID | A GUID — you don't need this |

> If you navigate away without copying the secret value, you cannot retrieve it. You would need to delete it and create a new one.

---

### Step 9 — Verify Your Setup

Go back to **API permissions** and confirm you see exactly:

| Permission | Type | Status |
|------------|------|--------|
| Mail.Read | Delegated | ✅ Granted |
| Mail.ReadWrite | Delegated | ✅ Granted |
| Mail.Send | Delegated | ✅ Granted |

If any show a warning icon instead of a checkmark, click **Grant admin consent for calnan.co**.

---

## 4. API Permissions Summary

Add only these three manually in the portal:

| Scope | Type | Admin Consent | Purpose |
|-------|------|--------------|---------|
| `Mail.Read` | Delegated | Not required (may vary by tenant) | Read messages |
| `Mail.ReadWrite` | Delegated | Not required (may vary by tenant) | Create/edit drafts |
| `Mail.Send` | Delegated | Not required (may vary by tenant) | Send approved messages |

`openid`, `profile`, and `offline_access` are requested automatically at runtime — do not add them manually.

**Do not add:**
- ❌ Any Application permissions (act without a user — not appropriate here)
- ❌ `Mail.ReadBasic` (insufficient — won't return full message body)
- ❌ Any `.All` variants (`Mail.ReadWrite.All`, `Mail.Send.All`, etc.)

---

## 5. How to Create the Client Secret (Summary)

Already covered in Step 8 above. Key points:

- Location: **Certificates & secrets → Client secrets → + New client secret**
- Description: `OpenClaw Production`
- Expiry: 24 months
- **Copy the Value immediately — it's shown once only**
- Set a calendar reminder to rotate it before it expires in 24 months

---

## 6. Values to Send Back

Once complete, send me these four values securely:

| Value | Where You Found It |
|-------|--------------------|
| `client_id` | App Overview page → Application (client) ID |
| `tenant_id` | App Overview page → Directory (tenant) ID |
| `client_secret` | Certificates & secrets → Value (copied when created) |
| `redirect_uri` | The exact URI(s) you entered in Authentication |

> **How to send:** These are sensitive credentials. Don't paste them in a regular chat message or email. Use a secure notes app, a password manager share, or a private encrypted channel. Once received, they go into environment variables only — never into code or files in this workspace.

---

## 7. Common Mistakes to Avoid

| Mistake | Why It's a Problem | What to Do Instead |
|---------|-------------------|-------------------|
| Selecting "Application permissions" instead of "Delegated" | App permissions act without a user — no user consent, no audit trail, broader access | Always use Delegated for this use case |
| Choosing Multitenant account type | Allows any Microsoft organization to potentially use your app registration | Use Single-tenant (calnan.co only) |
| Closing the page before copying the client secret | Secret is shown once — gone forever | Copy it immediately; paste somewhere safe before clicking away |
| Putting the client secret in a file or repo | Credentials in code or files leak easily | Environment variables only |
| Adding too many permissions "just in case" | Broader scopes = larger attack surface | Only the three listed; add more later if specifically needed |
| Using a personal Microsoft account for the registration | Personal accounts don't have tenant admin rights over calnan.co | Use an admin account inside the calnan.co tenant |
| Not setting a secret expiry reminder | Expired secret = broken connection with no warning | Set calendar reminder for month 22 of 24 |
| Entering the wrong redirect URI | OAuth callback will fail — Entra will reject it | Must match exactly what your server uses, including http vs https and trailing slashes |

---

## 8. Recommended Next Step After Registration

Once you have the four values (client_id, tenant_id, client_secret, redirect_uri), send them securely.

**On receipt of credentials, I will:**
1. Set environment variables and implement the OAuth connection route
2. Implement server-side token exchange (authorization code → access + refresh tokens)
3. Encrypt and store the refresh token in the mailbox_connections table
4. Create the mailbox connection record with full status tracking
5. Test Graph mail access — verify matt@calnan.co messages are returned
6. Begin ingestion pipeline — normalize, classify, draft, present for approval

**Thread-aware ingestion requirement:**
The ingestion pipeline will store and use both:
- `externalMessageId` — the Microsoft Graph message ID (unique per message)
- `externalThreadId` — the Microsoft Graph `conversationId` (groups all messages in a thread)

These are indexed in the database and used throughout classification, drafting, and risk detection. No message is processed without its thread context — replies will always be aware of the full conversation.

The Azure work is a one-time setup. Everything after that is code.
