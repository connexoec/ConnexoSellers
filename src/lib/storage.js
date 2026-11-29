// ─── Almacenamiento local a prueba de cuota ──────────────────────────────────
// El navegador da ~5 MB por origen. Una foto de perfil en base64 puede pesar
// varios MB, así que una escritura de caché puede lanzar QuotaExceededError.
// Ese error NUNCA debe tumbar el flujo de negocio que la disparó (login,
// guardar perfil, registrar venta): la caché es un extra, no la fuente de verdad.

export const SESSION_KEY = 'connexo_session';
export const avatarKey = (uid) => `connexo_avatar_${uid}`;

export function safeSetItem(key, value) {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch (err) {
    console.warn(`⚠️ No se pudo guardar "${key}" en localStorage:`, err?.message || err);
    return false;
  }
}

// La sesión se guarda SIN el avatar: la foto vive en su propia clave y se
// vuelve a unir al restaurar. Así una foto grande no impide guardar la sesión.
export function saveSession(user) {
  if (!user) return false;
  const { avatar_url, ...sinFoto } = user;
  const ok = safeSetItem(SESSION_KEY, JSON.stringify(sinFoto));
  const uid = user.id || user.uid;
  if (avatar_url && uid) safeSetItem(avatarKey(uid), avatar_url);
  return ok;
}

export function loadSession() {
  const raw = localStorage.getItem(SESSION_KEY);
  if (!raw) return null;
  const user = JSON.parse(raw);
  if (user && !user.avatar_url) {
    const foto = localStorage.getItem(avatarKey(user.id || user.uid));
    if (foto) user.avatar_url = foto;
  }
  return user;
}

export function clearSession() {
  localStorage.removeItem(SESSION_KEY);
}

// ─── Modo prueba ─────────────────────────────────────────────────────────────
// El Super Admin puede "entrar como" una cuenta de prueba (V1, V2, Dist. 1-3).
// Para poder volver sin reescribir la contraseña, su sesión se guarda aparte,
// junto con su token y el id de la cuenta que está viendo. El banner de "Volver al Super
// Admin" solo aparece si la sesión activa es esa cuenta (así una clave vieja
// que quedara en el navegador no muestra el banner por error).
export const IMPERSONATION_KEY = 'connexo_impersonation';

// Devuelve false si no se pudo guardar: en ese caso NO se debe cambiar de
// cuenta, porque no habría forma de volver.
export function saveImpersonation(admin, asId, adminToken) {
  if (!admin || !asId || !adminToken) return false;
  const { avatar_url, ...sinFoto } = admin;
  return safeSetItem(IMPERSONATION_KEY, JSON.stringify({ admin: sinFoto, asId, adminToken }));
}

export function loadImpersonation() {
  try {
    const raw = localStorage.getItem(IMPERSONATION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearImpersonation() {
  localStorage.removeItem(IMPERSONATION_KEY);
}
