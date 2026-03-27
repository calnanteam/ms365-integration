/**
 * Capability Executor
 *
 * This is the ONLY layer where capabilities are executed.
 *
 * Rules:
 * - Must map to existing system logic only
 * - Must not introduce new behavior
 * - Must return normalized output
 * - Must remain deterministic
 */
import { createFollowUp } from '../followUps'
import { getOrCreateInboxChildFolder } from '../msgraph/folders'
import { getOrCreateInboxRule } from '../msgraph/rules'
import { setPriorityOverride } from '../priorityStore'
import { CapabilityRegistry } from './registry'
import { CapabilityName } from './types'

type ExecuteContext = {
  accessToken: string
  userConfirmed?: boolean
  prepareDraft?: (payload: any) => Promise<any> | any
}

function validateRequiredFields(capability: CapabilityName, payload: any): void {
  const schemaKeys = Object.keys(CapabilityRegistry[capability].inputSchema)
  for (const key of schemaKeys) {
    if (CapabilityRegistry[capability].inputSchema[key].includes('(optional)')) continue
    const value = payload?.[key]
    if (value === undefined || value === null || value === '') {
      throw new Error(`Missing required field: ${key}`)
    }
  }
}

function validateConstraints(capability: CapabilityName, payload: any, context: ExecuteContext): void {
  if (capability === 'CREATE_RULE') {
    if (!context.userConfirmed) {
      throw new Error('CREATE_RULE requires explicit user confirmation')
    }

    const hasSubject = Array.isArray(payload?.subjectContains) && payload.subjectContains.some((v: unknown) => String(v || '').trim())
    const hasSender = Array.isArray(payload?.senderContains) && payload.senderContains.some((v: unknown) => String(v || '').trim())
    const hasFrom = Array.isArray(payload?.fromAddresses) && payload.fromAddresses.some((v: unknown) => String(v || '').trim())
    if (!hasSubject && !hasSender && !hasFrom) {
      throw new Error('CREATE_RULE requires at least one non-empty condition array')
    }
  }

  if (capability === 'PREPARE_DRAFT') {
    const intent = String(payload?.intent || '').trim()
    if (intent !== 'reply' && intent !== 'follow-up') {
      throw new Error('intent must be "reply" or "follow-up"')
    }
    if (payload?.autoSend === true) {
      throw new Error('PREPARE_DRAFT must not auto-send')
    }
  }

  if (capability === 'UPDATE_PRIORITY') {
    const score = Number(payload?.priorityScore)
    if (!Number.isFinite(score) || score < 1 || score > 5) {
      throw new Error('priorityScore must be in range 1-5')
    }
  }
}

export async function executeCapability(
  capability: CapabilityName,
  payload: any,
  context: { accessToken: string }
) {
  const execContext = context as ExecuteContext

  try {
    validateRequiredFields(capability, payload)
    validateConstraints(capability, payload, execContext)

    switch (capability) {
      case 'CREATE_RULE': {
        const folderResult = await getOrCreateInboxChildFolder(execContext.accessToken, String(payload.moveToFolder || ''))
        if (folderResult.error) {
          throw new Error(`Failed to create folder: ${folderResult.error.message}`)
        }

        const result = await getOrCreateInboxRule(execContext.accessToken, folderResult.folder.id, {
          subjectContains: Array.isArray(payload.subjectContains) ? payload.subjectContains : undefined,
          senderContains: Array.isArray(payload.senderContains) ? payload.senderContains : undefined,
          fromAddresses: Array.isArray(payload.fromAddresses) ? payload.fromAddresses : undefined,
        })
        return {
          success: true,
          capability,
          result,
        }
      }

      case 'CREATE_FOLDER': {
        const result = await getOrCreateInboxChildFolder(execContext.accessToken, String(payload.folderName))
        return {
          success: true,
          capability,
          result,
        }
      }

      case 'CREATE_FOLLOW_UP': {
        const result = createFollowUp({
          sourceEmailId: payload.threadId,
          sourceThreadId: payload.threadId,
          conversationId: payload.threadId,
          dueAt: payload.dueDate,
          followUpIfNoReply: Boolean(payload.conditionalOnReply),
        })
        return {
          success: true,
          capability,
          result,
        }
      }

      case 'PREPARE_DRAFT': {
        if (!execContext.prepareDraft) {
          throw new Error('PREPARE_DRAFT is mapped to existing draft generation flow and must be provided by caller context')
        }
        const result = await execContext.prepareDraft(payload)
        return {
          success: true,
          capability,
          result,
        }
      }

      case 'UPDATE_PRIORITY': {
        const result = setPriorityOverride(String(payload.threadId), Number(payload.priorityScore))
        return {
          success: true,
          capability,
          result,
        }
      }

      default:
        throw new Error('Unknown capability')
    }
  } catch (err: any) {
    return {
      success: false,
      capability,
      error: err?.message || 'Unknown error',
    }
  }
}
