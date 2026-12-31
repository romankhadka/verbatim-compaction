import type { Message } from './types.js';

export const HIDDEN = '[hidden]';

const SECRET_NAME =
  'passwords?|passwd|pwd|passphrase|passcode|(?<![a-z])pass(?![a-z])|secret|token|credential|api[_-]?key|access[_-]?key|private[_-]?key|encryption[_-]?key|signing[_-]?key';

/** Formats that are secret wherever they appear. */
const KEY_FORMATS = new RegExp(
  `(?<![A-Za-z0-9])(?:${[
    'sk-[\\w-]{20,}', // Anthropic, OpenAI, OpenRouter, OpenCode
    '[srp]k_(?:live|test)_\\w{10,}', // Stripe
    'whsec_[\\w+/=]{16,}',
    'pplx-[A-Za-z0-9]{20,}',
    'gh[a-z]_[A-Za-z0-9]{20,}',
    'github_pat_\\w{20,}',
    'glpat-[\\w-]{20,}',
    'xox[a-z]-[\\w-]{10,}',
    'xapp-[\\w-]{10,}',
    '(?:AKIA|ASIA)[A-Z0-9]{16}',
    'AIza[\\w-]{30,}',
    'ya29\\.[\\w-]{20,}',
    'GOCSPX-[\\w-]{20,}',
    'npm_[A-Za-z0-9]{30,}',
    'sb_secret_[\\w-]{16,}', // Supabase
    'hf_[A-Za-z0-9]{20,}',
    'lin_api_\\w{20,}',
    'shp[a-z]{2}_\\w{20,}',
    'SG\\.[\\w-]{16,100}\\.[\\w-]{16,}',
    'eyJ[\\w-]{8,4000}\\.[\\w-]{8,4000}\\.[\\w-]*', // JWT
  ].join('|')})`,
  'g',
);

/** `"…"`, `'…'`, the same with escaped quotes, or everything up to a space. */
const VALUE = `(?:\\\\{1,3}["'][^"'\\n]+|"(?:\\\\.|[^"\\\\\\n])+"?|'(?:\\\\.|[^'\\\\\\n])+'?|[^\\s"'\`&]+)`;

const RULES: readonly (readonly [RegExp, string])[] = [
  [
    /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----(?:[\s\S]{0,10000}?-----END [A-Z ]{0,40}PRIVATE KEY-----|[\w+/=\s\\]*)/g,
    HIDDEN,
  ],
  [KEY_FORMATS, HIDDEN],
  [/(hooks\.slack\.com\/(?:services|workflows|triggers)\/)[\w/-]+/g, `$1${HIDDEN}`],
  [/(authorization\\{0,3}["']?\s{0,5}[:=]\s{0,5}\\{0,3}["']?(?:(?:bearer|basic|token)\s{1,5})?)[\w.~+/=-]{6,}/gi, `$1${HIDDEN}`],
  [/(\bbearer\s{1,5})[\w.~+/=-]{16,}/gi, `$1${HIDDEN}`],
  [/(\b(?:set-)?cookie\s{0,5}:\s{0,5})[^\n"']+/gi, `$1${HIDDEN}`],
  // scheme://user:password@host
  [/(\b[a-z][a-z0-9+.-]{0,20}:\/\/[^\s:/@"']{0,200}:)[^\s/@"']{1,500}(?=@)/gi, `$1${HIDDEN}`],
  // curl -u user:password
  [/(\s(?:-u|--user)[\s=]{1,5}["']?[^\s:"']{1,100}:)[^\s"']+/g, `$1${HIDDEN}`],
  // --password value
  [new RegExp(`(\\s--?[\\w-]{0,40}(?:${SECRET_NAME})[\\w-]{0,30}\\s{1,5})(?!-)${VALUE}`, 'gi'), `$1${HIDDEN}`],
  // NAME_TOKEN=value, "password": "value"
  [
    new RegExp(`((?:${SECRET_NAME})[\\w-]{0,30}\\\\{0,3}["']?\\s{0,5}(?:=>|:=|[:=])\\s{0,5})${VALUE}`, 'gi'),
    `$1${HIDDEN}`,
  ],
];

const SECRET_FIELD = new RegExp(SECRET_NAME, 'i');

/** Replaces the secrets that have a known format or a telling name. */
export function redactText(text: string): string {
  return RULES.reduce((current, [pattern, replacement]) => current.replace(pattern, replacement), text);
}

function redactInput(input: Record<string, unknown>): Record<string, unknown> {
  try {
    return JSON.parse(
      JSON.stringify(input, (key, value: unknown) => {
        if (typeof value !== 'string') return value;
        return SECRET_FIELD.test(key) ? HIDDEN : redactText(value);
      }),
    ) as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * Copies of the messages that are safe to send: only what the decider state
 * uses is redacted (texts and tool inputs; it never holds tool outputs). The
 * originals stay as they are, so the session keeps every word.
 */
export function redactMessages(messages: readonly Message[]): Message[] {
  return messages.map((message) => ({
    ...message,
    text: redactText(message.text),
    toolUses: message.toolUses.map((tool) => ({ ...tool, input: redactInput(tool.input) })),
  }));
}
