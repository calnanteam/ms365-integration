export type CapabilityName =
  | 'CREATE_RULE'
  | 'CREATE_FOLDER'
  | 'CREATE_FOLLOW_UP'
  | 'PREPARE_DRAFT'
  | 'UPDATE_PRIORITY'

export interface CapabilityDefinition {
  name: CapabilityName
  description: string
  inputSchema: Record<string, string>
  constraints: string[]
  idempotent: boolean
}
