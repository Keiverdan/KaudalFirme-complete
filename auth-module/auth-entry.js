/*
 * ============================================================================
 # Kaudal Firme — Módulo de Autenticación Empresarial
 # auth-entry.js
 # ============================================================================
 # Punto de entrada. Inicializa AuthService, SessionManager y PermissionManager,
 # y los expone en window.KF.Auth, window.KF.AuthUI, window.KF.AuthGuard,
 # window.KF.Permissions para que "mi app" los use directamente.
 #
 # Cómo cargar en index.html (después de js/app.js):
 #
 #   <script type="module" src="auth-module/auth-entry.js"></script>
 #
 # Luego en app.js puedes hacer:
 #   const { Auth, AuthUI, AuthGuard, Permissions } = window.KF;
 # ============================================================================

 import { AuthService } from './auth-service.js';
 import { AuthUI } from './auth-ui.js';
 import { AuthGuard, AuthGuardInstance } from './auth-guard.js';
 import { PermissionManager, PERMISSIONS, ROLES, ROUTE_PERMISSIONS, DEFAULT_ROLE } from './permissions.js';

 /* ------------------------------------------------------------------ */
 // Instancia única del servicio de autenticación
 /* ------------------------------------------------------------------ */
 export const Auth = new AuthService({
   sessionTtlMinutes: 480,          // 8 horas
   sessionInactivityMinutes: 30,    // 30 min de inactividad
   maxFailedAttempts: 5,
   lockoutMinutes: 15,
   registrationOpenByDefault: false,
   defaultRole: 'viewer'
 });

 /* ------------------------------------------------------------------ */
 // Exportar al ámbito global (window.KF)
 /* ------------------------------------------------------------------ */
 if (typeof window !== 'undefined') {
   window.KF = window.KF || {};
   window.KF.Auth = Auth;
   window.KF.AuthUI = AuthUI;
   window.KF.AuthGuard = AuthGuard;
   window.KF.AuthGuardInstance = AuthGuardInstance;
   window.KF.Permissions = {
     PermissionManager,
     PERMISSIONS,
     ROLES,
     ROUTE_PERMISSIONS,
     DEFAULT_ROLE
   };

   // Marcar para saber que el módulo está listo
   window.KF.authModuleReady = true;
   console.info('[KF Auth] Módulo de autenticación cargado (modo:', Auth.mode ? Auth.mode : 'desconocido', ')');
 }