// ─── Tiempo real ─────────────────────────────────────────────────────────────
// El backend emite el evento `notification` en el namespace /sellers a la sala
// del usuario dueño del token. Equivale a la suscripción `postgres_changes`
// (INSERT en notifications con filtro user_id) que había antes.
import { io } from 'socket.io-client';
import { apiUrl, getToken } from './api';

/**
 * Se suscribe a los avisos nuevos del usuario autenticado.
 * Devuelve una función para cancelar la suscripción.
 */
export function subscribeToNotifications(onNotification) {
  const token = getToken();
  if (!token) return () => {};

  const socket = io(`${apiUrl}/sellers`, {
    auth: { token },
    transports: ['websocket', 'polling'],
  });
  socket.on('notification', onNotification);

  return () => {
    socket.off('notification', onNotification);
    socket.disconnect();
  };
}
