import { CapabilityDefinition, CapabilityName } from './types'

export const CapabilityRegistry: Record<CapabilityName, CapabilityDefinition> = {
  CREATE_RULE: {
    name: 'CREATE_RULE',
    description: 'Create inbox rule with deterministic conditions (subject/sender/from -> folder)',
    inputSchema: {
      moveToFolder: 'string',
      subjectContains: 'string[] (optional)',
      senderContains: 'string[] (optional)',
      fromAddresses: 'string[] (optional)',
    },
    constraints: [
      'must be confirmed by user (current stage)',
      'must be idempotent',
      'at least one condition array must be non-empty',
    ],
    idempotent: true,
  },
  CREATE_FOLDER: {
    name: 'CREATE_FOLDER',
    description: 'Create folder under Inbox',
    inputSchema: {
      folderName: 'string',
    },
    constraints: [
      'must be under Inbox',
      'must be idempotent',
    ],
    idempotent: true,
  },
  CREATE_FOLLOW_UP: {
    name: 'CREATE_FOLLOW_UP',
    description: 'Create follow-up on thread',
    inputSchema: {
      threadId: 'string',
      dueDate: 'string',
      conditionalOnReply: 'boolean',
    },
    constraints: [
      'thread must exist',
    ],
    idempotent: false,
  },
  PREPARE_DRAFT: {
    name: 'PREPARE_DRAFT',
    description: 'Generate draft reply or follow-up',
    inputSchema: {
      threadId: 'string',
      intent: '"reply" | "follow-up"',
    },
    constraints: [
      'must not auto-send',
    ],
    idempotent: true,
  },
  UPDATE_PRIORITY: {
    name: 'UPDATE_PRIORITY',
    description: 'Update priority score',
    inputSchema: {
      threadId: 'string',
      priorityScore: 'number',
    },
    constraints: [
      'range 1-5',
    ],
    idempotent: true,
  },
}

export function listCapabilities() {
  return Object.values(CapabilityRegistry)
}
