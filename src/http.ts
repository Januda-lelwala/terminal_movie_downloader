export async function request(url: string | URL, options: RequestInit = {}, timeoutMs = 30000, signal?: AbortSignal, maxBytes = 32 * 1024 * 1024): Promise<Response> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    // Consume the body under the same timeout, including slow response bodies.
    const chunks: Uint8Array[] = [];
    let total = 0;
    if (response.body) {
      const reader = response.body.getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > maxBytes) { await reader.cancel(); throw new Error('Response too large.'); }
        chunks.push(value);
      }
    }
    const body = Buffer.concat(chunks);
    return new Response([204, 205, 304].includes(response.status) ? null : body, { status: response.status, statusText: response.statusText, headers: response.headers });
  } catch (error) {
    if (signal?.aborted) throw new Error('Request cancelled.');
    if ((error as Error).message === 'Response too large.') throw error;
    if (controller.signal.aborted) throw new Error('Request timed out. Check the service connection or try again.');
    throw new Error('Cannot reach the service. Check its URL and make sure it is running.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

export function serviceError(service: string, status: number): Error {
  return new Error(`${service}: ${status === 401 || status === 403 ? 'authentication failed; check credentials in settings' : `HTTP ${status}`}.`);
}

export function safeText(input: unknown): string {
  // Network titles and filenames must never emit terminal escape/control sequences.
  return String(input ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '');
}
