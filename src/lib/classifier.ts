import { EmailCategory } from './brain'

interface ClassifyInput {
  subject?: string
  from?: string   // display name or email
  fromEmail?: string
  preview?: string
}

// Keywords that strongly indicate a category
const INVESTOR_SUBJECT_KEYWORDS = [
  'invest', 'fund', 'capital', 'return', 'roi', 'distribution', 'lp',
  'limited partner', 'opportunity', 'portfolio', 'placement', 'equity',
  'core fund', 'raise', 'offering', 'subscription', 'accredited',
]

const INVESTOR_DOMAIN_KEYWORDS = [
  'capital', 'invest', 'fund', 'asset', 'wealth', 'equity', 'reit',
  'holdings', 'partners', 'ventures', 'family office',
]

const TENANT_SUBJECT_KEYWORDS = [
  'maintenance', 'repair', 'unit', 'lease', 'rent', 'noise', 'neighbor',
  'neighbour', 'parking', 'heat', 'hot water', 'hvac', 'fridge', 'stove',
  'oven', 'appliance', 'move in', 'move out', 'moveout', 'movein',
  'inspection', 'renewal', 'notice', 'vacancy', 'vacant', 'tenant',
  'suite', 'laundry', 'damage', 'deposit', 'utility', 'utilities',
]

const INTERNAL_KEYWORDS = [
  'property management', 'pm ', 'acquisition', 'due diligence', 'underwriting',
  'close', 'closing', 'lender', 'mortgage', 'broker deal', 'noi',
  'cap rate', 'pro forma', 'variance', 'accounting', 'reconciliation',
  'team', 'staff', 'employee', 'contractor', 'trades', 'vendor',
]

// Known internal email domains (expand as needed)
const INTERNAL_DOMAINS = ['calnanrealestate', 'calnangroup', 'openclaw']

function domainOf(email: string): string {
  const match = email.toLowerCase().match(/@([\w.-]+)/)
  return match ? match[1] : ''
}

function containsAny(text: string, keywords: string[]): boolean {
  const lower = text.toLowerCase()
  return keywords.some(k => lower.includes(k))
}

export function classifyEmail(input: ClassifyInput): EmailCategory {
  const subject = (input.subject ?? '').toLowerCase()
  const from    = (input.from ?? '').toLowerCase()
  const email   = (input.fromEmail ?? input.from ?? '').toLowerCase()
  const preview = (input.preview ?? '').toLowerCase()
  const domain  = domainOf(email)
  const allText = `${subject} ${from} ${preview}`

  // ── Internal first (team emails override other signals) ─────────────────
  if (INTERNAL_DOMAINS.some(d => domain.includes(d))) return 'internal'
  if (containsAny(allText, INTERNAL_KEYWORDS)) return 'internal'

  // ── Tenant ────────────────────────────────────────────────────────────────
  if (containsAny(subject, TENANT_SUBJECT_KEYWORDS)) return 'tenant'
  if (containsAny(preview, TENANT_SUBJECT_KEYWORDS)) return 'tenant'

  // ── Investor ─────────────────────────────────────────────────────────────
  if (containsAny(subject, INVESTOR_SUBJECT_KEYWORDS)) return 'investor'
  if (containsAny(subject, INVESTOR_DOMAIN_KEYWORDS)) return 'investor'
  if (INVESTOR_DOMAIN_KEYWORDS.some(k => domain.includes(k))) return 'investor'
  if (containsAny(preview, INVESTOR_SUBJECT_KEYWORDS)) return 'investor'

  return 'other'
}
