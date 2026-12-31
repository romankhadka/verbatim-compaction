import { describe, expect, it } from 'vitest';
import { compact, HIDDEN, redactText, type Message } from '../src/index.js';

/** Made-up values, joined here so that no secret scanner takes them for real keys. */
const FILL = 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
const KEYS = [
  `sk-ant-api03-${FILL}`, `sk-or-v1-${FILL}`, `sk-${FILL}`, `pplx-${FILL}`, `sk_live_${FILL}`, `whsec_${FILL}`,
  `ghp_${FILL}`, `github_pat_${FILL}`, `glpat-${FILL}`, `xoxb-123-${FILL}`, `AKIA${'ABCD1234'.repeat(2)}`,
  `AIza${FILL}`, `npm_${FILL}`, `sb_secret_${FILL}`, `hf_${FILL}`, `lin_api_${FILL}`, `SG.${FILL}.${FILL}`, `eyJ${FILL}.${FILL}.${FILL}`,
];

describe('redactText', () => {
  it.each(KEYS)('hides the known format %s', (key) => {
    expect(redactText(`use ${key} now`)).toBe(`use ${HIDDEN} now`);
  });

  it.each([
    ['DB_PASSWORD=hunter2 rails s', 'DB_PASSWORD=[hidden] rails s'],
    ['DB_PASS=hunter2', 'DB_PASS=[hidden]'],
    ["export MY_TOKEN='a b c'; ls", 'export MY_TOKEN=[hidden]; ls'],
    ['{"password": "a\\"b", "user": "ann"}', '{"password": [hidden], "user": "ann"}'],
    ['-d "{\\"api_key\\":\\"hunter2\\"}"', '-d "{\\"api_key\\":[hidden]"}"'],
    ['SECRET_KEY_BASE: abc123', 'SECRET_KEY_BASE: [hidden]'],
    ['https://x.test/?access_token=abc&page=2', 'https://x.test/?access_token=[hidden]&page=2'],
    ['login --password hunter2 --force', 'login --password [hidden] --force'],
    ['curl -u ann:hunter2 https://x.test', 'curl -u ann:[hidden] https://x.test'],
    ['psql postgres://ann:hunter2@db.test/app', 'psql postgres://ann:[hidden]@db.test/app'],
    ['-H "Authorization: Basic YW5uOmh1bnRlcjI="', '-H "Authorization: Basic [hidden]"'],
    ['-H "Cookie: sid=abc; other=def"', '-H "Cookie: [hidden]"'],
    [`https://hooks.slack.com/services/T0/B0/${FILL}`, 'https://hooks.slack.com/services/[hidden]'],
  ])('hides the value in %s', (text, expected) => {
    expect(redactText(text)).toBe(expected);
  });

  it('hides a private key, also when its end is missing', () => {
    const begin = `-----BEGIN RSA ${'PRIVATE'} KEY-----`;
    const end = begin.replace('BEGIN', 'END');
    expect(redactText(`a\n${begin}\nMIIabc+/=\n${end}\nb`)).toBe(`a\n${HIDDEN}\nb`);
    expect(redactText(`a\n${begin}\nMIIabc+/=`)).toBe(`a\n${HIDDEN}`);
  });

  it.each([
    'fix the login bug in src/auth/session.ts, then run npm test',
    'model pplx-decider-v1.3 answered; the task-list-item-with-a-long-name stays',
    'git show 36d64e6a87047b524d610a5b64f0c5fbd496f705',
    'the tests passed: 36 of 36, and the bypass works',
    'https://example.test:8080/path?page=2',
  ])('leaves ordinary text alone: %s', (text) => {
    expect(redactText(text)).toBe(text);
  });

  it('stays fast on long text that almost matches', () => {
    const started = Date.now();
    for (const piece of ['a.', 'eyJ-', 'token', '-----BEGIN PRIVATE KEY-----!', 'a://b:', ' --a', '\\"', 'password "']) {
      redactText(piece.repeat(200_000 / piece.length));
    }
    expect(Date.now() - started).toBeLessThan(3000);
  });
});

describe('compact', () => {
  it('sends no secret and changes no kept message', async () => {
    const key = `ghp_${FILL}`;
    const use = (id: string, input: Record<string, unknown>): Message => ({
      role: 'assistant', text: `calling with ${key}`, toolUses: [{ tool_use_id: id, tool: 'Bash', input, text: key }],
    });
    const done = (id: string): Message => ({
      role: 'user', text: '', toolUses: [], toolResults: [{ tool_use_id: id, text: key }],
    });
    const circular: Record<string, unknown> = { command: `echo ${key}` };
    circular.self = circular;
    const messages: Message[] = [
      { role: 'user', text: `my key is ${key}`, toolUses: [] },
      use('a', { command: `${'x'.repeat(990)} ${key}`, nested: [{ password: 'hunter2' }] }), done('a'),
      use('b', circular), done('b'),
      { role: 'user', text: `go on, DB_PASSWORD=hunter2`, toolUses: [] },
    ];
    const before = structuredClone(messages);
    for (const maxStateTokens of [25_000, 600]) {
      const sent: string[] = [];
      const { messages: kept } = await compact(
        messages,
        {
          ask: async (state, questions) => {
            sent.push(JSON.stringify({ state, questions }));
            return { answers: Object.fromEntries(Object.keys(questions).map((name) => [name, { type: 'noul', noul: 1 }])) };
          },
        },
        { preserveRecentMessages: 1, goal: `finish with ${key}`, maxStateTokens },
      );
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain(HIDDEN);
      expect(sent[0]).not.toMatch(/ghp_|hunter2/);
      expect(kept).toEqual(before);
    }
  });
});
