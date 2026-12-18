/*
 * ============================================================================
 # Kaudal Firme — Módulo de Autenticación Empresarial
 # session.js
 # ============================================================================
 # Gestión de sesiones: expiración, inactividad, persistencia en sessionStorage
 # (no localStorage: se cierra al cerrar la pestaña/navegador).
 #
 # Principios de seguridad aplicados:
 #  - La sesión tiene TTL (time-to-live) absoluto configurable.
 #  - Se renueva la marca de última actividad en cada interacción del usuario.
 #  - Si expira (por tiempo o inactividad), se cierra sesión automáticamente.
 #  - Nunca se guardan contraseñas ni hashes en el cliente.
 #  - Los datos de sesión viajan solo en sessionStorage (ámbito de pestaña).
 # ============================================================================
 */

 const SESSION_KEY = 'kaudal_firme_session';
 const ACTIVITY_EVENTS = ['mousedown', 'keydown', 'scroll', 'touchstart', 'click'];

 export class SessionManager {
   /**
    * @param {object} opts
    * @param {number} opts.ttlMinutes          Tiempo de vida de la sesión en minutos (por defecto 480 = 8h)
    * @param {number} opts.inactivityMinutes   Tiempo de inactividad para cerrar sesión (por defecto 30)
    * @param {function} opts.onExpire          Callback al expirar la sesión
    * @param {function} opts.onWarn            Callback cuando faltan pocos minutos para expirar
    */
   constructor({ ttlMinutes = 480, inactivityMinutes = 30, onExpire, onWarn } = {}) {
     this.ttlMinutes = ttlMinutes;
     this.inactivityMinutes = inactivityMinutes;
     this.onExpire = onExpire || (() => {});
     this.onWarn = onWarn || (() => {});
     this.timer = null;
     this.warnTimer = null;
     this.idleCheck = null;
     this.activityHandler = null;
     this.user = null;
     this.startedAt = null;
     this.expiresAt = null;
     this.lastActivity = null;

     this._init();
   }

   /* ------------------------------------------------------------------ */
   _init() {
     this._restore();
     if (this.isValid()) {
       this._startTimers();
       this._bindActivity();
     } else {
       this.clear();
     }
   }

   /* ------------------------------------------------------------------ */
   /* Inicia una sesión nueva tras un login exitoso                      */
   /* ------------------------------------------------------------------ */
   start(user, customTtlMinutes = null) {
     const now = Date.now();
     const ttlMs = (customTtlMinutes || this.ttlMinutes) * 60 * 1000;
     this.user = {
       uid: user.uid,
       email: user.email,
       displayName: user.displayName || '',
       role: user.role || 'viewer',
       permissions: user.permissions || [],
       photoURL: user.photoURL || null,
       emailVerified: user.emailVerified || false,
       createdAt: user.createdAt || now
     };
     this.startedAt = now;
     this.lastActivity = now;
     this.expiresAt = now + ttlMs;

     this._persist();
     this._startTimers();
     this._bindActivity();
     return { ...this.user };
   }

   /* ------------------------------------------------------------------ */
   /* Renueva la marca de última actividad (llamar en eventos del usuario) */
   /* ------------------------------------------------------------------ */
   touch() {
     if (!this.user) return;
     this.lastActivity = Date.now();
     this._persist();
   }

   /* ------------------------------------------------------------------ */
   isValid() {
     if (!this.user || !this.expiresAt || !this.lastActivity) return false;
     const now = Date.now();
     // Expiró por tiempo absoluto o por inactividad
     if (now > this.expiresAt) return false;
     if (now - this.lastActivity > this.inactivityMinutes * 60 * 1000) return false;
     return true;
   }

   /* ------------------------------------------------------------------ */
   getUser() {
     return this.isValid() ? { ...this.user } : null;
   }

   isAuthenticated() {
     return this.isValid();
   }

   /* ------------------------------------------------------------------ */
   /* Cierra sesión y limpia todo                                        */
   /* ------------------------------------------------------------------ */
   end() {
     this._stopTimers();
     this.clear();
   }

   clear() {
     this._stopTimers();
     this.user = null;
     this.startedAt = null;
     this.expiresAt = null;
     this.lastActivity = null;
     try { sessionStorage.removeItem(SESSION_KEY); } catch (e) {}
   }

   /* ------------------------------------------------------------------ */
   /* Tiempo restante de sesión (minutos) — útil para mostrar cuenta atrás */
   /* ------------------------------------------------------------------ */
   timeRemainingMinutes() {
     if (!this.expiresAt) return 0;
     const remaining = Math.ceil((this.expiresAt - Date.now()) / 60000);
     return remaining > 0 ? remaining : 0;
   }

   /* Tiempo restante de inactividad (minutos) */
   inactivityRemainingMinutes() {
     if (!this.lastActivity) return 0;
     const remaining = Math.ceil((this.lastActivity + this.inactivityMinutes * 60 * 1000 - Date.now()) / 60000);
     return remaining > 0 ? remaining : 0;
   }

   /* ------------------------------------------------------------------ */
   /* Internos                                                           */
   /* ------------------------------------------------------------------ */
   _persist() {
     try {
       const payload = {
         user: this.user,
         startedAt: this.startedAt,
         expiresAt: this.expiresAt,
         lastActivity: this.lastActivity,
         ttlMinutes: this.ttlMinutes,
         inactivityMinutes: this.inactivityMinutes
       };
       sessionStorage.setItem(SESSION_KEY, JSON.stringify(payload));
     } catch (e) {
       // sessionStorage no disponible (modo privado); la sesión vive solo en memoria
     }
   }

   _restore() {
     try {
       const raw = sessionStorage.getItem(SESSION_KEY);
       if (!raw) return;
       const p = JSON.parse(raw);
       this.user = p.user || null;
       this.startedAt = p.startedAt || null;
       this.expiresAt = p.expiresAt || null;
       this.lastActivity = p.lastActivity || null;
       this.ttlMinutes = p.ttlMinutes || this.ttlMinutes;
       this.inactivityMinutes = p.inactivityMinutes || this.inactivityMinutes;
     } catch (e) {
       this.clear();
     }
   }

   _startTimers() {
     this._stopTimers();

     // Temporizador de expiración absoluta
     const msToExpire = Math.max(0, this.expiresAt - Date.now());
     this.timer = setTimeout(() => {
       this.onExpire('sesión expirada por tiempo');
       this.end();
     }, msToExpire);

     // Temporizador de advertencia (2 minutos antes)
     const warnMs = Math.max(0, this.expiresAt - Date.now() - 2 * 60 * 1000);
     this.warnTimer = setTimeout(() => {
       if (this.onWarn) this.onWarn();
     }, warnMs);

     // Revisión periódica de inactividad cada 60s
     this.idleCheck = setInterval(() => {
       if (this.user && !this.isValid()) {
         this.onExpire('sesión expirada por inactividad');
         this.end();
       }
     }, 60 * 1000);
   }

   _stopTimers() {
     if (this.timer) clearTimeout(this.timer);
     if (this.warnTimer) clearTimeout(this.warnTimer);
     if (this.idleCheck) clearInterval(this.idleCheck);
     this.timer = null;
     this.warnTimer = null;
     this.idleCheck = null;
   }

   _bindActivity() {
     const handler = () => this.touch();
     this.activityHandler = handler;
     ACTIVITY_EVENTS.forEach((ev) => {
       window.addEventListener(ev, handler, { passive: true });
     });
   }

   _unbindActivity() {
     if (this.activityHandler) {
       ACTIVITY_EVENTS.forEach((ev) => {
         window.removeEventListener(ev, this.activityHandler);
       });
       this.activityHandler = null;
     }
   }
 }
