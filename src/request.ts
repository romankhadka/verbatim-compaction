import type { DeciderAnswer, DeciderQuestions, DeciderResponse, DeciderState } from './types.js';

/** Where a decision request goes. */
export interface Provider {
  name: string;
  url: string;
  defaultModel: string;
  /** Extra top-level fields for every request body. */
  body?: Record<string, unknown>;
  /** Largest request, in estimated tokens, that the default model takes. */
  maxRequestTokens?: number;
  /** Where to ask again when this endpoint does not accept the key (401 or 403). */
  fallback?: Provider;
}

/** A key and the provider it belongs to. */
export interface Credentials {
  apiKey: string;
  provider: Provider;
}

export const PERPLEXITY: Provider = {
  name: 'Perplexity',
  url: 'https://api.perplexity.ai/v1/decisions',
  defaultModel: 'pplx-decider-v1.3',
};

export const OPENROUTER: Provider = {
  name: 'OpenRouter',
  url: 'https://openrouter.ai/api/v1/decisions',
  defaultModel: 'perplexity/pplx-decider-v1.2',
  // Only endpoints with zero data retention may serve the request.
  body: { provider: { zdr: true } },
};

/** Jev reads at most 64,000 tokens, and the token counts here are estimates. */
const JEV = { defaultModel: 'jev-1.16', maxRequestTokens: 30_000 };

/** OpenCode's pay-as-you-go endpoint. */
export const OPENCODE: Provider = {
  name: 'OpenCode',
  url: 'https://opencode.ai/inference/systemone/v1/systemone',
  ...JEV,
};

/** The OpenCode Go plan. Keys without the plan are refused here, so they go to `OPENCODE`. */
export const OPENCODE_GO: Provider = {
  name: 'OpenCode Go',
  url: 'https://opencode.ai/inference/go/systemone/v1/systemone',
  ...JEV,
  fallback: OPENCODE,
};

/** The provider of a key that came without a variable name, by its prefix. */
export function providerFor(apiKey: string): Provider {
  if (apiKey.startsWith('sk-or-')) return OPENROUTER;
  if (apiKey.startsWith('pplx-')) return PERPLEXITY;
  return OPENCODE_GO;
}

export interface DeciderRequest {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: string;
}

/** The HTTP request for one decider call, for any fetch-like transport. */
export function buildDecisionRequest(
  params: Credentials & { model?: string },
  state: DeciderState,
  questions: DeciderQuestions,
): DeciderRequest {
  const { provider } = params;
  return {
    url: provider.url,
    method: 'POST',
    headers: {
      authorization: `Bearer ${params.apiKey}`,
      'content-type': 'application/json',
      'user-agent': 'verbatim-compaction',
    },
    body: JSON.stringify({
      model: params.model ?? provider.defaultModel,
      state,
      questions,
      ...provider.body,
    }),
  };
}

/** Validates a decider response body; throws on anything but an `answers` object. */
export function parseDecisionResponse(
  status: number,
  ok: boolean,
  text: string,
  providerName: string,
): DeciderResponse {
  if (!ok) {
    throw new Error(`${providerName} request failed (${status}): ${text.slice(0, 200)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${providerName} returned malformed JSON`);
  }
  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    !('answers' in parsed) ||
    parsed.answers === null ||
    typeof parsed.answers !== 'object'
  ) {
    throw new Error(`${providerName} response is missing answers`);
  }
  return parsed as DeciderResponse;
}

/** The `noul` probability of one answer; throws when it is not there. */
export function noulAnswer(
  answers: Record<string, DeciderAnswer>,
  name: string,
): number {
  const answer = answers[name];
  if (
    !answer ||
    !('noul' in answer) ||
    typeof answer.noul !== 'number' ||
    !Number.isFinite(answer.noul)
  ) {
    throw new Error(`Invalid decider answer for ${name}`);
  }
  return answer.noul;
}
