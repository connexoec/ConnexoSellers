// ─── Cliente del backend propio de Connexo (reemplaza a Supabase) ────────────
// Todas las rutas de sellers viven bajo `${VITE_API_URL}/sellers` y exigen el
// JWT que devuelve el login. El token se guarda en localStorage junto a la
// sesión (ver lib/storage.js).

const API_URL = (import.meta.env.VITE_API_URL || 'http://localhost:3000').replace(/\/+$/, '');
const TOKEN_KEY = 'connexo_token';

if (!import.meta.env.VITE_API_URL) {
  console.warn('⚠️ VITE_API_URL no está definida: se usa http://localhost:3000.');
}

export const apiUrl = API_URL;

export function getToken() {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* sin almacenamiento: la sesión dura lo que la pestaña */
  }
}

/**
 * Error del API. `status` es el código HTTP (0 = sin conexión), para que el
 * código distinga un error de DATOS (409, 404…) de un fallo de RED, igual que
 * antes se distinguía con `error.code` de Supabase.
 */
export class ApiError extends Error {
  constructor(status, message, body) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
  }

  get isNetworkError() {
    return this.status === 0;
  }
}

function buildUrl(path, query) {
  const url = new URL(`${API_URL}/sellers${path}`);
  for (const [key, value] of Object.entries(query || {})) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, value);
  }
  return url;
}

async function request(method, path, { query, body } = {}) {
  const headers = { Accept: 'application/json' };
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  let res;
  try {
    res = await fetch(buildUrl(path, query), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    // Mismo texto que usaba el código para detectar la red caída ("fetch").
    throw new ApiError(0, `Failed to fetch: ${err?.message || err}`);
  }

  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const message = Array.isArray(data?.message) ? data.message.join(', ') : data?.message;
    throw new ApiError(res.status, message || `HTTP ${res.status}`, data);
  }
  return data;
}

export const api = {
  get: (path, query) => request('GET', path, { query }),
  post: (path, body, query) => request('POST', path, { body, query }),
  put: (path, body) => request('PUT', path, { body }),
  patch: (path, body) => request('PATCH', path, { body }),
  delete: (path, query) => request('DELETE', path, { query }),
};
