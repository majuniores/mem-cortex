// High-confidence credential shapes only. This catches slips. It is not a
// guarantee that a text holds no secret.
const shapes = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/],
  ['API key', /\bsk-(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{20,}/],
  ['AWS key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ['JSON web token', /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/],
  ['password in a URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s:/@]+@/i]
]
export const findSecret = text => shapes.find(([, shape]) => shape.test(text))?.[0]
export const redact = text => shapes.reduce((clean, [name, shape]) =>
  clean.replace(new RegExp(shape.source, shape.flags + 'g'), '[removed: ' + name + ']'), text)
