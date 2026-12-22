// High-confidence credential shapes only. This catches slips. It is not a
// guarantee that a text holds no secret. Every repetition that could start at
// many places is bounded, so a hostile text cannot make a pattern slow.
const shapes = [
  ['private key', /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]*?-----END [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----|[\s\S]*)/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/],
  ['API key', /\bsk-(?:[\w-]{0,60}-)?(?=[A-Za-z_]{0,60}\d)\w{16,}[\w-]*/],
  ['payment key', /\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/],
  ['access token', /\b(?:glpat-[\w-]{20,}|npm_[A-Za-z0-9]{36}|hf_[A-Za-z0-9]{30,}|GOCSPX-[\w-]{20,}|ya29\.[\w-]{20,}|sbp_[a-f0-9]{40,}|sb_secret_[\w-]{20,}|SG\.[\w-]{16,64}\.[\w-]{16,}|dop_v1_[a-f0-9]{64}|whsec_[\w+/=]{20,})/],
  ['access token', /\b(?:EAA[A-Za-z0-9]{50,}|shp(?:at|ss|ca|pa)_[a-f0-9]{32}|ntn_[A-Za-z0-9]{40,}|gsk_[A-Za-z0-9]{40,}|figd_[\w-]{30,}|\d{8,10}:AA[\w-]{33}(?![\w-]))/],
  ['password', /\bAuthorization["']?[ \t]{0,3}:[ \t]{0,3}["']?Basic[ \t]{1,5}[\w+/=]{8,2000}/i],
  ['AWS key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}/],
  ['Slack token', /\b(?:xox[abprs]-|xapp-|hooks\.slack\.com\/services\/)[A-Za-z0-9/-]{10,}/],
  ['JSON web token', /(?<![\w-])eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/],
  // A named value without spaces that mixes letters and digits. Variables,
  // placeholders, addresses and paths are not the secret itself.
  ['password or key', /(?<![a-z])(?:(?:pg|my|db)?password|passwd|passphrase|pwd|senha|(?:client[_ -]?)?secret|(?:api|access|secret|private|auth|account|shared[_ -]?access)[_ -]?key|(?:access|auth|api|refresh|bot)[_ -]?token)(?: d[aeo]s? \p{L}{1,20})?["']?(?:[ \t]{0,3}[:=]|[ \t]{1,3}(?:é|eh|is)(?=[ \t]))[ \t]{0,3}["']?(?![$<{*[%~./(]|https?:|(?:process|os|env|import)\b)(?=[^\s"']{0,60}\d)(?=[^\s"']{0,60}[a-z])[^\s"',;]{8,200}/iu],
  // Letters alone, when capitals in the middle set them apart from a plain word.
  // Only after : or =, because in a sentence they are usually the name of a product.
  ['password', /(?<![A-Za-z])(?:[Pp]assword|PASSWORD|[Pp]asswd|[Ss]enha|SENHA)["']?[ \t]{0,3}[:=][ \t]{0,3}["']?(?=[A-Za-z]{0,60}[a-z][A-Z])[A-Za-z]{8,200}(?![\w.(])/],
  ['password', /(?<![a-z])(?:password|passwd|senha)=["']?[a-z]{12,200}(?![\w.(])/i],
  // Digits alone, or with a sign that plain text does not put inside a word.
  ['password', /(?<![a-z])(?:password|passwd|pwd|senha)["']?[ \t]{0,3}[:=][ \t]{0,3}["']?(?:\d{6,20}(?![\w/.-])|(?![$<{*[%~./(]|https?:)(?=[^\s"']{0,60}[a-z])(?=[^\s"']{1,60}[!#%&*+$][^\s"'])[^\s"',;]{8,200})/i],
  ['password', /(?<![a-z])(?:password|passwd|senha)[ \t]{1,3}(?=\S{0,60}[a-z])(?=\S{0,60}\d)(?=\S{1,60}[!@$%&*])(?!\S{1,60}@\S{1,60}\.[a-z]{2})[^\s"',;]{8,200}/i],
  ['bearer token', /\bBearer[ \t]{1,20}(?=[\w.~+/-]{0,60}\d)[\w.~+/-]{20,2000}/i],
  ['password in a URL', /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{0,20}:\/\/[^\s:/@]*:(?![$<{*])[^\s/]{1,200}@/i]
]
export const findSecret = text => shapes.find(([, shape]) => shape.test(text))?.[0]
export const secretIn = record => findSecret(Object.values(record).filter(value => typeof value === 'string').join('\n'))
export const redact = text => shapes.reduce((clean, [name, shape]) =>
  clean.replace(new RegExp(shape.source, shape.flags + 'g'), '[removed: ' + name + ']'), text)
