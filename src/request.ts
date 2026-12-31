import type { DeciderAnswer, DeciderQuestions, DeciderResponse, DeciderState } from './types.js';

export const DECISIONS_URL = 'https://api.perplexity.ai/v1/decisions';
export const DEFAULT_MODEL = 'pplx-decider-v1.3';

export interface DeciderRequest {
  url: string;
  method: 'POST';
  headers: Record<string, string>;
  body: string;
}

/** The HTTP request for one decider call, for any fetch-like transport. */
export function buildDecisionRequest(
  params: {
    apiKey: string;
    model?: string;
    baseUrl?: string;
  },
  state: DeciderState,
  questions: DeciderQuestions,
): DeciderRequest {
  return {
    url: params.baseUrl ?? DECISIONS_URL,
    method: 'POST',
    headers: {
      authorization: `Bearer ${params.apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: params.model ?? DEFAULT_MODEL,
      state,
      questions,
    }),
  };
}

/** Validates a decider response body; throws on anything but an `answers` object. */
export function parseDecisionResponse(
  status: number,
  ok: boolean,
  text: string,
): DeciderResponse {
  if (!ok) {
    throw new Error(`Perplexity request failed (${status}): ${text.slice(0, 200)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('Perplexity returned malformed JSON');
  }
  if (
    parsed === null ||
    typeof parsed !== 'object' ||
    !('answers' in parsed) ||
    parsed.answers === null ||
    typeof parsed.answers !== 'object'
  ) {
    throw new Error('Perplexity response is missing answers');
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
