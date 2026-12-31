import type {
  On,
  PluginOptions,
  Register,
  SessionMessage,
  ToolResultSummary,
  ToolUseSummary,
  TurnCompleteInput,
} from 'claude-code';

import { compact, DEFAULT_OPTIONS, reductionRatio } from '../src/compact.js';
import {
  buildDecisionRequest,
  type Credentials,
  OPENCODE_GO,
  OPENROUTER,
  parseDecisionResponse,
  PERPLEXITY,
  providerFor,
} from '../src/request.js';
import type {
  CompactOptions,
  CompactResult,
  DeciderAsker,
  Message,
  ToolResult,
  ToolUse,
} from '../src/types.js';

const HOOK_DEFAULTS = {
  compactAtPercent: 60,
  minReductionRatio: 0.25,
};

export type HookFetchInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};

export type HookFetchResponse = {
  status: number;
  ok: boolean;
  text: string;
};

/** The shape of `$.http.fetch`, so the hook can be driven without an engine. */
export type HookFetch = (url: string, init?: HookFetchInit) => Promise<HookFetchResponse>;

export type HookConfig = CompactOptions & {
  apiKey?: string;
  compactAtPercent: number;
  minReductionRatio: number;
  /** Unset means the default model of the key's provider. */
  model?: string;
};

function optionNumber(options: PluginOptions, key: string, fallback: number): number {
  const value = options[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function optionString(options: PluginOptions, key: string): string | undefined {
  const value = options[key];
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

/** Reads the plugin's `userConfig` values; anything missing takes the defaults. */
export function resolveHookConfig(options: PluginOptions): HookConfig {
  const numbers: Partial<Omit<CompactOptions, 'goal'>> = {};
  for (const key of [
    'keepThreshold',
    'preserveRecentMessages',
    'maxStateTokens',
    'maxRequestTokens',
    'truncateHeadChars',
  ] as const) {
    const value = options[key];
    if (typeof value === 'number' && Number.isFinite(value)) numbers[key] = value;
  }
  const config: HookConfig = {
    ...numbers,
    compactAtPercent: optionNumber(options, 'compactAtPercent', HOOK_DEFAULTS.compactAtPercent),
    minReductionRatio: optionNumber(
      options,
      'minReductionRatio',
      HOOK_DEFAULTS.minReductionRatio,
    ),
  };
  const apiKey = optionString(options, 'apiKey');
  if (apiKey) config.apiKey = apiKey;
  const model = optionString(options, 'model');
  if (model) config.model = model;
  const goal = optionString(options, 'goal');
  if (goal) config.goal = goal;
  return config;
}

/** A `DeciderAsker` over the engine's `$.http.fetch`. */
export function deciderAsker(
  fetchFn: HookFetch,
  { apiKey, provider: first }: Credentials,
  model?: string,
): DeciderAsker {
  return {
    async ask(state, questions) {
      const send = (provider: Credentials['provider']) => {
        const { url, ...init } = buildDecisionRequest({ apiKey, provider, model }, state, questions);
        return fetchFn(url, init);
      };
      let provider = first;
      let response = await send(provider);
      if (provider.fallback && (response.status === 401 || response.status === 403)) {
        provider = provider.fallback;
        response = await send(provider);
      }
      return parseDecisionResponse(response.status, response.ok, response.text, provider.name);
    },
  };
}

function toolUseSummary(tool: ToolUse): ToolUseSummary {
  const summary: ToolUseSummary = {
    tool_use_id: tool.tool_use_id,
    tool: tool.tool,
    input: tool.input,
  };
  if (tool.text !== undefined) summary.text = tool.text;
  if (tool.isError) summary.isError = true;
  return summary;
}

function toolResultSummary(result: ToolResult): ToolResultSummary {
  return {
    tool_use_id: result.tool_use_id,
    text: result.text,
    isError: result.isError ?? false,
  };
}

/**
 * Maps the library's output back onto session messages. Whatever came back
 * unchanged (a message, a tool use, a tool result) is the engine's own object,
 * handle included; anything rebuilt is a fresh message without a handle, so the
 * engine takes the edited content instead of its original.
 */
export function toSessionMessages(
  input: readonly SessionMessage[],
  output: readonly Message[],
): SessionMessage[] {
  const messages = new Map<Message, SessionMessage>();
  const uses = new Map<ToolUse, ToolUseSummary>();
  const results = new Map<ToolResult, ToolResultSummary>();
  for (const message of input) {
    messages.set(message, message);
    for (const tool of message.toolUses) uses.set(tool, tool);
    for (const result of message.toolResults ?? []) results.set(result, result);
  }
  return output.map((message) => {
    const own = messages.get(message);
    if (own) return own;
    const rebuilt: SessionMessage = {
      role: message.role,
      text: message.text,
      toolUses: message.toolUses.map((tool) => uses.get(tool) ?? toolUseSummary(tool)),
    };
    if (message.toolResults && message.toolResults.length > 0) {
      rebuilt.toolResults = message.toolResults.map(
        (result) => results.get(result) ?? toolResultSummary(result),
      );
    }
    return rebuilt;
  });
}

export type SessionCompaction = {
  result: CompactResult;
  messages: SessionMessage[];
};

/** Runs the library over a session transcript; throws when the key is missing or the request fails. */
export async function compactSession(
  messages: readonly SessionMessage[],
  config: HookConfig,
  credentials: Credentials | undefined,
  fetchFn: HookFetch,
): Promise<SessionCompaction> {
  if (!credentials) {
    throw new Error('PERPLEXITY_API_KEY, OPENROUTER_API_KEY, OPENCODE_API_KEY: none is configured');
  }
  const result = await compact(messages, deciderAsker(fetchFn, credentials, config.model), {
    ...config,
    maxRequestTokens: Math.min(
      config.maxRequestTokens ?? DEFAULT_OPTIONS.maxRequestTokens,
      credentials.provider.maxRequestTokens ?? Infinity,
    ),
  });
  return { result, messages: toSessionMessages(messages, result.messages) };
}

const POINTER_START = '[verbatim-compaction removed';

/**
 * Adds one line at the end that says what was removed and where the full
 * history is, and drops the line of an earlier compaction. The built-in summary
 * has the same pointer; without it Claude has no sign that removed output exists.
 */
export function withPointer(
  messages: readonly SessionMessage[],
  result: CompactResult,
  transcriptPath: string,
): SessionMessage[] {
  const kept = messages.filter((m) => !(m.role === 'user' && m.text.startsWith(POINTER_START)));
  const { callsDropped, resultsDropped } = result.stats;
  if (!transcriptPath || callsDropped + resultsDropped === 0) return kept;
  const text = `${POINTER_START} ${callsDropped} old tool calls and shortened ${resultsDropped} old tool results. The full history, with every tool output, is in ${transcriptPath}. When you need something from it that you no longer see, search that file; it is large, so do not read all of it.]`;
  return [...kept, { role: 'user', text, toolUses: [] }];
}

function percent(ratio: number): string {
  return `${Math.round(ratio * 100)}%`;
}

export function summarize(result: CompactResult): string {
  const { stats } = result;
  const parts = [
    stats.kept > 0 ? `${stats.kept} kept` : '',
    stats.resultsDropped > 0 ? `${stats.resultsDropped} results truncated` : '',
    stats.callsDropped > 0 ? `${stats.callsDropped} call_dropped` : '',
    stats.pinned > 0 ? `${stats.pinned} pinned` : '',
  ].filter(Boolean);
  return `${percent(reductionRatio(result))} reduction; ${
    parts.join(', ') || 'no tool calls'
  }; state ~${stats.stateTokens} tokens (${stats.stateStage}) in ${stats.requests} request(s)`;
}

/** Why the built-in summary runs instead, or undefined when the compacted history is good enough. */
export function fallbackReason(result: CompactResult, minReductionRatio: number): string | undefined {
  if (reductionRatio(result) >= minReductionRatio) return undefined;
  if (result.stats.requests === 0) {
    return 'using the built-in summary: no old tool calls to remove, nothing was sent';
  }
  return `using the built-in summary: only ${summarize(result)}, minimum is ${percent(minReductionRatio)}`;
}

const UI_LOG_MAX_CHARS = 4096;

export function decisionLog(result: CompactResult): string {
  return result.decisions
    .filter((d) => d.reason !== 'pinned')
    .map(
      (d) =>
        `${d.id}:${d.tool}:${d.action}/call=${d.keepCall.toFixed(2)}/result=${d.keepResult.toFixed(2)}`,
    )
    .join(' ');
}

export function decisionLogLines(
  result: CompactResult,
  maxChars: number = UI_LOG_MAX_CHARS,
): string[] {
  const entries = decisionLog(result).split(' ').filter(Boolean);
  if (entries.length === 0) return ['decisions: (none)'];
  const chunks: string[] = [];
  let current = '';
  for (const entry of entries) {
    const next = current ? `${current} ${entry}` : entry;
    if (current && next.length > maxChars - 24) {
      chunks.push(current);
      current = entry;
    } else current = next;
  }
  chunks.push(current);
  return chunks.map((chunk, index) =>
    chunks.length === 1
      ? `decisions: ${chunk}`
      : `decisions (${index + 1}/${chunks.length}): ${chunk}`,
  );
}

/** The `apiKey` option, then the first variable that is set: Perplexity's, OpenRouter's, OpenCode's. */
export async function getCredentials(
  $: {
    env: { get: (name: string) => Promise<string | undefined> };
    settings: { read: () => Promise<Readonly<Record<string, unknown>>> };
  },
  config: Pick<HookConfig, 'apiKey'>,
): Promise<Credentials | undefined> {
  if (config.apiKey) return { apiKey: config.apiKey, provider: providerFor(config.apiKey) };
  const env = (await $.settings.read())['env'];
  const fromSettings = env && typeof env === 'object' ? (env as Record<string, unknown>) : {};
  // The engine reads the variable names from the source, so they must be literals here.
  for (const [name, provider, value] of [
    ['PERPLEXITY_API_KEY', PERPLEXITY, await $.env.get('PERPLEXITY_API_KEY')],
    ['OPENROUTER_API_KEY', OPENROUTER, await $.env.get('OPENROUTER_API_KEY')],
    ['OPENCODE_API_KEY', OPENCODE_GO, await $.env.get('OPENCODE_API_KEY')],
  ] as const) {
    const apiKey = value || fromSettings[name];
    if (typeof apiKey === 'string' && apiKey) return { apiKey, provider };
  }
  return undefined;
}

function notify(
  $: {
    ui: {
      log: (text: string) => void;
      toast: (text: string, options?: { timeoutMs?: number }) => void;
    };
  },
  text: string,
): void {
  $.ui.log(text);
  $.ui.toast(text, { timeoutMs: 15_000 });
}

export const register: Register = (on: On, options: PluginOptions) => {
  const configured = resolveHookConfig(options);
  let compacting = false;

  on('session.compact', async ($, event, next) => {
    try {
      const credentials = await getCredentials($, configured);
      const { result, messages } = await compactSession(event.messages, configured, credentials, async (url, init) => {
        const response = await $.http.fetch(url, init);
        return { status: response.status, ok: response.ok, text: response.text };
      });
      for (const line of decisionLogLines(result)) $.ui.log(line);
      const reason = fallbackReason(result, configured.minReductionRatio);
      if (reason) {
        notify($, reason);
        return next(event);
      }
      notify(
        $,
        `kept ${messages.length}/${event.messages.length} messages, no summary (${summarize(result)})`,
      );
      const { transcriptPath } = await $.session.info();
      return { messages: withPointer(messages, result, transcriptPath) };
    } catch (error) {
      notify(
        $,
        `using the built-in summary (${error instanceof Error ? error.message : String(error)})`,
      );
      return next(event);
    }
  });

  on('turn.complete', async ($, event: TurnCompleteInput, next) => {
    if (compacting) return next(event);
    try {
      const { context } = await $.session.usage();
      if ((context.percent ?? 0) < configured.compactAtPercent) return next(event);
      compacting = true;
      await $.session.compact();
    } catch (error) {
      $.ui.log(
        `auto-compact skipped (${error instanceof Error ? error.message : String(error)})`,
      );
    } finally {
      compacting = false;
    }
    return next(event);
  });
};

