
// ── POST /api/assistant/learning/feedback ─────────────────────────────────
// Track user explicit feedback about sender importance
assistantRouter.post('/learning/feedback', (req: Request, res: Response) => {
  try {
    const senderEmail = String(req.body?.senderEmail || '').trim().toLowerCase()
    const feedbackType = String(req.body?.feedbackType || '').trim().toLowerCase()

    if (!senderEmail || !senderEmail.includes('@')) {
      return res.status(400).json({ error: 'Valid senderEmail is required' })
    }

    if (feedbackType !== 'high_priority' && feedbackType !== 'not_important') {
      return res.status(400).json({ error: 'feedbackType must be "high_priority" or "not_important"' })
    }

    const type = feedbackType === 'high_priority' ? 'high_priority' : 'not_important'
    recordHighPriorityFeedback(senderEmail)

    return res.json({
      ok: true,
      message: `Marked ${senderEmail} as ${feedbackType}`,
      confidence: getSenderConfidence(senderEmail),
    })
  } catch (err: any) {
    console.error('[assistant/learning/feedback]', err.message)
    return res.status(500).json({ error: err.message || 'Failed to record feedback' })
  }
})

// ── POST /api/assistant/learning/track-action ──────────────────────────────
// Track user actions: replies, follow-ups, scheduling, archiving
assistantRouter.post('/learning/track-action', (req: Request, res: Response) => {
  try {
    const senderEmail = String(req.body?.senderEmail || '').trim().toLowerCase()
    const actionType = String(req.body?.actionType || '').trim().toLowerCase()
    const senderName = String(req.body?.senderName || '').trim() || undefined
    const context = req.body?.context || {}

    if (!senderEmail || !senderEmail.includes('@')) {
      return res.status(400).json({ error: 'Valid senderEmail is required' })
    }

    const validActions = ['reply', 'follow_up', 'schedule', 'archive']
    if (!validActions.includes(actionType)) {
      return res.status(400).json({ error: `actionType must be one of: ${validActions.join(', ')}` })
    }

    // Track the action based on type
    if (actionType === 'reply') {
      recordEmailReply(senderEmail, senderName)
    } else if (actionType === 'follow_up') {
      const followUpTitle = String(context?.followUpTitle || '')
      recordFollowUpCreated(senderEmail, senderName, followUpTitle)
    } else if (actionType === 'schedule') {
      const eventTitle = String(context?.eventTitle || '')
      recordSchedulingAction(senderEmail, senderName, eventTitle)
    } else if (actionType === 'archive') {
      recordEmailArchive(senderEmail, senderName)
    }

    return res.json({
      ok: true,
      message: `Recorded ${actionType} action for ${senderEmail}`,
      confidence: getSenderConfidence(senderEmail),
    })
  } catch (err: any) {
    console.error('[assistant/learning/track-action]', err.message)
    return res.status(500).json({ error: err.message || 'Failed to track action' })
  }
})

// ── GET /api/assistant/learning/sender-confidence/:senderEmail ──────────────
// Get how much we know about this sender's priority
assistantRouter.get('/learning/sender-confidence/:senderEmail', (req: Request, res: Response) => {
  try {
    const senderEmail = String(req.params.senderEmail || '').trim().toLowerCase()

    if (!senderEmail || !senderEmail.includes('@')) {
      return res.status(400).json({ error: 'Valid senderEmail is required' })
    }

    const confidence = getSenderConfidence(senderEmail)
    const multiplier = getSenderPriorityMultiplier(senderEmail)

    const messages: Record<string, string> = {
      new: 'Learning from your behavior with this sender.',
      learning: 'Starting to recognize patterns from this sender.',
      known: 'Well-understood sender based on your behavior.',
    }

    return res.json({
      senderEmail,
      confidence,
      message: messages[confidence],
      multiplier: Math.round(multiplier * 100) / 100,
      multiplierPercentage: Math.round((multiplier - 1) * 100),
    })
  } catch (err: any) {
    console.error('[assistant/learning/sender-confidence]', err.message)
    return res.status(500).json({ error: err.message || 'Failed to get sender confidence' })
  }
})
