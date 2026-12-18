/*
 * ============================================================================
 # Kaudal Firme — Integración de Autenticación con "mi app"
 # integration/auth-bootstrap.js
 # ============================================================================
 # Capa de integración NO INVASIVA: conecta el módulo de autenticación
 # (auth-module/) con Kaudal Firme sin reescribir app.js ni index.html.
 #
 # Qué hace:
 #  1. Espera a que window.KF.Auth esté listo.
 #  2. Si no hay sesión válida: oculta .app-shell y muestra #auth-overlay con login.
 #     -> EL LOGIN ES LA PRIMERA VISTA.
 #  3. Al iniciar sesión: muestra la app, renderiza el usuario en el topbar y cierra el overlay.
 #  4. Protege switchTab (pestañas/rutas) según permisos.
 #  5. Al expirar la sesión o cerrar sesión: vuelve al overlay de login.
 #
 # Cómo usarlo (en index.html, DESPUÉS de js/app.js y auth-module/auth-entry.js):
 #
 #   <script src="integration/auth-bootstrap.js"></script>
 #
 # No necesitas editar app.js. Las operaciones sensibles (guardar producto,
 # registrar venta, exportar, etc.) se pueden proteger envolviéndolas con
 # AuthGuard.guardOperation en app.js (ver integration/auth-operations.js).
 # ============================================================================

 (function () {
   'use strict';

   /* ------------------------------------------------------------------ */
   // Espera a que el módulo de auth esté disponible
   /* ------------------------------------------------------------------ */
   function waitForAuth() {
     return new Promise((resolve) => {
       const check = () => {
         if (window.KF && window.KF.Auth && window.KF.AuthUI) {
           resolve(window.KF);
         } else {
           setTimeout(check, 60);
         }
       };
       check();
     });
   }

   /* ------------------------------------------------------------------ */
   // Referencias del DOM
   /* ------------------------------------------------------------------ */
   let appShell = null;
   let authOverlay = null;

   function ensureOverlay() {
     if (authOverlay) return authOverlay;
     authOverlay = document.getElementById('auth-overlay');
     if (!authOverlay) {
       authOverlay = document.createElement('div');
       authOverlay.id = 'auth-overlay';
       authOverlay.className = '';
       document.body.appendChild(authOverlay);
     }
     return authOverlay;
   }

   function ensureAppShell() {
     if (!appShell) appShell = document.querySelector('.app-shell');
     return appShell;
   }

   /* ------------------------------------------------------------------ */
   // Mostrar / ocultar app según sesión
   /* ------------------------------------------------------------------ */
   function showApp() {
     const shell = ensureAppShell();
     if (shell) shell.style.display = '';
     const ov = ensureOverlay();
     if (ov) ov.classList.add('hidden');
   }

   function hideApp() {
     const shell = ensureAppShell();
     if (shell) shell.style.display = 'none';
     const ov = ensureOverlay();
     if (ov) ov.classList.remove('hidden');
   }

   /* ------------------------------------------------------------------ */
   // Renderizar usuario en el topbar
   /* ------------------------------------------------------------------ */
   function escapeHtml(str) {
     return String(str ?? '').replace(/[&<>"']/g, (m) => ({
       '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
     }[m]));
   }

   function renderUserInTopbar(user) {
     const topbarActions = document.querySelector('.topbar-actions');
     if (!topbarActions) return;
     // Evitar duplicar
     const existing = document.getElementById('kf-app-user-block');
     if (existing) existing.remove();

     const block = document.createElement('div');
     block.id = 'kf-app-user-block';
     block.className = 'kf-app-user';
     const initials = (user.displayName || user.email || 'U')
       .split(/[\s@.]+/).map((p) => p[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || 'U';
     block.innerHTML = `
       <div class="kf-app-user-avatar">${initials}</div>
       <div>
         <div class="kf-app-user-name">${escapeHtml(user.displayName || user.email)}</div>
         <div class="kf-app-user-role">${(window.KF.Permissions.ROLES[user.role] || {}).label || user.role}</div>
       </div>
       <button type="button" id="kf-app-user-signout" class="kf-app-user-signout" title="Cerrar sesión">Salir</button>
       ${window.KF.Auth.mode === 'mock' ? '<span class="kf-dev-badge">Modo desarrollo</span>' : ''}
     `;
     block.querySelector('#kf-app-user-signout').addEventListener('click', handleLogout);
     topbarActions.prepend(block);
   }

   function removeUserFromTopbar() {
     const block = document.getElementById('kf-app-user-block');
     if (block) block.remove();
   }

   /* ------------------------------------------------------------------ */
   // Manejo de login
   /* ------------------------------------------------------------------ */
   let loginContainer = null;

   async function handleLogin() {
     const ov = ensureOverlay();
     ov.innerHTML = ''; // limpiar
     loginContainer = document.createElement('div');
     ov.appendChild(loginContainer);

     window.KF.AuthUI.renderLoginModal({
       container: loginContainer,
       mode: 'login',
       onSuccess: async (user) => {
         await onAuthenticated(user);
       }
     });

     // Si el registro público está abierto, el enlace "crear cuenta" lleva al registro
     // Si está cerrado, solo un admin puede crear usuarios tras autenticarse.
   }

   async function onAuthenticated(user) {
     window.KF.Auth.session.touch();
     showApp();
     renderUserInTopbar(user);
     // Refrescar vistas de la app una vez autenticado
     if (typeof window.refreshAllViews === 'function') {
       setTimeout(() => window.refreshAllViews(), 100);
     }
   }

   /* ------------------------------------------------------------------ */
   // Cerrar sesión
   /* ------------------------------------------------------------------ */
   async function handleLogout() {
     await window.KF.Auth.logout();
     removeUserFromTopbar();
     hideApp();
     // Esperar un poco y volver a mostrar el overlay de login
     setTimeout(() => {
       ensureOverlay().classList.remove('hidden');
       handleLogin();
     }, 150);
   }

   /* ------------------------------------------------------------------ */
   // Proteger switchTab (rutas/pestañas)
   /* ------------------------------------------------------------------ */
   function protectSwitchTab() {
     const originalSwitchTab = window.switchTab;
     if (!originalSwitchTab) return;
     window.switchTab = function (tabId) {
       const user = window.KF.Auth.getCurrentUser();
       if (!user) {
         window.KF.AuthUI.showAuthToast('Debes iniciar sesión para acceder a esta sección.', 'error');
         return;
       }
       const perms = window.KF.Permissions;
       const required = perms.ROUTE_PERMISSIONS[tabId];
       if (required) {
         const pm = new perms.PermissionManager();
         if (!pm.can(user, required)) {
           window.KF.AuthUI.showAuthToast('No tienes permisos para acceder a esta sección.', 'error');
           return;
         }
       }
       return originalSwitchTab.call(this, tabId);
     };
   }

   /* ------------------------------------------------------------------ */
   // Inicialización
   /* ------------------------------------------------------------------ */
   async function init() {
     try {
       const KF = await waitForAuth();
       const Auth = KF.Auth;
       const AuthUI = KF.AuthUI;

       // Escuchar cambios de sesión (login, logout, expiración)
       Auth.onAuthStateChanged(async (user) => {
         if (user) {
           await onAuthenticated(user);
         } else {
           removeUserFromTopbar();
           hideApp();
           handleLogin();
         }
       });

       // Estado inicial
       if (Auth.isAuthenticated()) {
         const user = Auth.getCurrentUser();
         if (user) {
           await onAuthenticated(user);
         } else {
           hideApp();
           handleLogin();
         }
       } else {
         // Por defecto: login es la primera vista, app oculta
         hideApp();
         handleLogin();
       }

       // Proteger pestañas según permisos
       protectSwitchTab();

     } catch (err) {
       console.error('[KF Bootstrap] Error inicializando integración de auth:', err);
       // En caso de error, mostrar login para no dejar la app desprotegida
       try { hideApp(); handleLogin(); } catch (e) {}
     }
   }

   // Ejecutar cuando el DOM esté listo
   if (document.readyState === 'loading') {
     document.addEventListener('DOMContentLoaded', init);
   } else {
     init();
   }
 })();