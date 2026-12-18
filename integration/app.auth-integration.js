/*
 * ============================================================================
 * Kaudal Firme — Inserciones de autenticación para js/app.js
 * integration/app.auth-integration.js
 * ============================================================================
 * ESTE ARCHIVO NO SE CARGA SOLO. Es una guía de los bloques de código que
 * debes insertar en tu js/app.js original para proteger operaciones con auth.
 *
 * No reemplaza a app.js. Copia los fragmentos marcados en los lugares indicados.
 * ============================================================================
 */

/* ============================================================================
   INSERCIÓN 1 — Al principio de app.js (después de las consts existentes)
   Obtener las referencias al módulo de auth expuesto en window.KF
   ============================================================================ */
/*
const { Auth, AuthGuard, Permissions } = window.KF || {};
const pm = window.KF ? new window.KF.Permissions.PermissionManager() : null;
*/

/* ============================================================================
   INSERCIÓN 2 — Dentro de la función init(), justo después de
   "appState = await loadStateAsync();"
   
   Si no hay sesión válida, no renderizar la app (el overlay de auth-bootstrap
   ya se encarga de mostrar el login). Esta es una capa adicional de seguridad.
   ============================================================================ */
/*
async function init() {
  // ... código existente ...
  appState = await loadStateAsync();

  // --- INSERTAR AQUÍ ---
  if (Auth && !Auth.isAuthenticated()) {
    // No renderizar vistas hasta autenticarse. auth-bootstrap muestra el login.
    return;
  }
  // ---------------------

  document.getElementById('globalExchangeRate').value = getRateForDate(today).toFixed(2);
  // ... resto del código existente de init ...
}
*/

/* ============================================================================
   INSERCIÓN 3 — Proteger la función switchTab (rutas/pestañas)
   
   Busca la definición original de function switchTab(tabId) y envuélvela.
   auth-bootstrap.js ya hace esto automáticamente, pero si prefieres hacerlo
   directamente en app.js, usa este patrón:
   ============================================================================ */
/*
const _originalSwitchTab = window.switchTab;
window.switchTab = function (tabId) {
  if (!Auth || !Auth.isAuthenticated()) {
    if (window.KF && window.KF.AuthUI) {
      window.KF.AuthUI.showAuthToast('Debes iniciar sesión para acceder a esta sección.', 'error');
    }
    return;
  }
  const required = Permissions && Permissions.ROUTE_PERMISSIONS[tabId];
  if (required && pm && !pm.can(Auth.getCurrentUser(), required)) {
    if (window.KF && window.KF.AuthUI) {
      window.KF.AuthUI.showAuthToast('No tienes permisos para acceder a esta sección.', 'error');
    }
    return;
  }
  return _originalSwitchTab.call(this, tabId);
};
*/

/* ============================================================================
   INSERCIÓN 4 — Proteger operaciones sensibles (ejemplos)
   
   Busca cada función y reemplázala por su versión protegida. Ejemplos:
   ============================================================================ */

/*
window.saveProduct = AuthGuard
  ? AuthGuard.guardOperation(Permissions.PERMISSIONS.INVENTORY_WRITE, window.saveProduct)
  : window.saveProduct;

window.registerSale = AuthGuard
  ? AuthGuard.guardOperation(Permissions.PERMISSIONS.SALES_WRITE, window.registerSale)
  : window.registerSale;

window.deleteSale = AuthGuard
  ? AuthGuard.guardOperation(Permissions.PERMISSIONS.SALES_DELETE, window.deleteSale)
  : window.deleteSale;

window.registerCapitalMovement = AuthGuard
  ? AuthGuard.guardOperation(Permissions.PERMISSIONS.CAPITAL_WRITE, window.registerCapitalMovement)
  : window.registerCapitalMovement;

window.exportToExcel = AuthGuard
  ? AuthGuard.guardOperation(Permissions.PERMISSIONS.REPORTS_EXPORT, window.exportToExcel)
  : window.exportToExcel;

window.exportToJSON = AuthGuard
  ? AuthGuard.guardOperation(Permissions.PERMISSIONS.REPORTS_EXPORT, window.exportToJSON)
  : window.exportToJSON;

window.saveBusinessProfile = AuthGuard
  ? AuthGuard.guardOperation(Permissions.PERMISSIONS.SETTINGS_WRITE, window.saveBusinessProfile)
  : window.saveBusinessProfile;

window.commitRateForSelectedDate = AuthGuard
  ? AuthGuard.guardOperation(Permissions.PERMISSIONS.RATES_WRITE, window.commitRateForSelectedDate)
  : window.commitRateForSelectedDate;
*/

/*
   Nota: AuthGuard.guardOperation lanza errores con código AUTH_REQUIRED o
   AUTH_FORBIDDEN si falla. Puedes capturarlos con try/catch para mostrar un
   toast amigable en lugar de romper la app.
*/
