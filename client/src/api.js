export class ApiError extends Error {
  constructor(status, message, data = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = data.code || null;
    this.reason = data.reason || null;
    this.retryAfter = data.retryAfter || null;
    this.details = data.details || null;
  }
}

export async function apiRequest(path, { method = 'GET', body, token, signal } = {}) {
  const headers = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal
  });

  let data = {};
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    data = await res.json().catch(() => ({}));
  }

  if (!res.ok) {
    const retryHeader = res.headers.get('retry-after');
    const retryAfter = retryHeader ? Number(retryHeader) : data.retryAfter || null;
    throw new ApiError(res.status, data.error || `Request failed (${res.status})`, {
      ...data,
      retryAfter
    });
  }

  return data;
}
