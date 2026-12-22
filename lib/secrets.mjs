// High-confidence credential shapes only. This catches slips. It is not a
// guarantee that a text holds no secret. Every repetition that could start at
// many places is bounded, so a hostile text cannot make a pattern slow.
const shapes = [
  ['private key', /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]*?-----END [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----|[\s\S]*)/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/],
  ['API key', /\bsk-(?:[\w-]{0,60}-)?(?=[A-Za-z_]{0,60}\d)\w{16,}[\w-]*/],
  ['payment key', /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/],
  ['access token', /\b(?:glpat-[\w-]{20,}|npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{30,}|GOCSPX-[\w-]{20,}|ya29\.[\w-]{20,}|sbp_[a-f0-9]{40,}|sb_secret_[\w-]{20,}|SG\.[\w-]{16,64}\.[\w-]{16,}|dop_v1_[a-f0-9]{64}|whsec_[\w+/=]{20,})/],
  ['AWS key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}/],
  ['Slack token', /\b(?:xox[abprs]-|xapp-|hooks\.slack\.com\/services\/)[A-Za-z0-9/-]{10,}/],
  ['JSON web token', /(?<![\w-])eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/],
  ['password in a URL', /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,20}:\/\/[^\s:/@]*:(?![$<{*])[^\s/]{1,200}@/i]
]
export const findSecret = text => shapes.find(([, shape]) => shape.test(text))?.[0]
export const redact = text => shapes.reduce((clean, [name, shape]) =>
  clean.replace(new RegExp(shape.source, shape.flags + 'g'), '[removed: ' + name + ']'), text)
