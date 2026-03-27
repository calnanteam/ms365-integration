const PATTERNS: { pattern: RegExp; label: string }[] = [
  { pattern: /\b\d{3}[-\s]?\d{3}[-\s]?\d{3}\b/g,             label: '[REDACTED-SIN]' },
  { pattern: /\b\d{4}[-\s]?\d{4}[-\s]?\d{4}[-\s]?\d{4}\b/g,  label: '[REDACTED-CARD]' },
  { pattern: /\b\d{9,12}\b(?=.*?(?:account|acct))/gi,         label: '[REDACTED-ACCOUNT]' },
  { pattern: /\b\d{9}\b(?=.*?(?:routing|transit))/gi,         label: '[REDACTED-ROUTING]' },
]

export function redactSensitive(text: string): { redacted: string; hadSensitiveContent: boolean } {
  let redacted = text
  let hadSensitiveContent = false
  for (const { pattern, label } of PATTERNS) {
    if (pattern.test(redacted)) {
      hadSensitiveContent = true
      redacted = redacted.replace(pattern, label)
    }
    pattern.lastIndex = 0
  }
  return { redacted, hadSensitiveContent }
}
