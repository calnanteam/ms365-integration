import { readFileSync } from 'fs'
import { join } from 'path'

// Brain root is at project root /brain/
const BRAIN_ROOT = join(__dirname, '../../brain')

function loadFile(relativePath: string): string {
  try {
    return readFileSync(join(BRAIN_ROOT, relativePath), 'utf8')
  } catch {
    return `[Brain file not found: ${relativePath}]`
  }
}

export type EmailCategory = 'investor' | 'tenant' | 'internal' | 'other'

export interface BrainContext {
  category: EmailCategory
  style: string
  rules: string
  facts: string
  playbook: string
}

const PLAYBOOK_MAP: Record<EmailCategory, string> = {
  investor: 'playbooks/investor.md',
  tenant:   'playbooks/tenant.md',
  internal: 'playbooks/internal.md',
  other:    'playbooks/investor.md', // default to investor-level professionalism
}

export function loadBrainContext(category: EmailCategory): BrainContext {
  return {
    category,
    style:    loadFile('matt-style.md'),
    rules:    loadFile('email-rules.md'),
    facts:    loadFile('company-facts.md'),
    playbook: loadFile(PLAYBOOK_MAP[category]),
  }
}
