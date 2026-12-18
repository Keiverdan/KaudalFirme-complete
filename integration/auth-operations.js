/*
 * ============================================================================
 # Kaudal Firme — Protección de operaciones de app.js
 # integration/auth-operations.js
 # ============================================================================
 # ESTE ARCHIVO ENVUELVE las funciones globales de js/app.js con AuthGuard para
 # exigir autenticación y permisos antes de ejecutarlas.
 #
 # Cárgalo DESPUÉS de js/app.js, auth-module/auth-entry.js y
 # integration/auth-bootstrap.js.
 #
 # Ejemplo de inclusión en index.html (antes de </body>):
 #
 #   <script src="js/app.js"></script>
 #   <script type="module" src="auth-module/auth-entry.js"></script>
 #   <script src="integration/auth-bootstrap.js"></script>
 #   <script src="integration/auth-operations.js"></script>
 #
 # Las operaciones protegidas lanzan errores AUTH_REQUIRED o AUTH_FORBIDDEN si
 # el usuario no tiene permiso. auth-bootstrap ya muestra un toast amigable.
 # ============================================================================*/

 (function () {
   'use strict';

   function waitForKF() {
     return new Promise((resolve) => {
       const check = () => {
         if (window.KF && window.KF.Auth && window.KF.AuthGuard && window.KF.Permissions) {
           resolve(window.KF);
         } else {
           setTimeout(check, 60);
         }
       };
       check();
     });
   }

   async function init() {
     try {
       const KF = await waitForKF();
       const { Auth, AuthGuard, Permissions } = KF;
       const pm = new Permissions.PermissionManager();
       const guard = new AuthGuard({ auth: Auth });

       // Helper: envolver una función global de app.js si existe
       function protect(name, permission) {
         if (typeof window[name] === 'function') {
           const original = window[name];
           window[name] = guard.guardOperation(permission, original);
         }
       }

       // Proteger operaciones de escritura del inventario
       protect('saveProduct', Permissions.PERMISSIONS.INVENTORY_WRITE);
       protect('deleteProduct', Permissions.PERMISSIONS.INVENTORY_DELETE);
       protect('openRestockModal', Permissions.PERMISSIONS.INVENTORY_RESTOCK);
       protect('submitRestock', Permissions.PERMISSIONS.INVENTORY_RESTOCK);

       // Proteger operaciones de ventas
       protect('registerSale', Permissions.PERMISSIONS.SALES_WRITE);
       protect('deleteSale', Permissions.PERMISSIONS.SALES_DELETE);

       // Proteger operaciones de capital
       protect('registerCapitalMovement', Permissions.PERMISSIONS.CAPITAL_WRITE);
       protect('deleteCapitalMovement', Permissions.PERMISSIONS.CAPITAL_WRITE);

       // Proteger exportación / respaldo
       protect('exportToExcel', Permissions.PERMISSIONS.REPORTS_EXPORT);
       protect('exportToJSON', Permissions.PERMISSIONS.REPORTS_EXPORT);
       protect('importFromJSON', Permissions.PERMISSIONS.REPORTS_EXPORT);

       // Proteger configuración y tasas
       protect('saveBusinessProfile', Permissions.PERMISSIONS.SETTINGS_WRITE);
       protect('commitRateForSelectedDate', Permissions.PERMISSIONS.RATES_WRITE);
       protect('saveCustomDateRate', Permissions.PERMISSIONS.RATES_WRITE);
       protect('deleteDateRate', Permissions.PERMISSIONS.RATES_WRITE);

       console.info('[KF Auth-Ops] Operaciones de app.js protegidas con AuthGuard.');
     } catch (err) {
       console.error('[KF Auth-Ops] Error protegiendo operaciones:', err);
     }
   }

   if (document.readyState === 'loading') {
     document.addEventListener('DOMContentLoaded', init);
   } else {
     init();
   }
 })();
