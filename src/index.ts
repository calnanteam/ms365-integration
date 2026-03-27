import 'dotenv/config'
import express from 'express'
import session from 'express-session'
import mailboxRouter from './routes/mailbox'
import { schedulePollJob } from './jobs/ingest'
import { prisma } from './lib/prisma'

const app = express()
app.use(express.json())

app.use(session({
  secret: process.env.SESSION_SECRET ?? 'change-me-in-production',
  resave: false,
  saveUninitialized: false,
  cookie: { secure: process.env.NODE_ENV === 'production', httpOnly: true },
}))

// Declare session fields
declare module 'express-session' {
  interface SessionData {
    oauthState?: string
    oauthVerifier?: string
  }
}

// Routes
app.use('/api/mailbox', mailboxRouter)

// Kill switch
app.get('/api/admin/status', (_req, res) => {
  res.json({ readOnly: process.env.INTAKE_READ_ONLY === 'true' })
})

// Start
const PORT = process.env.PORT ?? 3000
app.listen(PORT, async () => {
  console.log(`OpenClaw MS365 server running on port ${PORT}`)

  // Resume polling for any active mailboxes
  const active = await prisma.mailboxConnection.findMany({
    where: { isActive: true, tokenStatus: 'ACTIVE' },
    select: { id: true, emailAddress: true },
  })
  for (const conn of active) {
    await schedulePollJob(conn.id)
    console.log(`Polling scheduled for ${conn.emailAddress}`)
  }
})
