/**
 * KAUDAL FIRME — Módulo de autenticación y autorización
 * Google Apps Script + Google Sheets
 *
 * Seguridad:
 * - PBKDF2-HMAC-SHA256 (salt individual, iteraciones guardadas por usuario).
 * - Tokens de sesión aleatorios; solo su SHA-256 se almacena en Sheets.
 * - Códigos de un solo uso para invitación, activación y recuperación.
 * - Autorización en cada endpoint de datos.
 * - Respuestas públicas genéricas para login y recuperación.
 * - Rate limiting de login y solicitudes de código mediante CacheService.
 *
 * Límite de plataforma: HtmlService no permite emitir cookies HttpOnly propias.
 * El navegador debe conservar el identificador opaco de sesión y enviarlo con
 * google.script.run. El frontend nunca recibe hashes, salts ni códigos de email.
 * Para aplicaciones reguladas o de alta sensibilidad, usar Identity Platform o
 * Firebase Authentication y mantener Apps Script/Sheets como capa de negocio.
 */

var AUTH_CONFIG_SHEET = 'AuthConfig';
var AUTH_PBKDF2_ITERATIONS = 120000;
var AUTH_SESSION_TTL_MINUTES_DEFAULT = 480;
var AUTH_OTP_TTL_MINUTES_DEFAULT = 15;
var AUTH_CACHE_TTL_SECONDS = 45;
var AUTH_MAX_LOGIN_ATTEMPTS = 5;
var AUTH_LOCK_MINUTES = 15;
var AUTH_PAGE_SIZE_DEFAULT = 20;
var AUTH_PAGE_SIZE_MAX = 100;

var AUTH_PERMISSIONS = [
  'app.access', 'dashboard.read',
  'inventory.read', 'inventory.write',
  'sales.read', 'sales.write',
  'purchases.read', 'purchases.write',
  'capital.read', 'capital.write',
  'rates.read', 'rates.write',
  'reports.export', 'settings.read', 'settings.business.write',
  'settings.database.manage', 'profile.read', 'profile.write',
  'users.read', 'users.write', 'roles.read', 'roles.write',
  'audit.read', 'data.sync'
];

var AUTH_COLLECTION_PERMISSIONS = {
  exchangeRateHistory: { read: 'rates.read', write: 'rates.write' },
  products: { read: 'inventory.read', write: 'inventory.write' },
  purchaseHistory: { read: 'purchases.read', write: 'purchases.write' },
  sales: { read: 'sales.read', write: 'sales.write' },
  capitalMovements: { read: 'capital.read', write: 'capital.write' }
};

var AUTH_ROLE_IDS = {
  admin: 'role_admin',
  manager: 'role_manager',
  sales: 'role_sales',
  inventory: 'role_inventory',
  viewer: 'role_viewer'
};

function authSheetDefinitions_() {
  return [
    { name: 'AuthUsuarios', headers: ['ID', 'Correo normalizado', 'Nombre', 'Password hash', 'Password salt', 'Iteraciones PBKDF2', 'ID Rol', 'Estado', 'Creado', 'Actualizado', 'Último acceso'] },
    { name: 'AuthRoles', headers: ['ID', 'Nombre', 'Descripción', 'Permisos JSON', 'Sistema', 'Creado', 'Actualizado'] },
    { name: 'AuthSesiones', headers: ['ID', 'ID Usuario', 'Token hash', 'User agent', 'Creado', 'Última actividad', 'Expira', 'Revocado'] },
    { name: 'AuthCodigos', headers: ['ID', 'ID Usuario', 'Correo normalizado', 'Tipo', 'Código hash', 'Creado', 'Expira', 'Usado', 'Intentos'] },
    { name: 'AuthAuditoria', headers: ['ID', 'ID Usuario', 'Correo', 'Evento', 'Detalle', 'Fecha'] },
    { name: AUTH_CONFIG_SHEET, headers: ['Clave', 'Valor'] }
  ];
}

function authEnsureDefaults_(ss) {
  var cfg = authReadConfig_(ss);
  var defaults = {
    registrationMode: 'ADMIN_ONLY',
    sessionTtlMinutes: String(AUTH_SESSION_TTL_MINUTES_DEFAULT),
    otpTtlMinutes: String(AUTH_OTP_TTL_MINUTES_DEFAULT),
    passwordIterations: String(AUTH_PBKDF2_ITERATIONS),
    schemaVersion: '1'
  };
  var missingDefaults = {};
  Object.keys(defaults).forEach(function (key) {
    if (cfg[key] === undefined || cfg[key] === '') missingDefaults[key] = defaults[key];
  });
  if (Object.keys(missingDefaults).length) authWriteConfig_(ss, missingDefaults);

  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('AUTH_PEPPER')) {
    props.setProperty('AUTH_PEPPER', Utilities.getUuid() + Utilities.getUuid());
  }

  var rolesSheet = ss.getSheetByName('AuthRoles');
  if (rolesSheet.getLastRow() > 1) return;
  var now = new Date().toISOString();
  var full = AUTH_PERMISSIONS.slice();
  var readOnly = [
    'app.access', 'dashboard.read', 'inventory.read', 'sales.read',
    'purchases.read', 'capital.read', 'rates.read', 'reports.export',
    'settings.read', 'profile.read', 'profile.write', 'roles.read'
  ];
  var roleRows = [
    [AUTH_ROLE_IDS.admin, 'Administrador', 'Acceso total a la aplicación y administración de seguridad.', JSON.stringify(full), true, now, now],
    [AUTH_ROLE_IDS.manager, 'Gerente', 'Acceso operativo completo sin administración de cuentas ni cambios estructurales.', JSON.stringify(full.filter(function (p) { return p !== 'users.write' && p !== 'roles.write' && p !== 'settings.database.manage'; })), true, now, now],
    [AUTH_ROLE_IDS.sales, 'Ventas', 'Consulta general, registro de ventas y ajuste de existencias asociado.', JSON.stringify([
      'app.access', 'dashboard.read', 'inventory.read', 'inventory.write',
      'sales.read', 'sales.write', 'purchases.read', 'purchases.write', 'capital.read',
      'rates.read', 'reports.export', 'profile.read', 'profile.write', 'data.sync'
    ]), true, now, now],
    [AUTH_ROLE_IDS.inventory, 'Inventario', 'Gestión de inventario y compras; consulta del resto de módulos.', JSON.stringify([
      'app.access', 'dashboard.read', 'inventory.read', 'inventory.write',
      'sales.read', 'purchases.read', 'purchases.write', 'capital.read',
      'rates.read', 'reports.export', 'profile.read', 'profile.write', 'data.sync'
    ]), true, now, now],
    [AUTH_ROLE_IDS.viewer, 'Solo lectura', 'Consulta de información sin operaciones de escritura.', JSON.stringify(readOnly), true, now, now]
  ];
  rolesSheet.getRange(2, 1, roleRows.length, roleRows[0].length).setValues(roleRows);
  rolesSheet.getRange(2, 1, roleRows.length, roleRows[0].length).setNumberFormat('@');
}

function authReadConfig_(ss) {
  var sh = ss.getSheetByName(AUTH_CONFIG_SHEET);
  var out = {};
  if (!sh || sh.getLastRow() < 2) return out;
  sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) {
    if (r[0] !== '' && r[0] !== null) out[String(r[0])] = String(r[1] === null ? '' : r[1]);
  });
  return out;
}

function authWriteConfig_(ss, updates) {
  var sh = ss.getSheetByName(AUTH_CONFIG_SHEET);
  if (!sh) throw new Error('No existe AuthConfig; ejecuta crearHojasYColumnas().');
  var last = sh.getLastRow();
  var rows = last > 1 ? sh.getRange(2, 1, last - 1, 2).getValues() : [];
  var map = {};
  rows.forEach(function (r, i) { map[String(r[0])] = i; });
  Object.keys(updates).forEach(function (key) {
    var value = String(updates[key] === null || updates[key] === undefined ? '' : updates[key]);
    if (Object.prototype.hasOwnProperty.call(map, key)) rows[map[key]][1] = value;
    else { map[key] = rows.length; rows.push([key, value]); }
  });
  if (rows.length) {
    if (sh.getMaxRows() < rows.length + 1) sh.insertRowsAfter(sh.getMaxRows(), rows.length + 1 - sh.getMaxRows());
    sh.getRange(2, 1, rows.length, 2).setNumberFormat('@').setValues(rows);
  }
}

function authDb_() {
  var ss = ensureDatabase_();
  authEnsureDefaults_(ss);
  return ss;
}

function authNormalizeEmail_(email) {
  return String(email || '').trim().toLowerCase();
}

function authValidEmail_(email) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function authValidatePassword_(password) {
  var p = String(password || '');
  if (p.length < 12 || p.length > 128) throw new Error('La contraseña debe tener entre 12 y 128 caracteres.');
  if (/[\u0000-\u001f\u007f]/.test(p)) throw new Error('La contraseña contiene caracteres no permitidos.');
  return p;
}

function authNow_() { return new Date().toISOString(); }

function authUuid_() { return Utilities.getUuid(); }

function authUtf8Bytes_(value) {
  return Utilities.newBlob(String(value)).getBytes();
}

function authSignedByte_(n) {
  var x = n & 255;
  return x > 127 ? x - 256 : x;
}

function authHex_(bytes) {
  return bytes.map(function (b) { return ('0' + ((b & 255).toString(16))).slice(-2); }).join('');
}

function authSha256Hex_(value) {
  return authHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(value), Utilities.Charset.UTF_8));
}

/** PBKDF2-HMAC-SHA256, bloque 1 (32 bytes), sal aleatoria individual. */
function authPbkdf2_(password, salt, iterations) {
  var keyBytes = authUtf8Bytes_(password);
  var saltBytes = authUtf8Bytes_(salt).concat([0, 0, 0, 1]);
  var u = Utilities.computeHmacSha256Signature(saltBytes, keyBytes);
  var t = u.slice();
  for (var i = 1; i < iterations; i++) {
    u = Utilities.computeHmacSha256Signature(u, keyBytes);
    for (var j = 0; j < t.length; j++) {
      t[j] = authSignedByte_((t[j] & 255) ^ (u[j] & 255));
    }
  }
  return authHex_(t);
}

function authSafeEqual_(a, b) {
  a = String(a || ''); b = String(b || '');
  var length = Math.max(a.length, b.length);
  var diff = a.length ^ b.length;
  for (var i = 0; i < length; i++) {
    diff |= (a.charCodeAt(i % (a.length || 1)) || 0) ^ (b.charCodeAt(i % (b.length || 1)) || 0);
  }
  return diff === 0;
}

function authSetPassword_(userRow, password) {
  var p = authValidatePassword_(password);
  var salt = Utilities.getUuid() + Utilities.getUuid();
  var ss = authDb_();
  var cfg = authReadConfig_(ss);
  var iterations = Math.max(100000, Math.min(300000, Number(cfg.passwordIterations) || AUTH_PBKDF2_ITERATIONS));
  userRow[3] = authPbkdf2_(p, salt, iterations);
  userRow[4] = salt;
  userRow[5] = iterations;
  userRow[9] = authNow_();
}

function authVerifyPassword_(userRow, password) {
  if (!userRow || !userRow[3] || !userRow[4]) return false;
  var iterations = Math.max(100000, Math.min(300000, Number(userRow[5]) || AUTH_PBKDF2_ITERATIONS));
  var candidate = authPbkdf2_(String(password || ''), String(userRow[4]), iterations);
  return authSafeEqual_(candidate, String(userRow[3]));
}

function authHashCode_(code, email, type) {
  var pepper = PropertiesService.getScriptProperties().getProperty('AUTH_PEPPER');
  if (!pepper) throw new Error('No está configurado AUTH_PEPPER.');
  return authHex_(Utilities.computeHmacSha256Signature(email + '|' + type + '|' + String(code), pepper));
}

function authNewOtp_() {
  var hex = Utilities.getUuid().replace(/-/g, '').substring(0, 8);
  return String(parseInt(hex, 16) % 1000000).padStart(6, '0');
}

function authCache_() { return CacheService.getScriptCache(); }

function authRateAllowed_(key, maxAttempts, ttlSeconds) {
  // Operación atómica a nivel de proyecto para reducir carreras entre solicitudes.
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1500)) return false;
  try {
    var cache = authCache_();
    var k = 'AUTH_RATE_' + authSha256Hex_(key).substring(0, 40);
    var count = Number(cache.get(k) || 0);
    if (count >= maxAttempts) return false;
    cache.put(k, String(count + 1), Math.max(1, Math.min(21600, ttlSeconds)));
    return true;
  } finally { lock.releaseLock(); }
}

function authRateClear_(key) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1500)) return;
  try { authCache_().remove('AUTH_RATE_' + authSha256Hex_(key).substring(0, 40)); }
  finally { lock.releaseLock(); }
}

function authFindRow_(sheetName, column, value, width) {
  var sh = authDb_().getSheetByName(sheetName);
  if (!sh || sh.getLastRow() < 2) return null;
  var finder = sh.getRange(2, column, sh.getLastRow() - 1, 1)
    .createTextFinder(String(value)).matchEntireCell(true);
  var cell = finder.findNext();
  if (!cell) return null;
  return { sheet: sh, row: cell.getRow(), values: sh.getRange(cell.getRow(), 1, 1, width).getValues()[0] };
}

function authFindUserByEmail_(email) { return authFindRow_('AuthUsuarios', 2, authNormalizeEmail_(email), 11); }
function authFindUserById_(id) { return authFindRow_('AuthUsuarios', 1, String(id), 11); }
function authFindRoleById_(id) { return authFindRow_('AuthRoles', 1, String(id), 7); }

function authRoleObject_(row) {
  if (!row) return null;
  var permissions = [];
  try { permissions = JSON.parse(String(row[3] || '[]')); } catch (e) { permissions = []; }
  return {
    id: String(row[0]), name: String(row[1]), description: String(row[2] || ''),
    permissions: Array.isArray(permissions) ? permissions : [],
    isSystem: row[4] === true || String(row[4]).toLowerCase() === 'true'
  };
}

function authHasPermission_(permissions, required) {
  if (!required) return true;
  var p = Array.isArray(permissions) ? permissions : [];
  return p.indexOf('*') >= 0 || p.indexOf(required) >= 0;
}

function authPublicUser_(userRow, role) {
  return {
    id: String(userRow[0]), email: String(userRow[1]), name: String(userRow[2]),
    roleId: String(userRow[6]), roleName: role ? role.name : 'Sin rol',
    status: String(userRow[7]), createdAt: String(userRow[8] || ''),
    lastLoginAt: String(userRow[10] || ''),
    permissions: role ? role.permissions : []
  };
}

function authAudit_(userId, email, event, detail) {
  try {
    var sh = authDb_().getSheetByName('AuthAuditoria');
    sh.appendRow([authUuid_(), userId || '', email || '', String(event || '').substring(0, 80), String(detail || '').substring(0, 500), authNow_()]);
  } catch (e) { console.error('No se pudo escribir auditoría: ' + e.message); }
}

function authCreateOtp_(userId, email, type) {
  var ss = authDb_();
  var cfg = authReadConfig_(ss);
  var code = authNewOtp_();
  var minutes = Math.max(5, Math.min(30, Number(cfg.otpTtlMinutes) || AUTH_OTP_TTL_MINUTES_DEFAULT));
  var now = new Date();
  var expires = new Date(now.getTime() + minutes * 60000);
  var sh = ss.getSheetByName('AuthCodigos');
  sh.appendRow([authUuid_(), userId || '', email, type, authHashCode_(code, email, type), now.toISOString(), expires.toISOString(), '', 0]);
  return { code: code, expiresAt: expires.toISOString() };
}

function authSendOtpEmail_(email, code, type) {
  var subjects = {
    BOOTSTRAP: 'Código para crear el administrador de Kaudal Firme',
    INVITE: 'Invitación a Kaudal Firme',
    VERIFY: 'Verifica tu correo en Kaudal Firme',
    RESET: 'Recuperación de contraseña de Kaudal Firme'
  };
  var purposes = {
    BOOTSTRAP: 'crear la cuenta administradora inicial',
    INVITE: 'aceptar tu invitación y activar tu cuenta',
    VERIFY: 'verificar tu correo y activar tu cuenta',
    RESET: 'cambiar la contraseña de tu cuenta'
  };
  var cfg = authReadConfig_(authDb_());
  var otpMinutes = Math.max(5, Math.min(30, Number(cfg.otpTtlMinutes) || AUTH_OTP_TTL_MINUTES_DEFAULT));
  var body = 'Tu código de seguridad para ' + (purposes[type] || 'continuar') + ' es: ' + code + '\n\n' +
    'Este código caduca en ' + otpMinutes + ' minutos y solo se puede usar una vez.\n' +
    'Si no solicitaste esta operación, ignora este mensaje.\n\nKaudal Firme';
  try {
    MailApp.sendEmail({ to: email, subject: subjects[type] || 'Código de seguridad Kaudal Firme', body: body, name: 'Kaudal Firme' });
    return true;
  } catch (e) {
    console.error('MailApp no pudo enviar el código: ' + e.message);
    return false;
  }
}

function authConsumeOtp_(email, code, allowedTypes) {
  var sh = authDb_().getSheetByName('AuthCodigos');
  var last = sh.getLastRow();
  if (last < 2) return null;
  var rows = sh.getRange(2, 1, last - 1, 9).getValues();
  var normalized = authNormalizeEmail_(email);
  for (var i = rows.length - 1; i >= 0; i--) {
    var row = rows[i];
    if (String(row[2]) !== normalized || allowedTypes.indexOf(String(row[3])) < 0 || row[7]) continue;
    var attempts = Number(row[8]) || 0;
    if (attempts >= 5 || new Date(row[6]).getTime() < Date.now()) return null;
    var valid = authSafeEqual_(String(row[4]), authHashCode_(String(code || ''), normalized, String(row[3])));
    if (!valid) {
      sh.getRange(i + 2, 9).setValue(attempts + 1);
      return null;
    }
    sh.getRange(i + 2, 8).setValue(authNow_());
    return { userId: String(row[1] || ''), type: String(row[3]) };
  }
  return null;
}

function authCreateSession_(userRow, userAgent) {
  var ss = authDb_();
  var cfg = authReadConfig_(ss);
  var minutes = Math.max(15, Math.min(720, Number(cfg.sessionTtlMinutes) || AUTH_SESSION_TTL_MINUTES_DEFAULT));
  var now = new Date();
  var expires = new Date(now.getTime() + minutes * 60000);
  var token = Utilities.getUuid() + '.' + Utilities.getUuid();
  var tokenHash = authSha256Hex_(token);
  var sessionId = authUuid_();
  var sessionsSheet = ss.getSheetByName('AuthSesiones');
  sessionsSheet.appendRow([
    sessionId, String(userRow[0]), tokenHash, String(userAgent || '').substring(0, 250),
    now.toISOString(), now.toISOString(), expires.toISOString(), ''
  ]);
  var session = { id: sessionId, userId: String(userRow[0]), expiresAt: expires.toISOString(), lastSeenAt: now.toISOString(), row: sessionsSheet.getLastRow() };
  authCache_().put('AUTH_SESSION_' + tokenHash, JSON.stringify(session), AUTH_CACHE_TTL_SECONDS);
  return { token: token, expiresAt: expires.toISOString() };
}

function authFindSession_(token) {
  token = String(token || '');
  if (token.length < 60 || token.length > 200) return null;
  var tokenHash = authSha256Hex_(token);
  var cacheKey = 'AUTH_SESSION_' + tokenHash;
  var cached = authCache_().get(cacheKey);
  var session = null;
  if (cached) {
    try { session = JSON.parse(cached); } catch (e) { session = null; }
  }
  if (!session) {
    var hit = authFindRow_('AuthSesiones', 3, tokenHash, 8);
    if (!hit) return null;
    var r = hit.values;
    if (r[7]) return null;
    session = { id: String(r[0]), userId: String(r[1]), expiresAt: String(r[6]), lastSeenAt: String(r[5] || ''), row: hit.row };
    authCache_().put(cacheKey, JSON.stringify(session), AUTH_CACHE_TTL_SECONDS);
  }
  if (!session.expiresAt || new Date(session.expiresAt).getTime() <= Date.now()) {
    authCache_().remove(cacheKey);
    return null;
  }
  return { session: session, tokenHash: tokenHash, cacheKey: cacheKey };
}

function authRequire_(token, permission) {
  var found = authFindSession_(token);
  if (!found) throw new Error('AUTH_SESSION_EXPIRED: Tu sesión venció. Inicia sesión nuevamente.');
  var userHit = authFindUserById_(found.session.userId);
  if (!userHit || String(userHit.values[7]) !== 'ACTIVE') {
    authCache_().remove(found.cacheKey);
    throw new Error('AUTH_SESSION_EXPIRED: La cuenta ya no está activa.');
  }
  var roleHit = authFindRoleById_(userHit.values[6]);
  var role = authRoleObject_(roleHit ? roleHit.values : null);
  if (!role) throw new Error('AUTH_FORBIDDEN: El rol de la cuenta no existe.');
  if (!authHasPermission_(role.permissions, permission)) {
    authAudit_(String(userHit.values[0]), String(userHit.values[1]), 'ACCESS_DENIED', permission || '');
    throw new Error('AUTH_FORBIDDEN: No tienes permiso para realizar esta operación.');
  }

  // Actualiza lastSeenAt como máximo cada cinco minutos.
  if (found.session.row && Date.now() - new Date(found.session.lastSeenAt || 0).getTime() > 300000) {
    try {
      var activity = authNow_();
      authDb_().getSheetByName('AuthSesiones').getRange(found.session.row, 6).setValue(activity);
      found.session.lastSeenAt = activity;
      authCache_().put(found.cacheKey, JSON.stringify(found.session), AUTH_CACHE_TTL_SECONDS);
    } catch (e) {}
  }
  return { userRow: userHit.values, user: authPublicUser_(userHit.values, role), role: role, session: found.session };
}

function authRevokeUserSessions_(userId, exceptSessionId) {
  var sh = authDb_().getSheetByName('AuthSesiones');
  var last = sh.getLastRow();
  if (last < 2) return;
  var range = sh.getRange(2, 1, last - 1, 8);
  var rows = range.getValues();
  var now = authNow_();
  var changed = false;
  rows.forEach(function (r) {
    if (String(r[1]) === String(userId) && !r[7] && String(r[0]) !== String(exceptSessionId || '')) {
      r[7] = now;
      authCache_().remove('AUTH_SESSION_' + String(r[2]));
      changed = true;
    }
  });
  if (changed) range.setValues(rows);
}

function authSetUserStatus_(userHit, status) {
  userHit.sheet.getRange(userHit.row, 8).setValue(status);
  userHit.sheet.getRange(userHit.row, 10).setValue(authNow_());
  if (status !== 'ACTIVE') authRevokeUserSessions_(userHit.values[0], '');
}

function authActiveAdminCount_(excludeUserId) {
  var sh = authDb_().getSheetByName('AuthUsuarios');
  if (sh.getLastRow() < 2) return 0;
  return sh.getRange(2, 1, sh.getLastRow() - 1, 11).getValues().filter(function (r) {
    return String(r[0]) !== String(excludeUserId || '') && String(r[6]) === AUTH_ROLE_IDS.admin && String(r[7]) === 'ACTIVE';
  }).length;
}

/* ============================ API PÚBLICA ============================ */

/*
 * Ejecuta esta función una vez desde el editor de Apps Script para conceder
 * el permiso de envío de correo antes de probar invitaciones y recuperación.
 */
function authMailAuthorization_() {
  var remaining = MailApp.getRemainingDailyQuota();
  Logger.log('MailApp autorizado. Cuota diaria restante: ' + remaining);
  return 'MailApp autorizado. Cuota diaria restante: ' + remaining;
}

function authGetPublicConfig() {
  var ss = authDb_();
  var users = ss.getSheetByName('AuthUsuarios');
  var count = Math.max(0, users.getLastRow() - 1);
  var cfg = authReadConfig_(ss);
  var configuredBootstrapEmail = PropertiesService.getScriptProperties().getProperty('AUTH_BOOTSTRAP_EMAIL');
  return {
    ok: true,
    appName: APP_TITLE || 'Kaudal Firme',
    usersExist: count > 0,
    registrationMode: String(cfg.registrationMode || 'ADMIN_ONLY'),
    bootstrapAvailable: count === 0 && !!configuredBootstrapEmail,
    passwordMinLength: 12
  };
}

function authRequestBootstrapCode(email) {
  var generic = { ok: true, message: 'Si la configuración coincide, recibirás un código en el correo autorizado.' };
  var normalized = authNormalizeEmail_(email);
  if (!authValidEmail_(normalized) || !authRateAllowed_('bootstrap:' + normalized, 3, 900)) return generic;
  var props = PropertiesService.getScriptProperties();
  var allowedEmail = authNormalizeEmail_(props.getProperty('AUTH_BOOTSTRAP_EMAIL') || '');
  var users = authDb_().getSheetByName('AuthUsuarios');
  if (!allowedEmail || normalized !== allowedEmail || users.getLastRow() > 1) return generic;
  var otp = authCreateOtp_('', normalized, 'BOOTSTRAP');
  authSendOtpEmail_(normalized, otp.code, 'BOOTSTRAP');
  return generic;
}

function authCreateFirstAdmin(name, email, password, code) {
  return withLock_(function () {
    var ss = authDb_();
    var sh = ss.getSheetByName('AuthUsuarios');
    var normalized = authNormalizeEmail_(email);
    if (sh.getLastRow() > 1) throw new Error('El administrador inicial ya fue creado.');
    var allowedEmail = authNormalizeEmail_(PropertiesService.getScriptProperties().getProperty('AUTH_BOOTSTRAP_EMAIL') || '');
    if (!allowedEmail || normalized !== allowedEmail || !authValidEmail_(normalized)) throw new Error('No se pudo completar la configuración inicial.');
    var safeName = String(name || '').trim().substring(0, 100);
    if (!safeName) throw new Error('Escribe el nombre del administrador.');
    authValidatePassword_(password);
    var otp = authConsumeOtp_(normalized, code, ['BOOTSTRAP']);
    if (!otp) throw new Error('El código no es válido o venció. Solicita uno nuevo.');
    var row = [authUuid_(), normalized, safeName, '', '', '', AUTH_ROLE_IDS.admin, 'ACTIVE', authNow_(), authNow_(), ''];
    authSetPassword_(row, password);
    sh.appendRow(row);
    PropertiesService.getScriptProperties().deleteProperty('AUTH_BOOTSTRAP_EMAIL');
    authAudit_(row[0], normalized, 'BOOTSTRAP_ADMIN_CREATED', 'Administrador inicial creado');
    return { ok: true, message: 'Administrador creado. Ya puedes iniciar sesión.' };
  });
}

function authLogin(email, password, userAgent) {
  var normalized = authNormalizeEmail_(email);
  var generic = { ok: false, message: 'Correo o contraseña incorrectos.' };
  if (!authValidEmail_(normalized) || !authRateAllowed_('login:' + normalized, AUTH_MAX_LOGIN_ATTEMPTS, AUTH_LOCK_MINUTES * 60)) {
    return generic;
  }
  var hit = authFindUserByEmail_(normalized);
  var userRow = hit ? hit.values : null;
  // Trabajo ficticio en cuentas inexistentes para reducir diferencias de tiempo.
  var valid = false;
  if (userRow && String(userRow[7]) === 'ACTIVE') valid = authVerifyPassword_(userRow, password);
  else authPbkdf2_(String(password || ''), 'constant-time-dummy-salt-v1', AUTH_PBKDF2_ITERATIONS);
  if (!valid) return generic;
  authRateClear_('login:' + normalized);
  var roleHit = authFindRoleById_(userRow[6]);
  var role = authRoleObject_(roleHit ? roleHit.values : null);
  if (!role || !authHasPermission_(role.permissions, 'app.access')) return generic;

  hit.sheet.getRange(hit.row, 11).setValue(authNow_());
  hit.values[10] = authNow_();
  var session = authCreateSession_(hit.values, userAgent);
  authAudit_(userRow[0], normalized, 'LOGIN', 'Inicio de sesión');
  return { ok: true, token: session.token, expiresAt: session.expiresAt, user: authPublicUser_(hit.values, role) };
}

function authGetCurrent(token) {
  var auth = authRequire_(token, 'app.access');
  return { ok: true, user: auth.user, expiresAt: auth.session.expiresAt };
}

function authLogout(token) {
  var found = authFindSession_(token);
  if (found) {
    var hit = authFindRow_('AuthSesiones', 3, found.tokenHash, 8);
    if (hit && !hit.values[7]) hit.sheet.getRange(hit.row, 8).setValue(authNow_());
    authCache_().remove(found.cacheKey);
    authAudit_(found.session.userId, '', 'LOGOUT', 'Cierre de sesión');
  }
  return { ok: true };
}

function authRequestPasswordReset(email) {
  var generic = { ok: true, message: 'Si existe una cuenta activa con ese correo, recibirás instrucciones para recuperar el acceso.' };
  var normalized = authNormalizeEmail_(email);
  if (!authValidEmail_(normalized) || !authRateAllowed_('reset:' + normalized, 3, 900)) return generic;
  var hit = authFindUserByEmail_(normalized);
  if (!hit || String(hit.values[7]) !== 'ACTIVE') return generic;
  var otp = authCreateOtp_(hit.values[0], normalized, 'RESET');
  authSendOtpEmail_(normalized, otp.code, 'RESET');
  authAudit_(hit.values[0], normalized, 'PASSWORD_RESET_REQUESTED', 'Solicitud de recuperación');
  return generic;
}

function authCompletePasswordReset(email, code, newPassword) {
  return withLock_(function () {
    var normalized = authNormalizeEmail_(email);
    authValidatePassword_(newPassword);
    var hit = authFindUserByEmail_(normalized);
    if (!hit || String(hit.values[7]) !== 'ACTIVE') throw new Error('El código no es válido o venció. Solicita uno nuevo.');
    var otp = authConsumeOtp_(normalized, code, ['RESET']);
    if (!otp || String(otp.userId) !== String(hit.values[0])) throw new Error('El código no es válido o venció. Solicita uno nuevo.');
    authSetPassword_(hit.values, newPassword);
    hit.sheet.getRange(hit.row, 4, 1, 7).setValues([hit.values.slice(3, 10)]);
    authRevokeUserSessions_(hit.values[0], '');
    authAudit_(hit.values[0], normalized, 'PASSWORD_RESET_COMPLETED', 'Contraseña recuperada');
    return { ok: true, message: 'Contraseña actualizada. Inicia sesión con tu nueva contraseña.' };
  });
}

function authRegisterPublic(name, email) {
  var generic = { ok: true, message: 'Si el registro está habilitado y los datos son válidos, recibirás un código por correo.' };
  var normalized = authNormalizeEmail_(email);
  var safeName = String(name || '').trim().substring(0, 100);
  if (!authRateAllowed_('register:' + normalized, 3, 900)) return generic;
  return withLock_(function () {
    var ss = authDb_();
    var cfg = authReadConfig_(ss);
    if (String(cfg.registrationMode) !== 'OPEN' || !authValidEmail_(normalized) || !safeName) return generic;
    if (authFindUserByEmail_(normalized)) return generic;
    var row = [authUuid_(), normalized, safeName, '', '', '', AUTH_ROLE_IDS.viewer, 'PENDING', authNow_(), authNow_(), ''];
    ss.getSheetByName('AuthUsuarios').appendRow(row);
    var otp = authCreateOtp_(row[0], normalized, 'VERIFY');
    authSendOtpEmail_(normalized, otp.code, 'VERIFY');
    authAudit_(row[0], normalized, 'PUBLIC_REGISTRATION_REQUESTED', 'Registro pendiente de verificación');
    return generic;
  });
}

function authCompleteInvite(email, code, newPassword) {
  return withLock_(function () {
    var normalized = authNormalizeEmail_(email);
    authValidatePassword_(newPassword);
    var hit = authFindUserByEmail_(normalized);
    if (!hit || ['INVITED', 'PENDING'].indexOf(String(hit.values[7])) < 0) throw new Error('El código no es válido o venció. Solicita una nueva invitación.');
    var otp = authConsumeOtp_(normalized, code, ['INVITE', 'VERIFY']);
    if (!otp || String(otp.userId) !== String(hit.values[0])) throw new Error('El código no es válido o venció. Solicita una nueva invitación.');
    authSetPassword_(hit.values, newPassword);
    hit.values[7] = 'ACTIVE';
    hit.sheet.getRange(hit.row, 4, 1, 7).setValues([hit.values.slice(3, 10)]);
    authAudit_(hit.values[0], normalized, 'ACCOUNT_ACTIVATED', 'Cuenta activada por correo');
    return { ok: true, message: 'Cuenta activada. Ya puedes iniciar sesión.' };
  });
}

function authChangePassword(token, currentPassword, newPassword) {
  return withLock_(function () {
    var auth = authRequire_(token, 'profile.write');
    if (!authVerifyPassword_(auth.userRow, currentPassword)) throw new Error('La contraseña actual no es correcta.');
    authSetPassword_(auth.userRow, newPassword);
    var hit = authFindUserById_(auth.userRow[0]);
    hit.sheet.getRange(hit.row, 4, 1, 7).setValues([auth.userRow.slice(3, 10)]);
    authRevokeUserSessions_(auth.userRow[0], auth.session.id);
    authAudit_(auth.userRow[0], auth.userRow[1], 'PASSWORD_CHANGED', 'Cambio desde perfil');
    return { ok: true, message: 'Contraseña cambiada. Las otras sesiones se cerraron.' };
  });
}

function authUpdateMyProfile(token, name) {
  return withLock_(function () {
    var auth = authRequire_(token, 'profile.write');
    var safeName = String(name || '').trim().substring(0, 100);
    if (!safeName) throw new Error('El nombre no puede estar vacío.');
    var hit = authFindUserById_(auth.userRow[0]);
    hit.sheet.getRange(hit.row, 3).setValue(safeName);
    hit.sheet.getRange(hit.row, 10).setValue(authNow_());
    authAudit_(auth.userRow[0], auth.userRow[1], 'PROFILE_UPDATED', 'Nombre actualizado');
    var fresh = authFindUserById_(auth.userRow[0]);
    return { ok: true, user: authPublicUser_(fresh.values, auth.role) };
  });
}

/* ======================== ADMINISTRACIÓN ======================== */

function authAdminListRoles(token) {
  authRequire_(token, 'roles.read');
  var sh = authDb_().getSheetByName('AuthRoles');
  var rows = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues() : [];
  return {
    ok: true,
    permissions: AUTH_PERMISSIONS.slice(),
    roles: rows.filter(function (r) { return r[0]; }).map(authRoleObject_)
  };
}

function authAdminSaveRole(token, payload) {
  return withLock_(function () {
    var actor = authRequire_(token, 'roles.write');
    payload = payload || {};
    var name = String(payload.name || '').trim().substring(0, 60);
    var description = String(payload.description || '').trim().substring(0, 250);
    var perms = Array.isArray(payload.permissions) ? payload.permissions : [];
    if (!name) throw new Error('El nombre del rol es obligatorio.');
    if (perms.length > AUTH_PERMISSIONS.length || perms.some(function (p) { return AUTH_PERMISSIONS.indexOf(p) < 0; })) {
      throw new Error('El rol contiene permisos no reconocidos.');
    }
    perms = Array.from(new Set(perms));
    var privilegedPermissions = ['users.write', 'roles.write', 'settings.database.manage'];
    if (actor.role.id !== AUTH_ROLE_IDS.admin && perms.some(function (permission) { return privilegedPermissions.indexOf(permission) >= 0; })) {
      throw new Error('Solo un administrador puede conceder permisos de administración de seguridad o de la base de datos.');
    }
    var impliedPermissions = {
      'inventory.write':['inventory.read','purchases.read','purchases.write'],
      'sales.write':['sales.read','inventory.read','inventory.write','purchases.read','purchases.write'],
      'purchases.write':['purchases.read'],
      'capital.write':['capital.read'],
      'rates.write':['rates.read'],
      'users.write':['users.read'],
      'roles.write':['roles.read'],
      'profile.write':['profile.read'],
      'settings.business.write':['settings.read','rates.read','rates.write'],
      'settings.database.manage':['settings.read']
    };
    Object.keys(impliedPermissions).forEach(function (permission) {
      if (perms.indexOf(permission) >= 0) impliedPermissions[permission].forEach(function (implied) {
        if (perms.indexOf(implied) < 0) perms.push(implied);
      });
    });
    if (['inventory.write','sales.write','purchases.write','capital.write','rates.write','settings.business.write'].some(function (permission) { return perms.indexOf(permission) >= 0; }) && perms.indexOf('data.sync') < 0) {
      perms.push('data.sync');
    }
    var ss = authDb_();
    var sh = ss.getSheetByName('AuthRoles');
    var now = authNow_();
    if (payload.id) {
      var hit = authFindRoleById_(payload.id);
      if (!hit) throw new Error('El rol ya no existe.');
      if (String(hit.values[4]).toLowerCase() === 'true' || String(hit.values[0]) === AUTH_ROLE_IDS.admin) {
        throw new Error('Los roles del sistema no se pueden modificar.');
      }
      hit.sheet.getRange(hit.row, 2, 1, 6).setValues([[name, description, JSON.stringify(Array.from(new Set(perms))), false, hit.values[5] || now, now]]);
    } else {
      sh.appendRow([authUuid_(), name, description, JSON.stringify(Array.from(new Set(perms))), false, now, now]);
    }
    authAudit_(actor.user.id, actor.user.email, 'ROLE_SAVED', 'Rol: ' + name);
    return { ok: true };
  });
}


function authAdminDeleteRole(token, roleId) {
  return withLock_(function () {
    var actor = authRequire_(token, 'roles.write');
    roleId = String(roleId || '');
    var hit = authFindRoleById_(roleId);
    if (!hit) throw new Error('El rol no existe.');
    if (String(hit.values[4]).toLowerCase() === 'true' || roleId === AUTH_ROLE_IDS.admin) {
      throw new Error('Los roles del sistema no se pueden eliminar.');
    }
    var users = authDb_().getSheetByName('AuthUsuarios');
    if (users.getLastRow() > 1) {
      var assigned = users.getRange(2, 1, users.getLastRow() - 1, 11).getValues().some(function (row) {
        return String(row[6]) === roleId;
      });
      if (assigned) throw new Error('No puedes eliminar un rol asignado a usuarios. Reasigna esas cuentas primero.');
    }
    hit.sheet.deleteRow(hit.row);
    authAudit_(actor.user.id, actor.user.email, 'ROLE_DELETED', 'Rol eliminado: ' + String(hit.values[1]));
    return { ok: true };
  });
}

function authAdminListUsers(token, page, pageSize, query, status, roleId) {
  authRequire_(token, 'users.read');
  var ss = authDb_();
  var sh = ss.getSheetByName('AuthUsuarios');
  var last = sh.getLastRow();
  var p = Math.max(1, Math.floor(Number(page) || 1));
  var size = Math.max(1, Math.min(AUTH_PAGE_SIZE_MAX, Math.floor(Number(pageSize) || AUTH_PAGE_SIZE_DEFAULT)));
  var q = String(query || '').trim().toLowerCase().substring(0, 100);
  var statusFilter = String(status || '').trim();
  var roleFilter = String(roleId || '').trim().substring(0, 80);
  if (statusFilter && ['ACTIVE','INVITED','PENDING','DISABLED'].indexOf(statusFilter) < 0) throw new Error('Filtro de estado no válido.');
  var filtered = [];
  var totalRows = Math.max(0, last - 1);
  var hasFilters = !!(q || statusFilter || roleFilter);

  if (!totalRows) return { ok: true, rows: [], total: 0, page: 1, pageSize: size, totalPages: 0 };

  if (!hasFilters) {
    // Sin filtros: solo se leen las filas de la página solicitada desde Sheets.
    var pages = Math.ceil(totalRows / size);
    p = Math.min(p, Math.max(1, pages));
    var endRow = last - ((p - 1) * size);
    var startRow = Math.max(2, endRow - size + 1);
    var readCount = Math.max(0, endRow - startRow + 1);
    if (readCount) filtered = sh.getRange(startRow, 1, readCount, 11).getValues().reverse();
  } else {
    // Al filtrar se inspecciona la columna en el servidor, pero nunca se envía
    // el directorio completo al navegador.
    var all = sh.getRange(2, 1, totalRows, 11).getValues();
    filtered = all.filter(function (r) {
      var matchesQ = !q || String(r[1]).toLowerCase().indexOf(q) >= 0 || String(r[2]).toLowerCase().indexOf(q) >= 0;
      var matchesStatus = !statusFilter || String(r[7]) === statusFilter;
      var matchesRole = !roleFilter || String(r[6]) === roleFilter;
      return r[0] && matchesQ && matchesStatus && matchesRole;
    }).reverse();
    totalRows = filtered.length;
    var filteredPages = Math.ceil(totalRows / size);
    p = Math.min(p, Math.max(1, filteredPages));
    filtered = filtered.slice((p - 1) * size, p * size);
  }

  var roleMap = {};
  authAdminListRolesInternal_().forEach(function (r) { roleMap[r.id] = r.name; });
  return {
    ok: true, total: totalRows, page: p, pageSize: size, totalPages: Math.ceil(totalRows / size),
    rows: filtered.map(function (r) {
      return {
        id: String(r[0]), email: String(r[1]), name: String(r[2]), roleId: String(r[6]),
        roleName: roleMap[String(r[6])] || 'Sin rol', status: String(r[7]),
        createdAt: String(r[8] || ''), lastLoginAt: String(r[10] || '')
      };
    })
  };
}

function authAdminListRolesInternal_() {
  var sh = authDb_().getSheetByName('AuthRoles');
  if (sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 7).getValues().filter(function (r) { return r[0]; }).map(authRoleObject_);
}

function authAdminCreateUser(token, payload) {
  return withLock_(function () {
    var actor = authRequire_(token, 'users.write');
    payload = payload || {};
    var email = authNormalizeEmail_(payload.email);
    var name = String(payload.name || '').trim().substring(0, 100);
    var roleId = String(payload.roleId || AUTH_ROLE_IDS.viewer);
    if (!authValidEmail_(email)) throw new Error('Escribe un correo válido.');
    if (!name) throw new Error('El nombre es obligatorio.');
    if (!authFindRoleById_(roleId)) throw new Error('Selecciona un rol válido.');
    if (roleId === AUTH_ROLE_IDS.admin && actor.role.id !== AUTH_ROLE_IDS.admin) {
      throw new Error('Solo un administrador puede invitar otra cuenta administradora.');
    }
    if (authFindUserByEmail_(email)) throw new Error('No se pudo crear la cuenta. Verifica que el correo sea nuevo.');
    var now = authNow_();
    var row = [authUuid_(), email, name, '', '', '', roleId, 'INVITED', now, now, ''];
    authDb_().getSheetByName('AuthUsuarios').appendRow(row);
    var otp = authCreateOtp_(row[0], email, 'INVITE');
    var sent = authSendOtpEmail_(email, otp.code, 'INVITE');
    authAudit_(actor.user.id, actor.user.email, 'USER_INVITED', 'Invitación para ' + email);
    return { ok: true, invitationSent: sent, message: sent ? 'Usuario creado; se envió la invitación.' : 'Usuario creado, pero no se pudo enviar el correo. Revisa MailApp y vuelve a invitar.' };
  });
}

function authAdminResendInvite(token, userId) {
  if (!authRateAllowed_('invite-resend:' + String(userId || ''), 3, 3600)) {
    return { ok: false, message: 'Límite de reenvíos alcanzado. Inténtalo más tarde.' };
  }
  return withLock_(function () {
    var actor = authRequire_(token, 'users.write');
    var hit = authFindUserById_(String(userId || ''));
    if (!hit || ['INVITED', 'PENDING'].indexOf(String(hit.values[7])) < 0) {
      return { ok: true, message: 'Si la cuenta está pendiente, se enviará un nuevo código.' };
    }
    var otp = authCreateOtp_(hit.values[0], hit.values[1], String(hit.values[7]) === 'PENDING' ? 'VERIFY' : 'INVITE');
    var type = String(hit.values[7]) === 'PENDING' ? 'VERIFY' : 'INVITE';
    var sent = authSendOtpEmail_(hit.values[1], otp.code, type);
    authAudit_(actor.user.id, actor.user.email, 'INVITATION_RESENT', 'Nuevo código para ' + hit.values[1]);
    return { ok: sent, message: sent ? 'Nuevo código enviado.' : 'No se pudo enviar el correo. Verifica la autorización de MailApp.' };
  });
}

function authAdminUpdateUser(token, payload) {
  return withLock_(function () {
    var actor = authRequire_(token, 'users.write');
    payload = payload || {};
    var hit = authFindUserById_(String(payload.id || ''));
    if (!hit) throw new Error('Usuario no encontrado.');
    var roleId = String(payload.roleId || hit.values[6]);
    var status = String(payload.status || hit.values[7]);
    if (!authFindRoleById_(roleId)) throw new Error('Rol no válido.');
    if (roleId === AUTH_ROLE_IDS.admin && actor.role.id !== AUTH_ROLE_IDS.admin) {
      throw new Error('Solo un administrador puede asignar el rol Administrador.');
    }
    if (String(hit.values[0]) === String(actor.user.id) && roleId !== String(hit.values[6]) && actor.role.id !== AUTH_ROLE_IDS.admin) {
      throw new Error('No puedes cambiar tu propio rol. Solicita a un administrador que lo haga.');
    }
    if (['ACTIVE', 'DISABLED'].indexOf(status) < 0) throw new Error('Estado no válido.');
    if (status === 'ACTIVE' && !hit.values[3]) throw new Error('La cuenta todavía no tiene contraseña. Reenvía la invitación para que complete la activación.');
    if (status === 'DISABLED' && !hit.values[3]) throw new Error('Las invitaciones pendientes no pueden iniciar sesión; no es necesario deshabilitarlas.');
    var removingAdmin = String(hit.values[6]) === AUTH_ROLE_IDS.admin && (roleId !== AUTH_ROLE_IDS.admin || status !== 'ACTIVE');
    if (removingAdmin && authActiveAdminCount_(hit.values[0]) < 1) throw new Error('No puedes quitar o desactivar al último administrador activo.');
    hit.sheet.getRange(hit.row, 7, 1, 4).setValues([[roleId, status, hit.values[8], authNow_()]]);
    if (status !== 'ACTIVE') authRevokeUserSessions_(hit.values[0], '');
    authAudit_(actor.user.id, actor.user.email, 'USER_UPDATED', 'Usuario ' + hit.values[1] + '; rol ' + roleId + '; estado ' + status);
    return { ok: true };
  });
}

function authAdminListAudit(token, page, pageSize) {
  authRequire_(token, 'audit.read');
  var sh = authDb_().getSheetByName('AuthAuditoria');
  var total = Math.max(0, sh.getLastRow() - 1);
  var size = Math.max(1, Math.min(AUTH_PAGE_SIZE_MAX, Math.floor(Number(pageSize) || AUTH_PAGE_SIZE_DEFAULT)));
  var totalPages = Math.ceil(total / size);
  var p = Math.max(1, Math.min(Math.floor(Number(page) || 1), Math.max(1, totalPages)));
  if (!total) return { ok: true, rows: [], total: 0, page: 1, pageSize: size, totalPages: 0 };
  var endRow = sh.getLastRow() - ((p - 1) * size);
  var start = Math.max(2, endRow - size + 1);
  var count = Math.max(0, endRow - start + 1);
  var rows = sh.getRange(start, 1, count, 6).getValues().reverse().map(function (r) {
    return { id: String(r[0]), userId: String(r[1]), email: String(r[2]), event: String(r[3]), detail: String(r[4]), createdAt: String(r[5]) };
  });
  return { ok: true, rows: rows, total: total, page: p, pageSize: size, totalPages: totalPages };
}

function authAdminSetRegistrationMode(token, mode) {
  return withLock_(function () {
    var actor = authRequire_(token, 'users.write');
    mode = String(mode || '').toUpperCase();
    if (['ADMIN_ONLY', 'OPEN'].indexOf(mode) < 0) throw new Error('Modo de registro no válido.');
    authWriteConfig_(authDb_(), { registrationMode: mode });
    authAudit_(actor.user.id, actor.user.email, 'REGISTRATION_MODE_CHANGED', mode);
    return { ok: true, registrationMode: mode };
  });
}

/* =========================== Helpers para Code.gs =========================== */

function authPermissionForCollection_(name, write) {
  var map = AUTH_COLLECTION_PERMISSIONS[name];
  if (!map) throw new Error('Colección desconocida: ' + name);
  return write ? map.write : map.read;
}

function authHasPermissionForToken_(token, permission) {
  var auth = authRequire_(token, permission);
  return auth.user;
}

function authValidateRows_(name, rows) {
  if (!Array.isArray(rows)) throw new Error('El bloque de datos no es válido.');
  if (rows.length > 2000) throw new Error('El bloque supera el máximo permitido de 2000 filas.');
  var def = COLLECTIONS[name];
  if (!def) throw new Error('Colección desconocida.');
  var allowed = {};
  def.columns.forEach(function (c) { allowed[c.key] = c.type; });
  return rows.map(function (item) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Registro inválido.');
    var clean = {};
    Object.keys(allowed).forEach(function (key) {
      var value = item[key];
      var type = allowed[key];
      if (type === 'n') {
        if (value === '' || value === null || value === undefined) clean[key] = 0;
        else {
          var n = Number(value);
          if (!isFinite(n) || Math.abs(n) > 1000000000000) throw new Error('Valor numérico inválido en ' + key + '.');
          clean[key] = n;
        }
      } else if (type === 'b') {
        clean[key] = value === true || String(value).toLowerCase() === 'true';
      } else {
        var str = value === null || value === undefined ? '' : String(value);
        if (str.length > 5000) throw new Error('Texto demasiado largo en ' + key + '.');
        clean[key] = str;
      }
    });
    if (name === 'products') {
      var pack = item.bulkInfo && typeof item.bulkInfo === 'object' ? item.bulkInfo : {};
      clean.bulkInfo = {
        packType: String(pack.packType || '').substring(0, 20),
        bulkCount: Math.max(0, Number(pack.bulkCount) || 0),
        bulkQty: Math.max(0, Number(pack.bulkQty) || 0),
        bulkCost: Math.max(0, Number(pack.bulkCost) || 0),
        unitCost: Math.max(0, Number(pack.unitCost) || 0)
      };
    }
    if (name !== 'exchangeRateHistory' && !clean.id) throw new Error('Falta el identificador del registro.');
    function requireDate(value, field) {
      var str = String(value || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) throw new Error('Fecha inválida en ' + field + '.');
      var parts = str.split('-').map(Number);
      var check = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
      if (check.getUTCFullYear() !== parts[0] || check.getUTCMonth() !== parts[1] - 1 || check.getUTCDate() !== parts[2]) throw new Error('Fecha inválida en ' + field + '.');
    }
    if (name === 'exchangeRateHistory') {
      requireDate(clean.date, 'date');
      if (!(clean.rate > 0)) throw new Error('La tasa debe ser mayor que cero.');
    }
    if (name === 'products') {
      if (!clean.id || !clean.sku || !clean.name || !clean.category) throw new Error('Producto incompleto.');
      if (['unit','bulk','box'].indexOf(clean.packageType) < 0) throw new Error('La presentación del producto no es válida.');
      if (clean.stock < 0 || clean.minStock < 0 || Math.floor(clean.stock) !== clean.stock || Math.floor(clean.minStock) !== clean.minStock || clean.cost < 0 || clean.price < 0) throw new Error('Existencia, mínimo o precios del producto no válidos.');
      if ([clean.bulkInfo.bulkCount, clean.bulkInfo.bulkQty, clean.bulkInfo.bulkCost, clean.bulkInfo.unitCost].some(function (n) { return !isFinite(n) || n < 0 || n > 1000000000000; })) throw new Error('Desglose de bulto/caja inválido.');
    }
    if (name === 'purchaseHistory') {
      requireDate(clean.date, 'date');
      if (['unit','bulk','box'].indexOf(clean.packageType) < 0 || clean.totalUnits < 0 || Math.floor(clean.totalUnits) !== clean.totalUnits || clean.totalCostBs < 0 || clean.unitCostBs < 0 || !(clean.rateAtPurchase > 0)) throw new Error('El registro de compra contiene valores inválidos.');
    }
    if (name === 'sales') {
      requireDate(clean.date, 'date');
      if (['unit','bulk','box'].indexOf(clean.packageType) < 0 || clean.qty < 1 || Math.floor(clean.qty) !== clean.qty || clean.unitCost < 0 || clean.unitPrice < 0 || clean.total < 0 || clean.totalCost < 0 || !(clean.rateAtSale > 0)) throw new Error('El registro de venta contiene valores inválidos.');
      if (['Pago Móvil','Efectivo Bs.','Efectivo $','Punto de Venta','BioPago'].indexOf(clean.method) < 0) throw new Error('Método de pago no válido.');
    }
    if (name === 'capitalMovements') {
      requireDate(clean.date, 'date');
      if (['aporte_capital','gasto_operativo','retiro_ganancia','ajuste_compra'].indexOf(clean.type) < 0 || !(clean.amount > 0) || !(clean.rateAtMove > 0) || clean.amountUsd < 0) throw new Error('El movimiento de capital contiene valores inválidos.');
    }
    return clean;
  });
}
