/*
 * ============================================================================
 # Kaudal Firme — Módulo de Autenticación Empresarial
 # auth-guard.js
 # ============================================================================
 # Protección de rutas y operaciones.
 #
 # Úsalo para envolver funciones de "mi app" y exigir autenticación / permiso
 # antes de ejecutarlas. Ejemplo:
 #
 #   const saveProductGuarded = AuthGuard.guardOperation('inventory:write', saveProduct);
 #
 # Y para proteger vistas (rutas):
 #
 #   switchTab = AuthGuard.guardRoute(switchTab);
 # ============================================================================*/

 import { PERMISSIONS } from './permissions.js';

 /* ------------------------------------------------------------------ */
 // Mapa operación de la app -> permiso requerido
 // Personalízalo según tus necesidades.
 /* ------------------------------------------------------------------ */
 export const OPERATION_PERMISSIONS = {
   // Inventario
   saveProduct: PERMISSIONS.INVENTORY_WRITE,
   editProduct: PERMISSIONS.INVENTORY_WRITE,
   deleteProduct: PERMISSIONS.INVENTORY_DELETE,
   openRestockModal: PERMISSIONS.INVENTORY_RESTOCK,
   submitRestock: PERMISSIONS.INVENTORY_RESTOCK,
   renderInventory: PERMISSIONS.INVENTORY_READ,

   // Ventas
   registerSale: PERMISSIONS.SALES_WRITE,
   deleteSale: PERMISSIONS.SALES_DELETE,
   renderSalesHistory: PERMISSIONS.SALES_READ,

   // Historial / compras
   renderPurchaseHistory: PERMISSIONS.INVENTORY_READ,
   renderMarginFlowAnalysis: PERMISSIONS.REPORTS_READ,
   renderDailyCashFlow: PERMISSIONS.REPORTS_READ,
   renderPurchaseDateComparison: PERMISSIONS.REPORTS_READ,
   renderRateHistoryView: PERMISSIONS.RATES_READ,
   saveCustomDateRate: PERMISSIONS.RATES_WRITE,
   deleteDateRate: PERMISSIONS.RATES_WRITE,

   // Capital
   registerCapitalMovement: PERMISSIONS.CAPITAL_WRITE,
   deleteCapitalMovement: PERMISSIONS.CAPITAL_WRITE,
   renderCapitalSection: PERMISSIONS.CAPITAL_READ,

   // Exportación / respaldo
   exportToExcel: PERMISSIONS.REPORTS_EXPORT,
   exportToJSON: PERMISSIONS.REPORTS_EXPORT,
   importFromJSON: PERMISSIONS.REPORTS_EXPORT,
   saveBusinessProfile: PERMISSIONS.SETTINGS_WRITE,

   // Tasa de cambio
   commitRateForSelectedDate: PERMISSIONS.RATES_WRITE,
   setExchangeRateForDate: PERMISSIONS.RATES_WRITE
 };

 /* ------------------------------------------------------------------ */
 // Clase AuthGuard
 /* ------------------------------------------------------------------ */
 export class AuthGuard {
   constructor({ auth, redirectToLogin = null } = {}) {
     this.auth = auth; // instancia de AuthService
     this.redirectToLogin = redirectToLogin;
   }

   /* ------------------------------------------------------------------ */
   // Comprueba auth y lanza error si no cumple
   /* ------------------------------------------------------------------ */
   requireAuth() {
     if (!this.auth || !this.auth.isAuthenticated()) {
       const err = new Error('AUTH_REQUIRED');
       err.message = 'Debes iniciar sesión para continuar.';
       err.code = 'AUTH_REQUIRED';
       throw err;
     }
   }

   requirePermission(permission) {
     this.requireAuth();
     if (!this.auth.hasPermission(permission)) {
       const err = new Error('AUTH_FORBIDDEN');
       err.message = 'No tienes permisos para realizar esta acción.';
       err.code = 'AUTH_FORBIDDEN';
       err.permission = permission;
       throw err;
     }
     return true;
   }

   /* ------------------------------------------------------------------ */
   // Envuelve una operación (función) exigiendo un permiso
   /* ------------------------------------------------------------------ */
   guardOperation(permission, fn) {
     return async (...args) => {
       try {
         this.requirePermission(permission);
         return await fn(...args);
       } catch (err) {
         if (err.code === 'AUTH_REQUIRED' || err.code === 'AUTH_FORBIDDEN') {
           throw err;
         }
         throw err;
       }
     };
   }

   /* ------------------------------------------------------------------ */
   // Protege una ruta / pestaña de la app
   /* ------------------------------------------------------------------ */
   guardRoute(route) {
     const permission = (window.KF && window.KF.Permissions && window.KF.Permissions.ROUTE_PERMISSIONS)
       ? window.KF.Permissions.ROUTE_PERMISSIONS[route]
       : null;
     return () => {
       if (!this.auth || !this.auth.isAuthenticated()) {
         this._handleUnauth(route);
         return false;
       }
       if (permission && !this.auth.hasPermission(permission)) {
         this._handleForbidden(route, permission);
         return false;
       }
       return true;
     };
   }

   /* ------------------------------------------------------------------ */
   // Decorador para funciones existentes de app.js
   // Uso: window.saveProduct = AuthGuard.guard('inventory:write', originalSaveProduct);
   /* ------------------------------------------------------------------ */
   guard(permission, fn) {
     return this.guardOperation(permission, fn);
   }

   /* ------------------------------------------------------------------ */
   // Manejo de acceso denegado
   /* ------------------------------------------------------------------ */
   _handleUnauth(route) {
     console.warn(`[KF Guard] Ruta '${route}' requiere autenticación.`);
     if (this.redirectToLogin) {
       this.redirectToLogin(route);
     } else if (typeof window.KF?.AuthUI?.showAuthToast === 'function') {
       window.KF.AuthUI.showAuthToast('Debes iniciar sesión para acceder a esta sección.', 'error');
     }
   }

   _handleForbidden(route, permission) {
     console.warn(`[KF Guard] Ruta '${route}' requiere permiso '${permission}'.`);
     if (typeof window.KF?.AuthUI?.showAuthToast === 'function') {
       window.KF.AuthUI.showAuthToast('No tienes permisos para acceder a esta sección.', 'error');
     }
   }
 }

 export const AuthGuardInstance = new AuthGuard();
