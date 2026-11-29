import { api, ApiError, setToken } from '../lib/api';
import { DEFAULT_PROFILE_TYPE } from '../constants/customerProfiles';
import { safeSetItem } from '../lib/storage';

// ─── Capa de datos de Connexo Ventas ─────────────────────────────────────────
// Antes hablaba directo con Supabase. Ahora llama al backend propio (NestJS),
// que es quien calcula comisiones, métricas y avisos y guarda las claves
// hasheadas. La interfaz pública (`dataService.*`) no cambia y se conservan los
// respaldos en localStorage para cuando no hay conexión.

export const PLANS = {
  PRO:   { id: 'PRO',   price: 97.00,  label: 'Plan PRO' },
  ULTRA: { id: 'ULTRA', price: 179.00, label: 'Plan ULTRA' },
  CONNECTA: { id: 'CONNECTA', price: 0.00, label: 'Plan Connecta' }
};

// ─── Utilidades de rendimiento para el historial ────────────────────────────
// Con el escenario completo son ~1.400 ventas, y estas dos operaciones corrían
// en CADA carga con coste cuadrático. Era la razón de que la app se sintiera
// más lenta cuantos más datos había.

/** Ordena por fecha descendente parseando cada fecha UNA sola vez. */
function ordenarPorFechaDesc(filas) {
  return filas
    .map(f => [Date.parse(f?.created_at) || 0, f])   // n parseos…
    .sort((a, b) => b[0] - a[0])                     // …en vez de 2 por comparación
    .map(p => p[1]);
}

/**
 * Añade a `base` las filas de `extra` que no estén ya (por id).
 * Antes era `extra.forEach(e => base.some(b => b.id === e.id))`: O(n×m), o sea
 * ~2 millones de comparaciones con 1.400 ventas a cada lado.
 */
function fusionarPorId(base, extra) {
  const vistos = new Set(base.map(b => b.id));
  for (const fila of extra) {
    if (!vistos.has(fila.id)) {
      vistos.add(fila.id);
      base.push(fila);
    }
  }
  return base;
}

// Cuentas de prueba que crea `seedCompleteScenario`. ⚠️ Los correos deben ser
// EXACTAMENTE los de esa función: si se cambian allí, cambiarlos aquí.
// Las usa el panel del Super Admin (Perfil → "Accesos Rápidos de Prueba").
export const TEST_ACCOUNTS = [
  { label: 'V1 (PRO)',   email: 'vendedor1.pro@connexo.ec' },
  { label: 'V2 (ULTRA)', email: 'vendedor2.ultra@connexo.ec' },
  { label: 'Dist. 1',    email: 'distribuidor1@connexo.ec' },
  { label: 'Dist. 2',    email: 'distribuidor2@connexo.ec' },
  { label: 'Dist. 3',    email: 'distribuidor3@connexo.ec' }
];

export const ROLES = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  DISTRIBUTOR: 'DISTRIBUTOR',
  SELLER:      'SELLER'
};

export const TIERS = {
  SELLER: [
    { id: 'PRO',   label: 'VENDEDOR PRO',   rate: 0.07, base: 250 },
    { id: 'ULTRA', label: 'VENDEDOR ULTRA', rate: 0.09, base: 350 },
  ],
  DISTRIBUTOR: [
    { id: 'D1',    label: 'DISTRIBUIDOR 1',     rate: 0.12, base: 500 },
    { id: 'D2',    label: 'DISTRIBUIDOR 2',     rate: 0.15, base: 700 },
    { id: 'D3',    label: 'DISTRIBUIDOR 3',     rate: 0.18, base: 850 },
  ]
};

let _currentUser = null;

// Cache simple de métricas (30 segundos TTL) para no repetir la consulta.
// El cálculo (calcMetrics) ahora lo hace el servidor.
const _metricsCache = new Map();

async function calcMetrics(user) {
  const uid = user.id || user.uid;
  const cacheKey = `${uid}-${user.role}-${user.tier || 'auto'}-${user.is_certified}`;
  const cached = _metricsCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 30_000) return cached.data;

  try {
    const data = await api.get(`/profiles/${uid}/metrics`);
    _metricsCache.set(cacheKey, { data, ts: Date.now() });
    return data;
  } catch (err) {
    console.warn('⚠️ No se pudieron calcular las métricas:', err.message);
    return user.is_certified
      ? { rate: 0, base: 0, level: '—', annualSalesCount: 0, baseUnlocked: false }
      : { rate: 0, base: 0, level: 'BLOQUEADO', annualSalesCount: 0, baseUnlocked: false };
  }
}

/** Precio y etiqueta de plan, solo para el respaldo sin conexión de registerSale. */
function planOffline(planKey, isMonthly) {
  const prices = { PRO: [9, 97], ULTRA: [17, 197], CONNECTA: [0, 0] };
  const [mensual, anual] = prices[planKey] || [0, 0];
  return {
    basePrice: isMonthly ? mensual : anual,
    planType: planKey === 'CONNECTA' ? 'CONNECTA 7 DIAS' : `${planKey} ${isMonthly ? 'MENSUAL' : 'ANUAL'}`,
  };
}

export const dataService = {
  async login(rawEmail, rawPassword, selectedRole = null) {
    // La normalización y la comparación de la clave las hace el servidor
    // (las claves ya no viajan a la base en texto plano ni se comparan aquí).
    try {
      const { user, token } = await api.post('/auth/login', {
        email: rawEmail || '',
        password: rawPassword || '',
        selectedRole,
      });
      setToken(token);
      _currentUser = user;
      return _currentUser;
    } catch (err) {
      if (err instanceof ApiError && err.isNetworkError) {
        throw new Error('No se pudo verificar la cuenta (sin conexión con la base). Revisa tu internet e inténtalo otra vez.');
      }
      throw new Error(err.message);
    }
  },

  async logout() {
    _currentUser = null;
    setToken(null);
  },

  async getMetrics(user) {
    return await calcMetrics(user);
  },

  async getUserBadges(userId) {
    try {
      const { badges } = await api.get(`/profiles/${userId}/badges`);
      if (badges) return badges;
    } catch (e) {
      // Sin conexión: se usa la copia local
    }
    const local = localStorage.getItem(`connexo_badges_${userId}`);
    return local ? JSON.parse(local) : [];
  },

  async saveUserBadges(userId, badges) {
    try {
      await api.put(`/profiles/${userId}/badges`, { badges });
    } catch (e) {
      // Sin conexión: queda la copia local
    }
    safeSetItem(`connexo_badges_${userId}`, JSON.stringify(badges));
  },

  /**
   * Registra la venta. El servidor calcula la comisión real, actualiza la
   * billetera del vendedor y el override del distribuidor, y avisa a la red.
   */
  async registerSale(userId, planKey, customerData, currentRate, isCertified, billingCycle = 'annually', sedeId = null) {
    try {
      const sale = await api.post('/sales', {
        userId,
        planKey,
        billingCycle,
        sedeId: sedeId || 'sede-ec-1', // Auto-Etiquetado con contexto activo
        customer: {
          name: customerData.name,
          phone: customerData.phone,
          email: customerData.email || null,
          company: customerData.company || null,
          notes: customerData.notes || null,
          profileType: customerData.profileType || DEFAULT_PROFILE_TYPE,
        },
      });

      const cached = localStorage.getItem('connexo_sales') || '[]';
      const sales = JSON.parse(cached);
      if (!sales.some(s => s.id === sale.id)) {
        sales.push(sale);
        safeSetItem('connexo_sales', JSON.stringify(sales));
      }

      if (sale.commission_earned > 0 && _currentUser && _currentUser.id === userId) {
        _currentUser.wallet_balance = Number(_currentUser.wallet_balance || 0) + Number(sale.commission_earned);
      }

      _metricsCache.clear(); // ⚡ Invalidad cache de métricas en tiempo real
      return sale;
    } catch (err) {
      console.warn("⚠️ Usando LocalStorage para registerSale:", err.message);
      const isMonthly = billingCycle === 'monthly';
      const { basePrice, planType } = planOffline(planKey, isMonthly);
      let rate = currentRate || (isCertified ? 0.07 : 0);
      if (isCertified && rate === 0) rate = 0.07;
      const commission = planKey === 'CONNECTA' ? 0 : (isCertified && rate > 0 ? basePrice * rate : 0);

      const cached = localStorage.getItem('connexo_sales') || '[]';
      const sales = JSON.parse(cached);
      const newLocalSale = {
        seller_id: userId,
        plan_type: planType,
        amount: basePrice,
        commission_earned: commission,
        customer_name: customerData.name,
        customer_phone: customerData.phone,
        customer_email: customerData.email || null,
        customer_company: customerData.company || null,
        customer_notes: customerData.notes || null,
        status: 'COMPLETED',
        sede_id: sedeId || 'sede-ec-1',
        profile_type: customerData.profileType || DEFAULT_PROFILE_TYPE,
        id: `sale-${Date.now()}`,
        created_at: new Date().toISOString()
      };
      sales.push(newLocalSale);
      safeSetItem('connexo_sales', JSON.stringify(sales));

      if (commission > 0) {
        if (_currentUser && _currentUser.id === userId) {
          _currentUser.wallet_balance = Number(_currentUser.wallet_balance || 0) + commission;
        }
        const cachedTeam = localStorage.getItem('connexo_team') || '[]';
        let team = JSON.parse(cachedTeam);
        const idx = team.findIndex(t => t.id === userId);
        if (idx !== -1) {
          team[idx].wallet_balance = Number(team[idx].wallet_balance || 0) + commission;
          safeSetItem('connexo_team', JSON.stringify(team));
        }
      }

      _metricsCache.clear();
      return newLocalSale;
    }
  },

  // Sales solo propias (vendedor)
  // `desde` (ISO) limita la consulta a partir de esa fecha. La app arranca
  // pidiendo solo el mes en curso —que es lo único que necesita el dashboard—
  // y trae el resto del histórico después, sin bloquear la pantalla.
  async getSales(userId, { desde = null } = {}) {
    let remoteData = [];
    try {
      remoteData = (await api.get('/sales', { sellerId: userId, desde })) || [];
    } catch (err) {
      console.warn("⚠️ Error en el API para getSales, usando LocalStorage:", err.message);
    }

    const cached = localStorage.getItem('connexo_sales');
    if (cached) {
      const locales = JSON.parse(cached).filter(s =>
        s.seller_id === userId && (!desde || (s.created_at && s.created_at >= desde))
      );
      fusionarPorId(remoteData, locales);
    }
    return ordenarPorFechaDesc(remoteData);
  },

  /** Cuántas ventas tiene en total, sin traer ni una fila. */
  async countSales(userId) {
    try {
      const { count } = await api.get('/sales/count', { sellerId: userId });
      return count || 0;
    } catch (err) {
      console.warn('⚠️ No se pudo contar las ventas:', err.message);
      return 0;
    }
  },

  // Sales de todo el equipo (distribuidor / super admin)
  async getSalesForTeam(userId, role, { desde = null } = {}) {
    let remoteData = [];
    let teamIds = [userId];
    let remoteOk = false;

    try {
      remoteData = (await api.get('/sales/team', { userId, role, desde })) || [];
      remoteOk = true;
    } catch (err) {
      console.warn("⚠️ Error en el API para getSalesForTeam, usando LocalStorage:", err.message);
    }

    if (role !== ROLES.SUPER_ADMIN) {
      try {
        if (!remoteOk) throw new Error('sin conexión');
        const team = await api.get(`/profiles/${userId}/team`);
        teamIds = [userId, ...(team || []).map(m => m.id)];
      } catch {
        const localTeam = JSON.parse(localStorage.getItem('connexo_team') || '[]');
        const children = localTeam.filter(t => t.parent_id === userId).map(t => t.id);
        teamIds = [userId, ...children];
      }
    }

    const cached = localStorage.getItem('connexo_sales');
    if (cached) {
      const localSales = JSON.parse(cached);
      const equipo = new Set(teamIds);            // antes: teamIds.includes() por venta
      const filteredLocal = localSales.filter(s =>
        (role === ROLES.SUPER_ADMIN || equipo.has(s.seller_id)) &&
        (!desde || (s.created_at && s.created_at >= desde))
      );
      fusionarPorId(remoteData, filteredLocal);
    }
    return ordenarPorFechaDesc(remoteData);
  },

  /** Total de ventas del equipo sin traer filas (para el dato "Histórico: N"). */
  async countSalesForTeam(userId, role) {
    try {
      const { count } = await api.get('/sales/team/count', { userId, role });
      return count || 0;
    } catch (err) {
      console.warn('⚠️ No se pudo contar las ventas del equipo:', err.message);
      return 0;
    }
  },

  async updateSale(saleId, updates) {
    try {
      const data = await api.patch(`/sales/${saleId}`, updates);

      const cached = localStorage.getItem('connexo_sales');
      if (cached) {
        const sales = JSON.parse(cached);
        const idx = sales.findIndex(s => s.id === saleId);
        if (idx !== -1) {
           sales[idx] = { ...sales[idx], ...updates };
           safeSetItem('connexo_sales', JSON.stringify(sales));
        }
      }
      return data;
    } catch (err) {
       console.warn("⚠️ Error actualizando venta, usando LocalStorage fallback:", err.message);
       const cached = localStorage.getItem('connexo_sales');
       if (cached) {
          const sales = JSON.parse(cached);
          const idx = sales.findIndex(s => s.id === saleId);
          if (idx !== -1) {
             sales[idx] = { ...sales[idx], ...updates };
             safeSetItem('connexo_sales', JSON.stringify(sales));
             return sales[idx];
          }
       }
       throw err;
    }
  },

  async deleteSale(saleId, userId) {
    try {
      // El servidor borra la venta y revierte la comisión de la billetera.
      await api.delete(`/sales/${saleId}`, { userId });

      if (_currentUser && _currentUser.id === userId) {
        const fresh = await this.getProfile(userId);
        if (fresh) _currentUser.wallet_balance = fresh.wallet_balance;
      }

      // Limpiar cache local
      const cached = localStorage.getItem('connexo_sales');
      if (cached) {
         const sales = JSON.parse(cached).filter(s => s.id !== saleId);
         safeSetItem('connexo_sales', JSON.stringify(sales));
      }

      _metricsCache.clear();
      return true;
    } catch (err) {
       console.warn("⚠️ Error borrando venta, intentando LocalStorage fallback:", err.message);
       const cached = localStorage.getItem('connexo_sales');
       if (cached) {
          const sales = JSON.parse(cached);
          const filtered = sales.filter(s => s.id !== saleId);
          safeSetItem('connexo_sales', JSON.stringify(filtered));
          _metricsCache.clear();
          return true;
       }
       throw err;
    }
  },

  async getTeam(parentId) {
    let remoteData = [];
    try {
      remoteData = (await api.get(`/profiles/${parentId}/team`)) || [];
    } catch (err) {
      console.warn("⚠️ Error en el API para getTeam, usando solo LocalStorage:", err.message);
    }

    const cached = localStorage.getItem('connexo_team');
    if (cached) {
      const localTeam = JSON.parse(cached).filter(t => t.parent_id === parentId).map(({ password, ...rest }) => rest);

      // Purge zombies
      const allLocalTeam = JSON.parse(cached);
      const updatedLocalTeam = allLocalTeam.filter(l => {
         if (typeof l.id === 'string' && l.id.startsWith('profile-')) return true; // keep pure offline
         return remoteData.some(su => su.id === l.id) || l.parent_id !== parentId; // keep if found in cloud OR not belonging to this specific team query
      });
      if (updatedLocalTeam.length !== allLocalTeam.length) safeSetItem('connexo_team', JSON.stringify(updatedLocalTeam));

      remoteData = remoteData.map(su => {
        const localMatch = localTeam.find(l => l.id === su.id || l.email === su.email);
        if (localMatch && !su.sede_asignada && localMatch.sede_asignada) {
          return { ...su, sede_asignada: localMatch.sede_asignada };
        }
        return su;
      });

      localTeam.forEach(localUser => {
        if (!remoteData.some(su => su.id === localUser.id || su.email === localUser.email)) {
          remoteData.push(localUser);
        }
      });
    }
    return remoteData;
  },

  async addTeamMember(parentId, userData) {
    // Se guarda normalizado (sin espacios y en minúsculas) para que coincida
    // siempre con lo que teclee la persona al entrar. Ver `login`.
    const email = (userData.email || '').trim().toLowerCase();

    try {
      // El servidor resuelve la sede (pedida → del padre → por correo) y
      // guarda la clave temporal hasheada.
      const completeProfile = await api.post(`/profiles/${parentId}/team`, {
        name: userData.name,
        email,
        password: (userData.password || 'connexo123').trim(),
        role: userData.role || ROLES.SELLER,
        tier: userData.tier || null,
        sede_asignada: userData.sede_asignada || null,
      });

      // La caché es un extra (Lección #8): el usuario YA está en la base, así
      // que un fallo aquí no puede tumbar la creación ni caer al fallback
      // offline, que lo duplicaría en local.
      try {
        const cached = localStorage.getItem('connexo_team') || '[]';
        const team = JSON.parse(cached);
        if (!team.some(t => t.email === completeProfile.email)) {
          team.push(completeProfile);
          safeSetItem('connexo_team', JSON.stringify(team));
        }
      } catch (errCache) {
        console.warn('No se pudo actualizar la caché de equipo:', errCache.message);
      }

      return completeProfile;
    } catch (err) {
      // Mensaje ya redactado para la persona (correo duplicado): se relanza tal cual.
      if (err instanceof ApiError && err.status === 409) throw new Error(err.message);
      // Si el error NO es de red, abortamos y lo mostramos al usuario
      if (!(err instanceof ApiError && err.isNetworkError)) {
        console.error("⚠️ Error del API al agregar usuario:", err.message);
        throw new Error("No se pudo registrar: " + err.message);
      }

      console.warn("⚠️ Usando LocalStorage para agregar miembro de equipo:", err.message);
      const cached = localStorage.getItem('connexo_team') || '[]';
      const team = JSON.parse(cached);

      const newLocalProfile = {
        full_name: userData.name,
        email,
        role: userData.role || ROLES.SELLER,
        tier: userData.tier || null,
        tier_start_date: userData.tier ? new Date().toISOString() : null,
        is_certified: false,
        wallet_balance: 0,
        parent_id: parentId,
        sede_asignada: userData.sede_asignada || (email.includes('ve') ? 'sede-ve-1' : 'sede-ec-1'),
        id: `profile-${Date.now()}`
      };

      if (team.some(t => t.email === newLocalProfile.email)) {
        throw new Error('Ya existe un usuario con este correo (Offline).');
      }

      team.push(newLocalProfile);
      safeSetItem('connexo_team', JSON.stringify(team));
      return newLocalProfile;
    }
  },

  async deleteTeamMember(userId) {
    try {
      // El servidor borra sus ventas, pedidos, dependientes directos y el perfil.
      await api.delete(`/profiles/${userId}`);

      const cached = localStorage.getItem('connexo_team');
      if (cached) {
        let team = JSON.parse(cached);
        team = team.filter(t => t.id !== userId && t.parent_id !== userId);
        safeSetItem('connexo_team', JSON.stringify(team));
      }
      return true;
    } catch (err) {
      console.warn("⚠️ Error en el API al eliminar:", err.message);
      throw new Error("No se pudo eliminar el usuario en la base de datos: " + err.message);
    }
  },

  async getProfile(userId) {
    try {
      return await api.get(`/profiles/${userId}`);
    } catch(e) {
      const cached = localStorage.getItem('connexo_team');
      if (cached) {
         return JSON.parse(cached).find(t => t.id === userId) || null;
      }
      return null;
    }
  },

  // Super Admin → "entrar como" una cuenta de prueba, sin su contraseña.
  // Devuelve { user, token } de esa cuenta, o null si no existe.
  async impersonate(rawEmail) {
    try {
      return await api.post('/auth/impersonate', { email: rawEmail });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  },

  async certifyUser(userId) {
    try {
      await api.post(`/profiles/${userId}/certify`);
    } catch (err) {
      console.warn("⚠️ Usando LocalStorage para certifyUser:", err.message);
      const cached = localStorage.getItem('connexo_team') || '[]';
      let team = JSON.parse(cached);
      const idx = team.findIndex(t => t.id === userId || t.uid === userId);
      if (idx !== -1) {
        team[idx].is_certified = true;
        safeSetItem('connexo_team', JSON.stringify(team));
      } else {
        throw new Error('Usuario no encontrado en caché local al certificar');
      }
    }

    if (_currentUser && (_currentUser.id === userId || _currentUser.uid === userId)) {
      _currentUser.is_certified = true;
    }
    _metricsCache.clear(); // ⚡ Invalidad cache de métricas en tiempo real
    return true;
  },

  async getAllProfiles() {
    let remoteData = [];
    try {
      remoteData = (await api.get('/profiles')) || [];
    } catch (err) {
      console.warn("⚠️ Error en el API para getAllProfiles, usando solo LocalStorage:", err.message);
    }

    const cached = localStorage.getItem('connexo_team');
    if (cached) {
      const localTeam = JSON.parse(cached);

      // Purge zombies
      const updatedLocalTeam = localTeam.filter(l => {
         if (typeof l.id === 'string' && l.id.startsWith('profile-')) return true; // keep pure offline
         return remoteData.some(su => su.id === l.id); // keep if still in cloud
      });
      if (updatedLocalTeam.length !== localTeam.length) safeSetItem('connexo_team', JSON.stringify(updatedLocalTeam));

      remoteData = remoteData.map(su => {
        const localMatch = localTeam.find(l => l.id === su.id || l.email === su.email);
        if (localMatch && !su.sede_asignada && localMatch.sede_asignada) {
          return { ...su, sede_asignada: localMatch.sede_asignada };
        }
        return su;
      });

      localTeam.forEach(localUser => {
        if (!remoteData.some(su => su.id === localUser.id || su.email === localUser.email)) {
          remoteData.push(localUser);
        }
      });
    }
    return remoteData;
  },

  async updateProfile(userId, updates) {
    // Mismo criterio que en `addTeamMember`: si se edita el correo, se guarda
    // normalizado para que el login lo encuentre. Una clave nueva la hashea
    // el servidor.
    if (typeof updates.email === 'string') {
      updates = { ...updates, email: updates.email.trim().toLowerCase() };
    }
    try {
      const data = await api.patch(`/profiles/${userId}`, updates);
      _metricsCache.clear(); // ⚡ Invalidad cache de métricas en tiempo real
      return data;
    } catch (err) {
      // Un error de DATOS (correo duplicado, columna inexistente…) no se
      // arregla escribiendo en la caché local: hay que reportarlo tal cual
      // para que se pueda corregir. Al fallback solo se cae si falla la RED.
      if (!(err instanceof ApiError && err.isNetworkError)) throw new Error(err.message);
      console.warn("⚠️ Usando LocalStorage para updateProfile:", err.message);
      const cached = localStorage.getItem('connexo_team') || '[]';
      let team = JSON.parse(cached);
      const idx = team.findIndex(t => t.id === userId || t.uid === userId);
      if (idx !== -1) {
        team[idx] = { ...team[idx], ...updates };
        safeSetItem('connexo_team', JSON.stringify(team));
        _metricsCache.clear();
        return team[idx];
      }
      // Uno edita su PROPIO perfil sin estar en la caché de equipo (un vendedor
      // nunca se cachea a sí mismo): el cambio vale igual, lo persiste la sesión.
      _metricsCache.clear();
      return { id: userId, ...updates };
    }
  },

  // ─── CUMPLIMIENTO: términos, RUC y pagos con estado de factura ─────────────

  /** Registra la aceptación de los términos (fecha y versión) en el perfil. */
  async acceptTerms(userId, version) {
    const ahora = new Date().toISOString();
    try {
      await api.patch(`/profiles/${userId}`, { terms_accepted_at: ahora, terms_version: version });
      return { terms_accepted_at: ahora, terms_version: version, persisted: true };
    } catch (err) {
      // Sin red: se deja una marca local para no pedir la aceptación en bucle.
      // La fecha NO queda en la base.
      console.warn('⚠️ No se pudo guardar la aceptación de términos en la base:', err?.message);
      safeSetItem(`connexo_terms_${userId}`, JSON.stringify({ version, at: ahora }));
      return { terms_accepted_at: ahora, terms_version: version, persisted: false };
    }
  },

  /** Super Admin: RUC y aceptación de cada perfil → { [id]: {...} } (o null si falla). */
  async getCompliance() {
    try {
      const data = await api.get('/profiles/compliance');
      return Object.fromEntries((data || []).map(p => [p.id, p]));
    } catch (err) {
      console.warn('⚠️ getCompliance:', err?.message);
      return null;
    }
  },

  /** Pagos de un vendedor, del más reciente al más antiguo → { rows }. */
  async getPayouts(sellerId) {
    try {
      return { rows: (await api.get('/payouts', { seller_id: sellerId })) || [] };
    } catch (err) {
      console.warn('⚠️ getPayouts:', err?.message);
      return { rows: [] };
    }
  },

  createPayout(payout) {
    return api.post('/payouts', payout);
  },

  updatePayout(id, updates) {
    return api.patch(`/payouts/${id}`, updates);
  },

  async deletePayout(id) {
    await api.delete(`/payouts/${id}`);
    return true;
  },

  // ─── NOTIFICACIONES ────────────────────────────────────────────────────────
  // Cada aviso que se crea (desde la app o por una regla del servidor) dispara
  // la push y el tiempo real en el backend.
  // Degradan en silencio: si el API falla devuelven vacío en vez de romper la app.

  async getNotifications(userId, limit = 40) {
    if (!userId) return [];
    try {
      return (await api.get('/notifications', { userId, limit })) || [];
    } catch (err) {
      console.warn('⚠️ No se pudieron leer las notificaciones:', err.message);
      return [];
    }
  },

  /** Crea una notificación. `dedupeKey` evita repetir el mismo aviso. */
  async notify(userId, { type, title, body = null, url = null, data = {}, dedupeKey = null }) {
    if (!userId || !title) return null;
    try {
      const { notification } = await api.post('/notifications', {
        userId, type, title, body, url, data, dedupeKey,
      });
      return notification;
    } catch (err) {
      console.warn('⚠️ No se pudo crear la notificación:', err.message);
      return null;
    }
  },

  /** Igual que notify, pero a todos los super admins. */
  async notifySuperAdmins(payload, exceptUserId = null) {
    try {
      const { count } = await api.post('/notifications/super-admins', {
        ...payload,
        exceptUserId,
      });
      return count;
    } catch (err) {
      console.warn('⚠️ No se pudo notificar a los super admins:', err.message);
      return 0;
    }
  },

  async markNotificationsRead(userId) {
    if (!userId) return;
    try {
      await api.post('/notifications/read', { userId });
    } catch (err) {
      console.warn('⚠️ No se pudieron marcar como leídas:', err.message);
    }
  },

  // ─── GESTIÓN DE INVENTARIO (Real + LocalStorage Fallback) ──────────────────
  async getInventory(sedeContext = 'GLOBAL') {
    try {
      return (await api.get('/inventory', { sede: sedeContext })) || [];
    } catch (err) {
      console.warn("⚠️ No se pudo cargar inventario del API, usando LocalStorage fallback:", err.message);
      const cached = localStorage.getItem('connexo_inventory');
      let items = cached ? JSON.parse(cached) : [];

      const needsMigration = items.length === 0 || items.some(i => !i.sede_id || i.price === undefined || i.name.includes('Tarjetas NFC (')) || !items.some(it => it.category === 'PLAN');
      if (needsMigration) {
        const defaultInventory = [
          // Ecuador Items (sede-ec-1)
          { id: 'inv-ec-plan', name: 'Licencia de Plan Connexo (EC)', description: 'Licencia para activación del ecosistema de plan inteligente Connexo.', category: 'PLAN', stock_quantity: 5000, unit_type: 'LICENCIA', detail_packaging: 'Distribución Digital', price: 5.26, sede_id: 'sede-ec-1' },
          { id: 'inv-ec-nfc-negra', name: 'Tarjeta NFC Negra (EC)', description: 'Tarjeta inteligente de presentación premium negra con tecnología NFC.', category: 'NFC', stock_quantity: 500, unit_type: 'UNIDAD', detail_packaging: 'Empaque individual', price: 0.45, sede_id: 'sede-ec-1' },
          { id: 'inv-ec-nfc-blanca', name: 'Tarjeta NFC Blanca (EC)', description: 'Tarjeta inteligente de presentación estándar blanca con tecnología NFC.', category: 'NFC', stock_quantity: 500, unit_type: 'UNIDAD', detail_packaging: 'Empaque individual', price: 0.45, sede_id: 'sede-ec-1' },
          { id: 'inv-ec-pulsera', name: 'Pulsera NFC (EC)', description: 'Pulsera ergonómica y ajustable con chip NFC integrado.', category: 'NFC', stock_quantity: 300, unit_type: 'UNIDAD', detail_packaging: 'Bolsas protectoras', price: 5.50, sede_id: 'sede-ec-1' },
          { id: 'inv-ec-lector', name: 'Lector NFC (EC)', description: 'Lector/Grabador de mesa NFC para sincronización masiva.', category: 'NFC', stock_quantity: 50, unit_type: 'UNIDAD', detail_packaging: 'Caja sellada con cable USB', price: 80.00, sede_id: 'sede-ec-1' },
          { id: 'inv-ec-chips', name: 'Chips NFC (Paquete 100u) (EC)', description: 'Paquete de microchips NFC autoadhesivos pequeños.', category: 'NFC', stock_quantity: 1000, unit_type: 'UNIDAD', detail_packaging: 'Rollo sellado de 100 chips', price: 40.00, sede_id: 'sede-ec-1' },
          { id: 'inv-ec-caja', name: 'Caja / Empaque (EC)', description: 'Caja de presentación Kraft Premium para productos Connexo.', category: 'PACKAGING', stock_quantity: 200, unit_type: 'UNIDAD', detail_packaging: 'Caja rígida premium', price: 3.00, sede_id: 'sede-ec-1' },
          { id: 'inv-ec-impresion', name: 'Servicio de Impresión (EC)', description: 'Personalización y grabado de imagen corporativa sobre tarjeta NFC.', category: 'MERCH', stock_quantity: 400, unit_type: 'UNIDAD', detail_packaging: 'Acabado mate/brillante', price: 4.00, sede_id: 'sede-ec-1' },

          // Venezuela Items (sede-ve-1)
          { id: 'inv-ve-plan', name: 'Licencia de Plan Connexo (VE)', description: 'Licencia para activación del ecosistema de plan inteligente Connexo.', category: 'PLAN', stock_quantity: 2000, unit_type: 'LICENCIA', detail_packaging: 'Distribución Digital', price: 5.26, sede_id: 'sede-ve-1' },
          { id: 'inv-ve-nfc-negra', name: 'Tarjeta NFC Negra (VE)', description: 'Tarjeta inteligente de presentación premium negra con tecnología NFC.', category: 'NFC', stock_quantity: 150, unit_type: 'UNIDAD', detail_packaging: 'Empaque individual', price: 0.45, sede_id: 'sede-ve-1' },
          { id: 'inv-ve-nfc-blanca', name: 'Tarjeta NFC Blanca (VE)', description: 'Tarjeta inteligente de presentación estándar blanca con tecnología NFC.', category: 'NFC', stock_quantity: 150, unit_type: 'UNIDAD', detail_packaging: 'Empaque individual', price: 0.45, sede_id: 'sede-ve-1' },
          { id: 'inv-ve-pulsera', name: 'Pulsera NFC (VE)', description: 'Pulsera ergonómica y ajustable con chip NFC integrado.', category: 'NFC', stock_quantity: 80, unit_type: 'UNIDAD', detail_packaging: 'Bolsas protectoras', price: 5.50, sede_id: 'sede-ve-1' },
          { id: 'inv-ve-lector', name: 'Lector NFC (VE)', description: 'Lector/Grabador de mesa NFC para sincronización masiva.', category: 'NFC', stock_quantity: 20, unit_type: 'UNIDAD', detail_packaging: 'Caja sellada con cable USB', price: 80.00, sede_id: 'sede-ve-1' },
          { id: 'inv-ve-chips', name: 'Chips NFC (Paquete 100u) (VE)', description: 'Paquete de microchips NFC autoadhesivos pequeños.', category: 'NFC', stock_quantity: 250, unit_type: 'UNIDAD', detail_packaging: 'Rollo sellado de 100 chips', price: 40.00, sede_id: 'sede-ve-1' },
          { id: 'inv-ve-caja', name: 'Caja / Empaque (VE)', description: 'Caja de presentación Kraft Premium para productos Connexo.', category: 'PACKAGING', stock_quantity: 50, unit_type: 'UNIDAD', detail_packaging: 'Caja rígida premium', price: 3.00, sede_id: 'sede-ve-1' },
          { id: 'inv-ve-impresion', name: 'Servicio de Impresión (VE)', description: 'Personalización y grabado de imagen corporativa sobre tarjeta NFC.', category: 'MERCH', stock_quantity: 100, unit_type: 'UNIDAD', detail_packaging: 'Acabado mate/brillante', price: 4.00, sede_id: 'sede-ve-1' }
        ];
        safeSetItem('connexo_inventory', JSON.stringify(defaultInventory));
        items = defaultInventory;
      }

      if (sedeContext !== 'GLOBAL') {
        const expectedSedeId = sedeContext === 'Venezuela' ? 'sede-ve-1' : 'sede-ec-1';
        return items.filter(i => i.sede_id === expectedSedeId);
      }
      return items;
    }
  },

  async addInventoryItem(itemData) {
    const newItem = {
      name: itemData.name,
      description: itemData.description || '',
      category: itemData.category || 'NFC',
      stock_quantity: Number(itemData.stock_quantity) || 0,
      unit_type: itemData.unit_type || 'UNIDAD',
      detail_packaging: itemData.detail_packaging || '',
      price: Number(itemData.price) || 0,
      sede_id: itemData.sede_id || 'sede-ec-1'
    };
    try {
      return await api.post('/inventory', newItem);
    } catch (err) {
      console.warn("⚠️ Usando LocalStorage para agregar ítem:", err.message);
      const cached = localStorage.getItem('connexo_inventory') || '[]';
      const allItems = JSON.parse(cached);
      const localItem = { id: `inv-${Date.now()}`, ...newItem };
      allItems.push(localItem);
      safeSetItem('connexo_inventory', JSON.stringify(allItems));
      return localItem;
    }
  },

  async editInventoryItem(itemId, updates) {
    try {
      return await api.patch(`/inventory/${itemId}`, updates);
    } catch (err) {
      console.warn("⚠️ Usando LocalStorage para editar ítem:", err.message);
      const items = await this.getInventory();
      const idx = items.findIndex(i => i.id === itemId);
      if (idx !== -1) {
        items[idx] = { ...items[idx], ...updates };
        safeSetItem('connexo_inventory', JSON.stringify(items));
        return items[idx];
      }
      throw new Error('Producto no encontrado en caché local');
    }
  },

  async deleteInventoryItem(itemId) {
    try {
      await api.delete(`/inventory/${itemId}`);
      return true;
    } catch (err) {
      console.warn("⚠️ Usando LocalStorage para eliminar ítem:", err.message);
      const items = await this.getInventory();
      const filtered = items.filter(i => i.id !== itemId);
      safeSetItem('connexo_inventory', JSON.stringify(filtered));
      return true;
    }
  },

  async updateInventoryStock(itemId, quantity, type = 'add') {
    try {
      return await api.post(`/inventory/${itemId}/stock`, { quantity: Number(quantity), type });
    } catch (err) {
      console.warn("⚠️ Usando LocalStorage para actualizar stock:", err.message);
      const items = await this.getInventory();
      const idx = items.findIndex(i => i.id === itemId);
      if (idx !== -1) {
        let newStock = items[idx].stock_quantity;
        if (type === 'add') newStock += Number(quantity);
        if (type === 'set') newStock = Number(quantity);
        if (type === 'sub') {
          if (newStock < quantity) throw new Error('Stock insuficiente');
          newStock -= Number(quantity);
        }
        items[idx].stock_quantity = newStock;
        safeSetItem('connexo_inventory', JSON.stringify(items));
        return items[idx];
      }
      throw new Error('Producto no encontrado en caché local');
    }
  },

  async createInventoryRequest(distributorId, itemsList, notes = '') {
    try {
      // items: Array de { product_id, quantity, product_name }
      return await api.post('/inventory-requests', { distributorId, items: itemsList, notes });
    } catch (err) {
      console.warn("⚠️ Usando LocalStorage para solicitar stock:", err.message);
      const requests = await this.getInventoryRequests();
      const newReq = {
        id: `req-${Date.now()}`,
        distributor_id: distributorId,
        items: itemsList,
        status: 'PENDING',
        notes: notes,
        created_at: new Date().toISOString()
      };
      requests.push(newReq);
      localStorage.setItem('connexo_inventory_requests', JSON.stringify(requests));
      return newReq;
    }
  },

  async getInventoryRequests(distributorId = null) {
    try {
      return (await api.get('/inventory-requests', { distributorId })) || [];
    } catch (err) {
      console.warn("⚠️ Cargar solicitudes usando LocalStorage fallback:", err.message);
      const cached = localStorage.getItem('connexo_inventory_requests');
      const reqs = cached ? JSON.parse(cached) : [];
      if (distributorId) {
        return reqs.filter(r => r.distributor_id === distributorId);
      }
      return reqs;
    }
  },

  async updateRequestStatus(requestId, status) {
    try {
      // El servidor cambia el estado y, si se aprueba por primera vez,
      // descuenta el stock de cada producto del pedido.
      return await api.patch(`/inventory-requests/${requestId}/status`, { status });
    } catch (err) {
      console.warn("⚠️ Usando LocalStorage para actualizar estado del pedido:", err.message);
      const requests = localStorage.getItem('connexo_inventory_requests');
      const reqs = requests ? JSON.parse(requests) : [];
      const idx = reqs.findIndex(r => r.id === requestId);
      if (idx !== -1) {
        if (status === 'APPROVED' && reqs[idx].status !== 'APPROVED') {
          for (const item of reqs[idx].items) {
            await this.updateInventoryStock(item.product_id, item.quantity, 'sub');
          }
        }
        reqs[idx].status = status;
        localStorage.setItem('connexo_inventory_requests', JSON.stringify(reqs));
        return reqs[idx];
      }
      throw new Error('Pedido no encontrado en caché local');
    }
  },

  async getAcademyCourses() {
    try {
      const data = await api.get('/academy/courses');
      if (data && data.length > 0) return data;
    } catch (e) {
      // Ignore
    }
    const cached = localStorage.getItem('connexo_academy_courses');
    if (cached) return JSON.parse(cached);

    // Default initial academy materials
    const defaultCourses = [
      {
        id: '1',
        title: "Fundamentos del Ecosistema",
        type: "video",
        url: "https://www.youtube.com/embed/dQw4w9WgXcQ",
        duration: "15 min",
        description: "Aprende los principios básicos del funcionamiento del hardware NFC y la plataforma de Connexo."
      },
      {
        id: '2',
        title: "Técnicas de Cierre Efectivo",
        type: "document",
        url: "https://example.com/guia-ventas-connexo.pdf",
        duration: "25 min",
        description: "Guía maestra en PDF sobre objeciones de clientes y cómo colocar suscripciones recurrentes PRO y ULTRA."
      },
      {
        id: '3',
        title: "Examen de Certificación de Producto",
        type: "quiz",
        duration: "10 min",
        description: "Responde este cuestionario interactivo de 3 preguntas para obtener tu certificación de producto y activar tus comisiones.",
        questions: [
          {
            question: "¿Cuál es el beneficio principal de la cuenta ULTRA para un cliente?",
            options: [
              "No tiene ningún beneficio relevante",
              "Mayor comisión y herramientas avanzadas de bio con IA",
              "Solo un color de perfil diferente"
            ],
            answer: 1
          },
          {
            question: "¿Qué rol tiene asignado un distribuidor en la jerarquía de red de Connexo?",
            options: [
              "No puede tener vendedores a su cargo",
              "Vender directamente sin construir red",
              "Crear y expandir una red de vendedores ganando comisiones por volumen"
            ],
            answer: 2
          },
          {
            question: "¿Por qué es importante priorizar la venta de planes recurrentes?",
            options: [
              "Para asegurar ingresos constantes y retención de clientes SaaS",
              "No tiene importancia, solo importa el hardware",
              "Es obligatorio por ley"
            ],
            answer: 0
          }
        ]
      }
    ];
    localStorage.setItem('connexo_academy_courses', JSON.stringify(defaultCourses));
    return defaultCourses;
  },

  async saveAcademyCourses(courses) {
    try {
      await api.put('/academy/courses', courses);
    } catch (e) {
      // Ignore
    }
    localStorage.setItem('connexo_academy_courses', JSON.stringify(courses));
  },

  async purgeAllData() {
    try {
      // Borra todas las ventas, pedidos y perfiles salvo el del admin maestro.
      await api.post('/admin/purge');
    } catch (e) {
      console.warn("API purge error:", e);
    }

    _metricsCache.clear(); // ⚡ Invalidad cache de métricas en tiempo real
    await this.purgeLocalCaches();
    return true;
  },

  // ─── GESTIÓN DE SEDES (Real + LocalStorage Fallback) ──────────────────
  async getSedes() {
    try {
      return (await api.get('/sedes')) || [];
    } catch (err) {
      console.warn("⚠️ No se pudo cargar sedes del API, usando LocalStorage fallback:", err.message);
      const cached = localStorage.getItem('connexo_sedes');
      if (cached) return JSON.parse(cached);

      const defaultSedes = [
        { id: 'sede-ec-1', nombre_sede: 'Sede Quito', pais: 'Ecuador', created_at: new Date().toISOString() },
        { id: 'sede-ve-1', nombre_sede: 'Sede Caracas', pais: 'Venezuela', created_at: new Date().toISOString() }
      ];
      localStorage.setItem('connexo_sedes', JSON.stringify(defaultSedes));
      return defaultSedes;
    }
  },

  async addSede(sedeData) {
    try {
      return await api.post('/sedes', { nombre_sede: sedeData.nombre_sede, pais: sedeData.pais });
    } catch (err) {
      console.warn("⚠️ Usando LocalStorage para agregar sede:", err.message);
      const sedes = await this.getSedes();
      const newSede = {
        id: `sede-${Date.now()}`,
        nombre_sede: sedeData.nombre_sede,
        pais: sedeData.pais,
        created_at: new Date().toISOString()
      };
      sedes.push(newSede);
      localStorage.setItem('connexo_sedes', JSON.stringify(sedes));
      return newSede;
    }
  },

  // `userEmail` se conserva en la firma; el servidor valida con la sesión.
  // eslint-disable-next-line no-unused-vars
  async deleteSede(sedeId, userEmail) {
    try {
      await api.delete(`/sedes/${sedeId}`);
      return true;
    } catch (err) {
      // Solo el Master Admin puede eliminar: ese rechazo no cae al respaldo local.
      if (err instanceof ApiError && err.status === 403) throw new Error(err.message);
      console.warn("⚠️ Usando LocalStorage para eliminar sede:", err.message);
      const sedes = await this.getSedes();
      const filtered = sedes.filter(s => s.id !== sedeId);
      localStorage.setItem('connexo_sedes', JSON.stringify(filtered));
      return true;
    }
  },

  async seedCompleteScenario(adminId) {
    // Purga y siembra el escenario completo en el servidor.
    const result = await api.post('/admin/seed-scenario', { adminId: adminId || null });
    await this.purgeLocalCaches();
    _metricsCache.clear();
    return result;
  },

  /**
   * Limpia LocalStorage preservando la sesión del admin (y su token),
   * avatars/insignias, el INVENTARIO/STOCK actual, las SEDES y el contexto de sede.
   */
  async purgeLocalCaches() {
    const keysToPreserve = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && (
        key === 'connexo_session' ||
        key === 'connexo_token' ||
        key === 'connexo_inventory' ||
        key === 'connexo_sedes' ||
        key === 'connexo_selected_sede_context' ||
        key.startsWith('connexo_avatar_') ||
        key.startsWith('connexo_badges_')
      )) {
        keysToPreserve[key] = localStorage.getItem(key);
      }
    }
    localStorage.clear();
    Object.keys(keysToPreserve).forEach(key => localStorage.setItem(key, keysToPreserve[key]));
  },
};
