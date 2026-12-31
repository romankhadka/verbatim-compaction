import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compactSession,
  decisionLog,
  decisionLogLines,
  fallbackReason,
  getCredentials,
  resolveHookConfig,
  summarize,
  toSessionMessages,
  withPointer,
} from '../hooks/verbatim-compaction.ts';
import { OPENCODE, OPENCODE_GO, PERPLEXITY } from '../src/request.js';
import { applyDecisions, collectToolCalls, decideCall, type Message } from '../src/index.js';

type SessionMessage = Message & { handle?: string };

function message(role: Message['role'], text: string, extra: Partial<SessionMessage> = {}): SessionMessage {
  return { role, text, toolUses: [], ...extra };
}

function call(id: string, tool: string, input: Record<string, unknown>, text: string): SessionMessage {
  return message('assistant', '', {
    toolUses: [{ tool_use_id: id, tool, input, text }],
    handle: `h-${id}`,
  });
}

function result(id: string, text: string, isError = false): SessionMessage {
  return message('user', '', { toolResults: [{ tool_use_id: id, text, isError }], handle: `r-${id}` });
}

const fileA = 'export const a = 1;\n'.repeat(50);

function transcript(): SessionMessage[] {
  return [
    message('user', 'Fix the failing test.', { handle: 'h-0' }),
    call('tool-1', 'Read', { file_path: 'src/a.ts' }, fileA),
    result('tool-1', fileA),
    call('tool-2', 'Bash', { command: 'npm test' }, 'FAIL'),
    result('tool-2', 'FAIL b.test.ts: expected 2 to be 3', true),
    message('assistant', 'Fixing now.', { handle: 'h-5' }),
    message('user', 'go ahead', { handle: 'h-6' }),
  ];
}

function deciderFetch(answer: (name: string) => number, bodies: string[] = []) {
  return async (_url: string, init?: { body?: string }) => {
    bodies.push(init?.body ?? '');
    const { questions } = JSON.parse(init?.body ?? '{}') as { questions: Record<string, unknown> };
    const answers = Object.fromEntries(
      Object.keys(questions).map((key) => [key, { type: 'noul', noul: answer(key) }]),
    );
    return { status: 200, ok: true, text: JSON.stringify({ answers }) };
  };
}

describe('API key', () => {
  const host = (env: Record<string, string>, settings: Record<string, string> = {}) => ({
    env: { get: async (name: string) => env[name] },
    settings: { read: async () => ({ env: settings }) },
  });

  it('prefers the option, then Perplexity, then OpenRouter, then OpenCode', async () => {
    const all = { PERPLEXITY_API_KEY: 'p', OPENROUTER_API_KEY: 'r', OPENCODE_API_KEY: 'c' };
    const found = async (...args: Parameters<typeof getCredentials>) => {
      const credentials = await getCredentials(...args);
      return credentials && [credentials.apiKey, credentials.provider.name];
    };
    expect(await found(host(all), {})).toEqual(['p', 'Perplexity']);
    expect(await found(host({ ...all, PERPLEXITY_API_KEY: '' }), {})).toEqual(['r', 'OpenRouter']);
    expect(await found(host({ OPENCODE_API_KEY: 'c' }), {})).toEqual(['c', 'OpenCode Go']);
    expect(await found(host({ OPENCODE_API_KEY: 'c' }, { PERPLEXITY_API_KEY: 'p' }), {})).toEqual(['p', 'Perplexity']);
    expect(await found(host({}, { OPENCODE_API_KEY: 'c' }), {})).toEqual(['c', 'OpenCode Go']);
    expect(await found(host({}), {})).toBeUndefined();
    expect(await found(host(all), { apiKey: 'pplx-x' })).toEqual(['pplx-x', 'Perplexity']);
    expect(await found(host(all), { apiKey: 'sk-or-x' })).toEqual(['sk-or-x', 'OpenRouter']);
    expect(await found(host(all), { apiKey: 'sk-x' })).toEqual(['sk-x', 'OpenCode Go']);
  });
});

describe('OpenCode', () => {
  const key = { apiKey: 'c', provider: OPENCODE_GO };
  const config = resolveHookConfig({ preserveRecentMessages: 1 });
  const answer = deciderFetch(() => 0.1);
  const run = async (refuse: (url: string) => number | undefined) => {
    const urls: string[] = [];
    const done = compactSession(transcript(), config, key, async (url, init) => {
      urls.push(url);
      const status = refuse(url);
      return status ? { status, ok: false, text: 'refused' } : answer(url, init);
    });
    return { urls, error: await done.then(() => undefined, (e: Error) => e.message) };
  };

  it('uses the Go plan, and pay-as-you-go only when Go does not accept the key', async () => {
    expect(await run(() => undefined)).toEqual({ urls: [OPENCODE_GO.url], error: undefined });
    for (const status of [401, 403]) {
      expect(await run((url) => (url === OPENCODE_GO.url ? status : undefined))).toEqual({
        urls: [OPENCODE_GO.url, OPENCODE.url],
        error: undefined,
      });
    }
    const invalid = await run(() => 401);
    expect(invalid.error).toMatch(/^OpenCode request failed \(401\)/);
  });

  it('never spends the pay-as-you-go balance when the Go limit is used up', async () => {
    for (const status of [402, 429, 500]) {
      const { urls, error } = await run(() => status);
      expect(urls).toEqual([OPENCODE_GO.url]);
      expect(error).toMatch(/^OpenCode Go request failed/);
    }
  });

  it('keeps requests inside the token limit of Jev', async () => {
    const messages = [message('user', 'start')];
    for (let i = 0; i < 600; i++) {
      messages.push(call(`c${i}`, 'Read', { file_path: `src/file-${i}.ts` }, 'x'), result(`c${i}`, 'x'));
    }
    const count = async (credentials: typeof key) =>
      (await compactSession(messages, resolveHookConfig({ maxRequestTokens: 100_000 }), credentials, answer)).result.stats.requests;
    expect(await count(key)).toBeGreaterThan(await count({ apiKey: 'p', provider: PERPLEXITY }));
  });
});

describe('plugin files', () => {
  it('names a hook module that exists', () => {
    const hooks = new URL('../hooks/', import.meta.url);
    const { modules } = JSON.parse(readFileSync(new URL('hooks.json', hooks), 'utf8')) as { modules: string[] };
    expect(modules).toEqual(['./verbatim-compaction.ts']);
    expect(existsSync(new URL(modules[0]!, hooks))).toBe(true);
  });
});

describe('hook config', () => {
  it('reads userConfig values and falls back to defaults', () => {
    expect(resolveHookConfig({})).toEqual({ compactAtPercent: 60, minReductionRatio: 0.25 });
    expect(
      resolveHookConfig({ apiKey: 'k', keepThreshold: 0.3, maxStateTokens: 1000, model: 'model-x', goal: 'g', compactAtPercent: 'no' }),
    ).toEqual({
      apiKey: 'k',
      keepThreshold: 0.3,
      maxStateTokens: 1000,
      model: 'model-x',
      goal: 'g',
      compactAtPercent: 60,
      minReductionRatio: 0.25,
    });
  });
});

const KEY = { apiKey: 'k', provider: PERPLEXITY };

describe('session message mapping', () => {
  it('returns the engine objects for untouched messages and handle-less copies for rebuilt ones', () => {
    const messages = transcript();
    const calls = collectToolCalls(messages, 0);
    const decisions = [
      decideCall(calls[0]!, { keepCall: 0.9, keepResult: 0.1 }, { keepThreshold: 0.5 }),
      decideCall(calls[1]!, { keepCall: 0.9, keepResult: 0.9 }, { keepThreshold: 0.5 }),
    ];
    messages[1]!.toolUses[0]!.text = 'x'.repeat(2000);
    messages[2]!.toolResults![0]!.text = 'x'.repeat(2000);
    const out = toSessionMessages(messages, applyDecisions(messages, decisions, calls, 300));
    expect(out).toHaveLength(messages.length);
    expect(out[0]).toBe(messages[0]);
    expect(out[1]?.handle).toBeUndefined();
    expect(out[1]?.toolUses[0]?.text).toMatch(
      new RegExp(`^${'x'.repeat(300)}\\n\\[verbatim-compaction truncated 1700 chars`),
    );
    expect(out[2]?.handle).toBeUndefined();
    expect(out[2]?.toolResults?.[0]?.text).toMatch(
      new RegExp(`^${'x'.repeat(300)}\\n\\[verbatim-compaction truncated 1700 chars`),
    );
    expect(out[2]?.toolResults?.[0]).toMatchObject({ tool_use_id: 'tool-1', isError: false });
    expect(out[3]).toBe(messages[3]);
    expect(out[4]).toBe(messages[4]);
  });

  it('preserves short dropped-result messages and their handles', () => {
    const messages = transcript();
    messages[1]!.toolUses[0]!.text = 'y'.repeat(100);
    messages[2]!.toolResults![0]!.text = 'y'.repeat(100);
    const calls = collectToolCalls(messages, 0);
    const decisions = [
      decideCall(calls[0]!, { keepCall: 0.9, keepResult: 0.1 }, { keepThreshold: 0.5 }),
      decideCall(calls[1]!, { keepCall: 0.9, keepResult: 0.9 }, { keepThreshold: 0.5 }),
    ];
    const out = toSessionMessages(messages, applyDecisions(messages, decisions, calls, 300));
    expect(out[1]).toBe(messages[1]);
    expect(out[2]).toBe(messages[2]);
  });
});

describe('compactSession', () => {
  it('runs the library over the engine fetch and reports the outcome', async () => {
    const bodies: string[] = [];
    const config = { ...resolveHookConfig({ preserveRecentMessages: 1 }), apiKey: 'k', model: 'model-x' };
    const { result: output, messages } = await compactSession(
      transcript(),
      config,
      KEY,
      deciderFetch((name) => (name === 'call_t2' || name === 'result_t2' ? 0.9 : 0.1), bodies),
    );
    expect(bodies).toHaveLength(1);
    expect(JSON.parse(bodies[0]!).model).toBe('model-x');
    expect(output.decisions.map((d) => d.action)).toEqual(['drop_call', 'keep']);
    expect(messages.map((m) => m.handle)).toEqual(['h-0', 'h-tool-2', 'r-tool-2', 'h-5', 'h-6']);
    expect(summarize(output)).toMatch(/^\d+% reduction; 1 kept, 1 call_dropped; state ~\d+ tokens \(full\) in 1 request\(s\)$/);
    expect(decisionLog(output)).toBe('t1:Read:drop_call/call=0.10/result=0.10 t2:Bash:keep/call=0.90/result=0.90');
    expect(decisionLogLines(output)).toEqual([`decisions: ${decisionLog(output)}`]);
  });

  it('splits a long decision log into ui.log lines under the host limit', async () => {
    const config = resolveHookConfig({ preserveRecentMessages: 1 });
    const { result: output } = await compactSession(transcript(), config, KEY, deciderFetch(() => 0.1));
    const lines = decisionLogLines(output, 60);
    expect(lines).toEqual([
      'decisions (1/2): t1:Read:drop_call/call=0.10/result=0.10',
      'decisions (2/2): t2:Bash:drop_call/call=0.10/result=0.10',
    ]);
    expect(lines.every((line) => line.length <= 60)).toBe(true);
    expect(decisionLogLines({ ...output, decisions: [] })).toEqual(['decisions: (none)']);
  });

  it('ends with one line that points to the full history', async () => {
    const config = resolveHookConfig({ preserveRecentMessages: 1 });
    const { result: output, messages } = await compactSession(transcript(), config, KEY, deciderFetch(() => 0.1));
    const once = withPointer(messages, output, '/x/session.jsonl');
    expect(once.slice(0, -1)).toEqual(messages);
    expect(once.at(-1)).toMatchObject({ role: 'user', toolUses: [] });
    expect(once.at(-1)!.text).toMatch(/removed 2 old tool calls .* in \/x\/session\.jsonl\./);
    expect(withPointer(once, output, '/x/session.jsonl')).toEqual(once);
    expect(withPointer(messages, output, '')).toEqual(messages);
  });

  it('throws on a missing key and on failed requests so the hook falls back', async () => {
    const config = resolveHookConfig({ preserveRecentMessages: 1 });
    await expect(compactSession(transcript(), config, undefined, deciderFetch(() => 0))).rejects.toThrow(/PERPLEXITY_API_KEY/);
    await expect(
      compactSession(transcript(), config, KEY, async () => ({ status: 500, ok: false, text: 'x' })),
    ).rejects.toThrow(/500/);
  });

  it('says why the built-in summary runs, and sends nothing without old tool calls', async () => {
    const bodies: string[] = [];
    const config = resolveHookConfig({});
    const chat = [message('user', 'hi'), message('assistant', 'hello')];
    const { result: empty } = await compactSession(chat, config, KEY, deciderFetch(() => 0, bodies));
    expect(bodies).toEqual([]);
    expect(fallbackReason(empty, 0.25)).toMatch(/no old tool calls to remove, nothing was sent/);

    const pinOne = { ...config, preserveRecentMessages: 1 };
    const { result: kept } = await compactSession(transcript(), pinOne, KEY, deciderFetch(() => 0.9));
    expect(fallbackReason(kept, 0.25)).toMatch(/only 0% reduction; 2 kept.*minimum is 25%/);

    const { result: cut } = await compactSession(transcript(), pinOne, KEY, deciderFetch(() => 0.1));
    expect(fallbackReason(cut, 0.25)).toBeUndefined();
  });
});
