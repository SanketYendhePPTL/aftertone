const readTimeoutMs = 5_000;

export function hasJsonBody(request) {
  return request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json';
}

export async function readJson(request, byteLimit) {
  if (!hasJsonBody(request)) return null;
  const declared = request.headers.get('content-length');
  if (declared !== null && (!/^\d{1,10}$/.test(declared) || Number(declared) > byteLimit)) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  let expired = false;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  const timeout = setTimeout(() => {
    expired = true;
    cancel();
  }, readTimeoutMs);
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (expired) return null;
      if (done) break;
      bytes += value.byteLength;
      if (bytes > byteLimit) {
        cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch {
    cancel();
    return null;
  } finally {
    clearTimeout(timeout);
    reader.releaseLock();
  }
}
