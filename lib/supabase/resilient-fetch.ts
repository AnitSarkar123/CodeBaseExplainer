// A fetch for the Supabase clients that retries transient network failures.
// On a flaky connection undici throws `TypeError: fetch failed` (or hangs on a
// dead keep-alive socket) for requests that would succeed a moment later;
// retrying on the network error alone — never on an HTTP error, and never on a
// caller abort — turns those into a short delay instead of a 500.

const ATTEMPTS = 3;
const DELAYS_MS = [200, 800];

export async function resilientFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    try {
      return await fetch(input, init);
    } catch (error) {
      // An aborted signal is a decision, not a failure to retry.
      if (init?.signal?.aborted) throw error;
      lastError = error;
      if (attempt < ATTEMPTS - 1) {
        await new Promise((resolve) => setTimeout(resolve, DELAYS_MS[attempt] ?? 800));
      }
    }
  }
  throw lastError;
}
