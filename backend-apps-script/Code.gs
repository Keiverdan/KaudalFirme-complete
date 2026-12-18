/**
 * ============================================================================
 *  KAUDAL FIRME — Backend en Google Apps Script (Code.gs)
 *  Base de datos: Google Sheets · Frontend: Index.html (Web App)
 * ----------------------------------------------------------------------------
 *  ARCHIVO PRINCIPAL UNIFICADO:
 *   - Incluye el backend original y el módulo Performance.
 *   - Guarda este contenido como Code.gs en el proyecto de Apps Script.
 *   - Auth.gs sigue siendo necesario si contiene las funciones de autenticación.
 *   - El frontend HTML "index" debe permanecer como archivo HTML separado.
 *   - Ejecuta crearHojasYColumnas() una vez para verificar/crear las hojas.
 *   - Implementar > Nueva implementación > Aplicación web.
 * ----------------------------------------------------------------------------
 *  Hojas que se crean automáticamente:
 *   Config · Tasas · Productos · Compras · Ventas · Capital
 *   AuthUsuarios · AuthRoles · AuthSesiones · AuthCodigos · AuthAuditoria · AuthConfig
 * ============================================================================
 */

const APP_TITLE = 'Kaudal Firme';
const DB_FILE_NAME = 'Kaudal Firme - Base de Datos';
const SCHEMA_VERSION = 1;
const LOAD_CHUNK_SIZE = 3000;     // filas por lectura hacia el navegador
const CONFIG_SHEET = 'Config';

/**
 * OPCIONAL: pega aquí el ID de una hoja de cálculo existente para usarla como
 * base de datos. Si lo dejas vacío, se usa (en este orden):
 *   a) la hoja guardada en las propiedades del script,
 *   b) la hoja a la que está vinculado este script (si lo creaste desde Sheets),
 *   c) una hoja nueva "Kaudal Firme - Base de Datos" en tu Drive.
 */
const SPREADSHEET_ID_MANUAL = '';

/* ============================================================================
 *  ESQUEMA DE HOJAS Y COLUMNAS
 *  type: 's' texto · 'sn' texto nullable · 'n' número · 'b' booleano
 * ========================================================================== */
function col_(key, header, type, fmt) {
  return { key: key, header: header, type: type, fmt: fmt || '' };
}

const COLLECTIONS = {
  exchangeRateHistory: {
    sheet: 'Tasas',
    columns: [
      col_('date', 'Fecha', 's'),
      col_('rate', 'Tasa (Bs. por $)', 'n', '#,##0.00'),
      col_('note', 'Nota', 's'),
      col_('updatedAt', 'Actualizado', 's')
    ]
  },

  products: {
    sheet: 'Productos',
    columns: [
      col_('id', 'ID', 's'),
      col_('sku', 'SKU', 's'),
      col_('name', 'Nombre', 's'),
      col_('category', 'Categoría', 's'),
      col_('packageType', 'Presentación (unit/bulk/box)', 's'),
      col_('cost', 'Costo Unit. (Bs.)', 'n', '#,##0.00'),
      col_('price', 'Precio Venta (Bs.)', 'n', '#,##0.00'),
      col_('stock', 'Stock (uds)', 'n', '#,##0'),
      col_('minStock', 'Stock Mínimo', 'n', '#,##0'),
      col_('createdDate', 'Fecha Ingreso', 's'),
      col_('isBulk', 'Es Bulto/Caja', 'b'),
      col_('bulkPackType', 'Pack: Tipo', 's'),
      col_('bulkCount', 'Pack: Cantidad', 'n', '#,##0'),
      col_('bulkQty', 'Pack: Uds por pack', 'n', '#,##0'),
      col_('bulkCost', 'Pack: Costo por pack (Bs.)', 'n', '#,##0.00'),
      col_('bulkUnitCost', 'Pack: Costo unitario (Bs.)', 'n', '#,##0.00')
    ],
    pack_: function (o) {
      var b = o.bulkInfo || {};
      return Object.assign({}, o, {
        bulkPackType: b.packType || '',
        bulkCount: b.bulkCount || 0,
        bulkQty: b.bulkQty || 0,
        bulkCost: b.bulkCost || 0,
        bulkUnitCost: b.unitCost || 0
      });
    },
    unpack_: function (o) {
      var hasPack = o.bulkCount > 0 && o.bulkQty > 0;
      var out = {
        id: o.id, sku: o.sku, name: o.name, category: o.category,
        packageType: o.packageType || 'unit',
        cost: o.cost, price: o.price, stock: o.stock, minStock: o.minStock,
        createdDate: o.createdDate, isBulk: o.isBulk,
        bulkInfo: hasPack ? {
          packType: o.bulkPackType || o.packageType || 'bulk',
          bulkCount: o.bulkCount,
          bulkQty: o.bulkQty,
          bulkCost: o.bulkCost,
          unitCost: o.bulkUnitCost
        } : null
      };
      return out;
    }
  },

  purchaseHistory: {
    sheet: 'Compras',
    columns: [
      col_('id', 'ID', 's'),
      col_('date', 'Fecha', 's'),
      col_('movementId', 'ID Mov. Capital', 'sn'),
      col_('productId', 'ID Producto', 'sn'),
      col_('sku', 'SKU', 's'),
      col_('productName', 'Artículo', 's'),
      col_('category', 'Categoría', 's'),
      col_('packageType', 'Presentación', 's'),
      col_('bulkCount', 'Cant. Packs', 'n', '#,##0'),
      col_('unitsPerPack', 'Uds por Pack', 'n', '#,##0'),
      col_('packCostBs', 'Costo por Pack (Bs.)', 'n', '#,##0.00'),
      col_('totalUnits', 'Unidades Totales', 'n', '#,##0'),
      col_('unitCostBs', 'Costo Unit. (Bs.)', 'n', '#,##0.00'),
      col_('totalCostBs', 'Total Compra (Bs.)', 'n', '#,##0.00'),
      col_('rateAtPurchase', 'Tasa del Día', 'n', '#,##0.00'),
      col_('totalCostUsd', 'Total ($ del día)', 'n', '#,##0.00'),
      col_('note', 'Nota', 's')
    ]
  },

  sales: {
    sheet: 'Ventas',
    columns: [
      col_('id', 'ID', 's'),
      col_('date', 'Fecha', 's'),
      col_('productId', 'ID Producto', 's'),
      col_('productName', 'Artículo', 's'),
      col_('packageType', 'Presentación', 's'),
      col_('qty', 'Cantidad', 'n', '#,##0'),
      col_('unitCost', 'Costo Unit. (Bs.)', 'n', '#,##0.00'),
      col_('unitPrice', 'Precio Unit. (Bs.)', 'n', '#,##0.00'),
      col_('total', 'Total Venta (Bs.)', 'n', '#,##0.00'),
      col_('totalCost', 'Capital/Costo (Bs.)', 'n', '#,##0.00'),
      col_('profit', 'Ganancia (Bs.)', 'n', '#,##0.00'),
      col_('rateAtSale', 'Tasa del Día', 'n', '#,##0.00'),
      col_('totalUsd', 'Total ($ del día)', 'n', '#,##0.00'),
      col_('profitUsd', 'Ganancia ($ del día)', 'n', '#,##0.00'),
      col_('method', 'Método de Pago', 's')
    ]
  },

  capitalMovements: {
    sheet: 'Capital',
    columns: [
      col_('id', 'ID', 's'),
      col_('date', 'Fecha', 's'),
      col_('type', 'Tipo', 's'),
      col_('category', 'Concepto', 's'),
      col_('amount', 'Monto (Bs.)', 'n', '#,##0.00'),
      col_('rateAtMove', 'Tasa del Día', 'n', '#,##0.00'),
      col_('amountUsd', 'Monto ($ del día)', 'n', '#,##0.00'),
      col_('note', 'Detalle', 's')
    ]
  }
};

/* ============================================================================
 *  PUNTO DE ENTRADA DE LA APLICACIÓN WEB
 * ========================================================================== */
function doGet(e) {
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle('Kaudal Firme C.A')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.DEFAULT);
}

/** Menú opcional si el script está vinculado a la hoja de cálculo. */
function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('Kaudal Firme')
      .addItem('Crear / verificar hojas y columnas', 'crearHojasYColumnas')
      .addToUi();
  } catch (err) { /* script independiente: no hay UI de hoja */ }
}

/**
 * ▶ EJECUTAR MANUALMENTE (una vez) desde el editor de Apps Script.
 * Crea las hojas y columnas que falten y deja los encabezados con formato.
 */
function crearHojasYColumnas() {
  var res = setupDatabase_();
  var msg = res.created.length
    ? 'Hojas creadas: ' + res.created.join(', ')
    : 'Todas las hojas ya existían; encabezados verificados.';
  Logger.log(msg + '\nBase de datos: ' + res.ss.getUrl());
  try { res.ss.toast(msg, APP_TITLE, 6); } catch (err) {}
  return msg;
}

/* ============================================================================
 *  API PARA EL FRONTEND (google.script.run)
 * ========================================================================== */


/* ============================================================================
 *  BLOQUEO Y CONTROL DE VERSIONES DE SINCRONIZACIÓN
 *  Evita que dos navegadores sobrescriban simultáneamente sus snapshots.
 *  La escritura por múltiples hojas no es una transacción ACID; el bloqueo
 *  impide concurrencia, no convierte Sheets en una base transaccional.
 * ========================================================================== */
var APP_SYNC_LOCK_PROPERTY_ = 'KAUDAL_ACTIVE_SYNC_LOCK';
var APP_SYNC_LOCK_TTL_MS_ = 30 * 60 * 1000;

function appReadSyncLock_() {
  var raw = PropertiesService.getScriptProperties().getProperty(APP_SYNC_LOCK_PROPERTY_);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { return { invalid: true }; }
}

function appAssertNoSyncInProgress_() {
  var active = appReadSyncLock_();
  if (!active) return;
  if (active.invalid || Number(active.expiresAt || 0) <= Date.now()) {
    throw new Error('SYNC_RECOVERY_REQUIRED: Una sincronización anterior quedó interrumpida. Un administrador debe ejecutar una subida forzada de recuperación.');
  }
  throw new Error('SYNC_BUSY: Hay otra sincronización en curso. Intenta nuevamente cuando finalice.');
}

function appAssertSyncOwner_(syncId, auth) {
  var active = appReadSyncLock_();
  if (!active || active.invalid || String(active.id) !== String(syncId || '') || String(active.userId) !== String(auth.user.id)) {
    throw new Error('SYNC_LOCK_INVALID: La sincronización ya no está activa o pertenece a otra sesión.');
  }
  if (Number(active.expiresAt || 0) <= Date.now()) {
    throw new Error('SYNC_RECOVERY_REQUIRED: La sincronización expiró. Un administrador debe ejecutar una subida forzada de recuperación.');
  }
  active.expiresAt = Date.now() + APP_SYNC_LOCK_TTL_MS_;
  PropertiesService.getScriptProperties().setProperty(APP_SYNC_LOCK_PROPERTY_, JSON.stringify(active));
  return active;
}

function apiBeginSync(expectedVersion, force, sessionToken) {
  expectedVersion = String(expectedVersion || '');
  force = force === true;
  return withLock_(function () {
    var auth = authRequire_(sessionToken, 'data.sync');
    var props = PropertiesService.getScriptProperties();
    var active = appReadSyncLock_();
    if (active) {
      var expired = active.invalid || Number(active.expiresAt || 0) <= Date.now();
      if (!expired) throw new Error('SYNC_BUSY: Otra sesión está sincronizando.');
      if (!force) throw new Error('SYNC_RECOVERY_REQUIRED: La sincronización anterior quedó interrumpida. Contacta a un administrador para recuperar la base de datos.');
      // Sobrescribir tras un bloqueo abandonado solo se permite al administrador.
      authRequire_(sessionToken, 'settings.database.manage');
      props.deleteProperty(APP_SYNC_LOCK_PROPERTY_);
      authAudit_(auth.user.id, auth.user.email, 'SYNC_RECOVERY', 'Se limpió un bloqueo de sincronización vencido.');
    }

    var ss = ensureDatabase_();
    var cfg = readConfig_(ss);
    var currentVersion = String(cfg.version || '');
    if (currentVersion !== expectedVersion) {
      if (!force) {
        return { ok: false, conflict: true, serverVersion: currentVersion, message: 'La base de datos cambió desde la última descarga. Descarga los cambios antes de volver a sincronizar.' };
      }
      authRequire_(sessionToken, 'settings.database.manage');
      authAudit_(auth.user.id, auth.user.email, 'SYNC_FORCE_OVERWRITE', 'Sobrescritura forzada de versión ' + currentVersion + '.');
    }

    var syncId = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty(APP_SYNC_LOCK_PROPERTY_, JSON.stringify({
      id: syncId,
      userId: auth.user.id,
      createdAt: Date.now(),
      expiresAt: Date.now() + APP_SYNC_LOCK_TTL_MS_,
      baseVersion: currentVersion,
      force: force
    }));
    return { ok: true, syncId: syncId, serverVersion: currentVersion, expiresAt: Date.now() + APP_SYNC_LOCK_TTL_MS_ };
  });
}

function apiAbortSync(syncId, sessionToken) {
  return withLock_(function () {
    var auth = authRequire_(sessionToken, 'data.sync');
    var active = appReadSyncLock_();
    if (!active || String(active.id) !== String(syncId || '')) return { ok: false };
    if (String(active.userId) !== String(auth.user.id)) {
      authRequire_(sessionToken, 'settings.database.manage');
    }
    PropertiesService.getScriptProperties().deleteProperty(APP_SYNC_LOCK_PROPERTY_);
    authAudit_(auth.user.id, auth.user.email, 'SYNC_ABORT', 'Sincronización ' + String(syncId).substring(0, 12) + ' liberada.');
    return { ok: true };
  });
}

/** Verifica/crea el esquema y devuelve metadatos para iniciar la carga. */
function apiBootstrap(sessionToken) {
  return withLock_(function () {
    var auth = authRequire_(sessionToken, 'app.access');
    appAssertNoSyncInProgress_();
    var ss = ensureDatabase_();
    var cfg = readConfig_(ss);
    var counts = {};
    Object.keys(COLLECTIONS).forEach(function (name) {
      var permission = authPermissionForCollection_(name, false);
      if (authHasPermission_(auth.user.permissions, permission)) counts[name] = countRows_(ss, name);
    });
    return {
      ok: true,
      initialized: !!cfg.version,
      version: cfg.version || '',
      lastModified: cfg.lastModified || '',
      profile: profileFromConfig_(cfg),
      counts: counts,
      chunkSize: LOAD_CHUNK_SIZE,
      schemaVersion: SCHEMA_VERSION,
      spreadsheetUrl: ss.getUrl(),
      spreadsheetName: ss.getName()
    };
  });
}

/** Devuelve un bloque de filas (ya convertidas a objetos) de una colección. */
function apiLoadChunk(name, offset, limit, sessionToken) {
  return withLock_(function () {
    authRequire_(sessionToken, authPermissionForCollection_(name, false));
    appAssertNoSyncInProgress_();
    var def = COLLECTIONS[name];
    if (!def) throw new Error('Colección desconocida: ' + name);
    var ss = getDb_();
    var sh = ss.getSheetByName(def.sheet);
    if (!sh) return [];
    offset = Math.max(0, Math.floor(Number(offset) || 0));
    limit = Math.max(1, Math.min(LOAD_CHUNK_SIZE, Math.floor(Number(limit) || LOAD_CHUNK_SIZE)));
    var last = sh.getLastRow();
    var start = 2 + offset;
    if (start > last) return [];
    var n = Math.min(limit, last - start + 1);
    var values = sh.getRange(start, 1, n, def.columns.length).getValues();
    var tz = ss.getSpreadsheetTimeZone();
    var out = [];
    values.forEach(function (row) {
      if (row[0] === '' || row[0] === null) return;
      out.push(rowToObj_(def, row, tz));
    });
    return out;
  });
}

/**
 * Consulta una colección por páginas reales en el servidor.
 * Orden: registros más recientes primero (orden inverso al de la hoja).
 * Filtros admitidos: q, dateFrom, dateTo, packageType, stockState, method.
 * La consulta filtrada se procesa en Apps Script; solo la página solicitada
 * se devuelve al navegador. Sin filtros, Sheets lee directamente el rango.
 */
function apiQueryCollection(name, page, pageSize, filters, sessionToken) {
  return withLock_(function () {
    authRequire_(sessionToken, authPermissionForCollection_(name, false));
    appAssertNoSyncInProgress_();
    return apiQueryCollectionUnlocked_(name, page, pageSize, filters);
  });
}

function apiQueryCollectionUnlocked_(name, page, pageSize, filters) {
  var def = COLLECTIONS[name];
  if (!def) throw new Error('Colección desconocida: ' + name);

  var p = Math.max(1, Math.floor(Number(page) || 1));
  var size = Math.max(1, Math.min(100, Math.floor(Number(pageSize) || 50)));
  filters = filters && typeof filters === 'object' && !Array.isArray(filters) ? filters : {};
  var q = String(filters.q || '').trim().toLowerCase().substring(0, 100);
  var dateFrom = String(filters.dateFrom || '').trim();
  var dateTo = String(filters.dateTo || '').trim();
  var packageType = String(filters.packageType || '').trim();
  var stockState = String(filters.stockState || '').trim();
  var method = String(filters.method || '').trim();
  var dateRe = /^\d{4}-\d{2}-\d{2}$/;
  if ((dateFrom && !dateRe.test(dateFrom)) || (dateTo && !dateRe.test(dateTo))) {
    throw new Error('El rango de fechas no es válido.');
  }
  if (['', 'low', 'ok'].indexOf(stockState) < 0) throw new Error('El filtro de stock no es válido.');
  if (name !== 'products' && stockState) throw new Error('El filtro de stock solo aplica al inventario.');
  if (packageType && ['unit', 'bulk', 'box'].indexOf(packageType) < 0) throw new Error('La presentación no es válida.');
  if (method && name !== 'sales') throw new Error('El filtro de método de pago solo aplica a ventas.');

  var ss = getDb_();
  var sh = ss.getSheetByName(def.sheet);
  var last = sh ? sh.getLastRow() : 1;
  var totalRaw = Math.max(0, last - 1);
  var hasFilters = !!(q || dateFrom || dateTo || packageType || stockState || method);
  var tz = ss.getSpreadsheetTimeZone();
  var resultRows = [];
  var total = totalRaw;

  if (!hasFilters) {
    // Sin filtros, lee únicamente la página pedida.
    var pages = Math.ceil(totalRaw / size);
    p = Math.min(p, Math.max(1, pages));
    if (totalRaw > 0) {
      var endRow = last - ((p - 1) * size);
      var startRow = Math.max(2, endRow - size + 1);
      var count = Math.max(0, endRow - startRow + 1);
      if (count) {
        resultRows = sh.getRange(startRow, 1, count, def.columns.length).getValues().reverse()
          .filter(function (row) { return row[0] !== '' && row[0] !== null; })
          .map(function (row) { return rowToObj_(def, row, tz); });
      }
    }
  } else {
    // Escanea en bloques desde los registros más recientes. La memoria solo
    // conserva la página solicitada, no una copia de toda la colección.
    var scanChunkSize = 5000;
    var pageRows = [];
    var matchingRows = 0;

    function rowMatches_(obj) {
      var rowDate = String(obj.date || obj.createdDate || '').substring(0, 10);
      if (dateFrom && (!rowDate || rowDate < dateFrom)) return false;
      if (dateTo && (!rowDate || rowDate > dateTo)) return false;
      if (packageType && String(obj.packageType || '') !== packageType) return false;
      if (method && String(obj.method || '') !== method) return false;
      if (stockState === 'low' && !(Number(obj.stock) <= Number(obj.minStock))) return false;
      if (stockState === 'ok' && !(Number(obj.stock) > Number(obj.minStock))) return false;
      if (q) {
        var haystack = Object.keys(obj).map(function (key) {
          var value = obj[key];
          return value && typeof value === 'object' ? JSON.stringify(value) : String(value === null || value === undefined ? '' : value);
        }).join(' ').toLowerCase();
        if (haystack.indexOf(q) < 0) return false;
      }
      return true;
    }

    function collectFilteredPage_(targetPage) {
      var collected = [];
      var matchCount = 0;
      var wantedStart = (targetPage - 1) * size;
      var wantedEnd = wantedStart + size;
      var cursorEnd = last;
      while (cursorEnd >= 2) {
        var chunkStart = Math.max(2, cursorEnd - scanChunkSize + 1);
        var chunk = sh.getRange(chunkStart, 1, cursorEnd - chunkStart + 1, def.columns.length).getValues().reverse();
        chunk.forEach(function (row) {
          if (row[0] === '' || row[0] === null) return;
          var obj = rowToObj_(def, row, tz);
          if (!rowMatches_(obj)) return;
          if (matchCount >= wantedStart && matchCount < wantedEnd) collected.push(obj);
          matchCount++;
        });
        cursorEnd = chunkStart - 1;
      }
      return { rows: collected, total: matchCount };
    }

    var firstScan = collectFilteredPage_(p);
    total = firstScan.total;
    var filteredPages = Math.ceil(total / size);
    var clampedPage = Math.min(p, Math.max(1, filteredPages));
    if (total && clampedPage !== p) {
      var lastPageScan = collectFilteredPage_(clampedPage);
      resultRows = lastPageScan.rows;
    } else {
      resultRows = firstScan.rows;
    }
    p = clampedPage;
  }

  return {
    ok: true,
    collection: name,
    rows: resultRows,
    total: total,
    page: total ? p : 1,
    pageSize: size,
    totalPages: Math.ceil(total / size),
    hasNext: total > 0 && p < Math.ceil(total / size),
    hasPrevious: total > 0 && p > 1
  };

}

/** Guarda el perfil del negocio en la hoja Config. */
function apiSaveProfile(profile, syncId, sessionToken) {
  return withLock_(function () {
    var auth = authRequire_(sessionToken, 'data.sync');
    appAssertSyncOwner_(syncId, auth);
    var canEditBusiness = authHasPermission_(auth.user.permissions, 'settings.business.write');
    var canEditRates = authHasPermission_(auth.user.permissions, 'rates.write');
    if (!canEditBusiness && !canEditRates) throw new Error('AUTH_FORBIDDEN: No tienes permiso para actualizar el perfil del negocio.');

    var ss = ensureDatabase_();
    profile = profile || {};
    var businessName = String(profile.businessName || 'Mi Negocio Ordenado').trim().substring(0, 120);
    var ownerName = String(profile.ownerName || '').trim().substring(0, 120);
    var currency = String(profile.currency || 'Bs.').trim().substring(0, 12);
    var rate = Number(profile.exchangeRate);
    if (!businessName || !isFinite(rate) || rate <= 0 || rate > 1000000000) throw new Error('Perfil del negocio inválido.');

    if (canEditBusiness) {
      writeConfig_(ss, { businessName: businessName, ownerName: ownerName, currency: currency, exchangeRate: rate });
    } else {
      // rates.write puede persistir la tasa reflejada en profile.exchangeRate,
      // pero nunca cambiar el nombre, responsable o moneda del negocio.
      var current = profileFromConfig_(readConfig_(ss));
      if (businessName !== current.businessName || ownerName !== current.ownerName || currency !== current.currency) {
        throw new Error('AUTH_FORBIDDEN: Solo puedes actualizar la tasa cambiaria.');
      }
      writeConfig_(ss, { exchangeRate: rate });
    }
    return { ok: true };
  });
}

/**
 * Guarda un bloque de filas de una colección.
 *  - startIndex: posición (0-based) del primer registro del bloque.
 *  - totalRows : total de registros de la colección (para limpiar sobrantes).
 */
function apiSaveChunk(name, rows, startIndex, totalRows, syncId, sessionToken) {
  return withLock_(function () {
    var auth = authRequire_(sessionToken, authPermissionForCollection_(name, true));
    appAssertSyncOwner_(syncId, auth);
    var def = COLLECTIONS[name];
    if (!def) throw new Error('Colección desconocida: ' + name);
    var ss = getDb_();
    var sh = ss.getSheetByName(def.sheet);
    if (!sh) { setupDatabase_(); sh = ss.getSheetByName(def.sheet); }

    rows = authValidateRows_(name, rows || []);
    startIndex = Math.max(0, Math.floor(Number(startIndex) || 0));
    totalRows = Math.max(0, Math.floor(Number(totalRows) || 0));
    if (startIndex + rows.length > totalRows || totalRows > 200000) throw new Error('Rango de sincronización inválido.');
    var nCols = def.columns.length;

    if (rows.length > 0) {
      var values = rows.map(function (o) { return objToRow_(def, o); });
      var firstRow = startIndex + 2;
      var lastNeeded = firstRow + values.length - 1;
      if (sh.getMaxRows() < lastNeeded) {
        sh.insertRowsAfter(sh.getMaxRows(), lastNeeded - sh.getMaxRows());
      }
      applyTextFormats_(sh, def, firstRow, values.length);
      sh.getRange(firstRow, 1, values.length, nCols).setValues(values);
    }

    // Último bloque: limpiar filas sobrantes de guardados anteriores
    if (startIndex + rows.length >= totalRows) {
      var firstExtra = totalRows + 2;
      var maxRows = sh.getMaxRows();
      if (firstExtra <= maxRows) {
        sh.getRange(firstExtra, 1, maxRows - firstExtra + 1, nCols).clearContent();
      }
    }
    return { ok: true, written: rows.length };
  });
}

/** Cierra una sincronización: genera una nueva versión de la base de datos. */
function apiFinishSync(syncId, sessionToken) {
  return withLock_(function () {
    var auth = authRequire_(sessionToken, 'data.sync');
    appAssertSyncOwner_(syncId, auth);
    var ss = ensureDatabase_();
    var version = Utilities.getUuid();
    var lastModified = new Date().toISOString();
    writeConfig_(ss, {
      schemaVersion: SCHEMA_VERSION,
      version: version,
      lastModified: lastModified
    });
    perfInvalidateDataCache_();
    PropertiesService.getScriptProperties().deleteProperty(APP_SYNC_LOCK_PROPERTY_);
    return { ok: true, version: version, lastModified: lastModified };
  });
}

/** Crea/verifica hojas y columnas desde el botón de la app. */
function apiSetup(sessionToken) {
  return withLock_(function () {
    authRequire_(sessionToken, 'settings.database.manage');
    var res = setupDatabase_();
    return {
      ok: true,
      created: res.created,
      spreadsheetUrl: res.ss.getUrl(),
      spreadsheetName: res.ss.getName()
    };
  });
}

/* ============================================================================
 *  BASE DE DATOS: LOCALIZAR HOJA, CREAR ESQUEMA
 * ========================================================================== */
function getDb_() {
  var props = PropertiesService.getScriptProperties();
  var ss = null;

  if (SPREADSHEET_ID_MANUAL) {
    ss = SpreadsheetApp.openById(SPREADSHEET_ID_MANUAL);
  }
  if (!ss) {
    var savedId = props.getProperty('SPREADSHEET_ID');
    if (savedId) {
      try { ss = SpreadsheetApp.openById(savedId); } catch (err) { ss = null; }
    }
  }
  if (!ss) {
    try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (err) { ss = null; }
  }
  if (!ss) {
    ss = SpreadsheetApp.create(DB_FILE_NAME);
  }
  if (props.getProperty('SPREADSHEET_ID') !== ss.getId()) {
    props.setProperty('SPREADSHEET_ID', ss.getId());
  }
  return ss;
}

function expectedSheetDefs_() {
  var defs = [{ name: CONFIG_SHEET, headers: ['Clave', 'Valor'], columns: null }];
  Object.keys(COLLECTIONS).forEach(function (key) {
    var c = COLLECTIONS[key];
    defs.push({
      name: c.sheet,
      headers: c.columns.map(function (x) { return x.header; }),
      columns: c.columns
    });
  });
  if (typeof authSheetDefinitions_ === 'function') {
    defs = defs.concat(authSheetDefinitions_());
  }
  return defs;
}

/** Comprueba que existan hojas y encabezados; si no, ejecuta la creación. */
function ensureDatabase_() {
  var ss = getDb_();
  var ok = expectedSheetDefs_().every(function (d) {
    var sh = ss.getSheetByName(d.name);
    if (!sh || sh.getMaxColumns() < d.headers.length) return false;
    var current = sh.getRange(1, 1, 1, d.headers.length).getValues()[0];
    return current.join('|') === d.headers.join('|');
  });
  if (!ok) return setupDatabase_().ss;
  return ss;
}

/** Crea las hojas y columnas (idempotente: no borra datos existentes). */
function setupDatabase_() {
  var ss = getDb_();
  var created = [];

  expectedSheetDefs_().forEach(function (d) {
    var sh = ss.getSheetByName(d.name);
    if (!sh) { sh = ss.insertSheet(d.name); created.push(d.name); }

    var nCols = d.headers.length;
    if (sh.getMaxColumns() < nCols) {
      sh.insertColumnsAfter(sh.getMaxColumns(), nCols - sh.getMaxColumns());
    }
    if (sh.getMaxRows() < 2) sh.insertRowsAfter(sh.getMaxRows(), 2 - sh.getMaxRows());

    sh.getRange(1, 1, 1, nCols).setValues([d.headers])
      .setFontWeight('bold').setFontColor('#ffffff').setBackground('#1e293b');
    sh.setFrozenRows(1);

    var dataRows = sh.getMaxRows() - 1;
    if (d.columns) {
      d.columns.forEach(function (c, i) {
        var rng = sh.getRange(2, i + 1, dataRows, 1);
        if (c.type === 's' || c.type === 'sn') rng.setNumberFormat('@');
        else if (c.fmt) rng.setNumberFormat(c.fmt);
      });
      sh.setColumnWidths(1, nCols, 135);
    } else {
      sh.getRange(2, 1, dataRows, nCols).setNumberFormat('@');
      sh.setColumnWidths(1, nCols, 160);
    }
  });

  // Quitar la hoja por defecto si quedó vacía
  ['Hoja 1', 'Hoja1', 'Sheet1'].forEach(function (n) {
    var s = ss.getSheetByName(n);
    if (s && ss.getSheets().length > 1 && s.getLastRow() === 0) ss.deleteSheet(s);
  });

  // Valores por defecto en Config (sin pisar los existentes)
  var cfg = readConfig_(ss);
  var defaults = {};
  if (!('schemaVersion' in cfg)) defaults.schemaVersion = SCHEMA_VERSION;
  if (!('businessName' in cfg)) defaults.businessName = 'Mi Negocio Ordenado';
  if (!('ownerName' in cfg)) defaults.ownerName = 'Emprendedor';
  if (!('currency' in cfg)) defaults.currency = 'Bs.';
  if (!('exchangeRate' in cfg)) defaults.exchangeRate = 900;
  if (Object.keys(defaults).length) writeConfig_(ss, defaults);
  if (typeof authEnsureDefaults_ === 'function') authEnsureDefaults_(ss);

  return { ss: ss, created: created };
}

/* ============================================================================
 *  CONFIG (clave / valor)
 * ========================================================================== */
function readConfig_(ss) {
  var cfg = {};
  var sh = ss.getSheetByName(CONFIG_SHEET);
  if (!sh) return cfg;
  var last = sh.getLastRow();
  if (last < 2) return cfg;
  sh.getRange(2, 1, last - 1, 2).getValues().forEach(function (r) {
    if (r[0] !== '' && r[0] !== null) cfg[String(r[0])] = (r[1] === null ? '' : String(r[1]));
  });
  return cfg;
}

function writeConfig_(ss, updates) {
  var sh = ss.getSheetByName(CONFIG_SHEET);
  if (!sh) { setupDatabase_(); sh = ss.getSheetByName(CONFIG_SHEET); }
  var last = sh.getLastRow();
  var existing = last >= 2 ? sh.getRange(2, 1, last - 1, 2).getValues() : [];
  var rowByKey = {};
  existing.forEach(function (r, i) { rowByKey[String(r[0])] = i; });

  Object.keys(updates).forEach(function (k) {
    var v = (updates[k] === null || updates[k] === undefined) ? '' : String(updates[k]);
    if (Object.prototype.hasOwnProperty.call(rowByKey, k)) {
      existing[rowByKey[k]][1] = v;
    } else {
      existing.push([k, v]);
      rowByKey[k] = existing.length - 1;
    }
  });

  if (existing.length) {
    if (sh.getMaxRows() < existing.length + 1) {
      sh.insertRowsAfter(sh.getMaxRows(), existing.length + 1 - sh.getMaxRows());
    }
    var rng = sh.getRange(2, 1, existing.length, 2);
    rng.setNumberFormat('@');
    rng.setValues(existing.map(function (r) { return [String(r[0]), String(r[1])]; }));
  }
}

function profileFromConfig_(cfg) {
  var rate = Number(cfg.exchangeRate);
  return {
    businessName: cfg.businessName || 'Mi Negocio Ordenado',
    ownerName: cfg.ownerName || 'Emprendedor',
    currency: cfg.currency || 'Bs.',
    exchangeRate: rate > 0 ? rate : 900
  };
}

/* ============================================================================
 *  CONVERSIÓN OBJETO <-> FILA
 * ========================================================================== */
function countRows_(ss, name) {
  var sh = ss.getSheetByName(COLLECTIONS[name].sheet);
  if (!sh) return 0;
  return Math.max(0, sh.getLastRow() - 1);
}

function castOut_(type, v) {
  switch (type) {
    case 'n':
      var x = Number(v);
      return isFinite(x) ? x : 0;
    case 'b':
      return v === true || v === 'true' || v === 1;
    default:
      return (v === null || v === undefined) ? '' : String(v);
  }
}

function castString_(v, key, tz) {
  if (v instanceof Date) {
    return /date/i.test(key) ? Utilities.formatDate(v, tz, 'yyyy-MM-dd') : v.toISOString();
  }
  return (v === null || v === undefined) ? '' : String(v);
}

function castIn_(type, v, key, tz) {
  switch (type) {
    case 'n':
      if (typeof v === 'number') return v;
      var x = Number(String(v).replace(',', '.'));
      return isFinite(x) ? x : 0;
    case 'b':
      return v === true || String(v).toLowerCase() === 'true';
    case 'sn':
      var s = castString_(v, key, tz);
      return s === '' ? null : s;
    default:
      return castString_(v, key, tz);
  }
}

function objToRow_(def, o) {
  var src = def.pack_ ? def.pack_(o || {}) : (o || {});
  return def.columns.map(function (c) { return castOut_(c.type, src[c.key]); });
}

function rowToObj_(def, row, tz) {
  var obj = {};
  def.columns.forEach(function (c, i) { obj[c.key] = castIn_(c.type, row[i], c.key, tz); });
  return def.unpack_ ? def.unpack_(obj) : obj;
}

/** Fuerza formato de texto en columnas de texto para evitar que Sheets convierta fechas/fórmulas. */
function applyTextFormats_(sh, def, firstRow, numRows) {
  var i = 0;
  var cols = def.columns;
  while (i < cols.length) {
    if (cols[i].type === 's' || cols[i].type === 'sn') {
      var j = i;
      while (j + 1 < cols.length && (cols[j + 1].type === 's' || cols[j + 1].type === 'sn')) j++;
      sh.getRange(firstRow, i + 1, numRows, j - i + 1).setNumberFormat('@');
      i = j + 1;
    } else {
      i++;
    }
  }
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try { return fn(); } finally { lock.releaseLock(); }
}


/******************************************************************************
 * INICIO DEL MÓDULO PERFORMANCE.GS INTEGRADO
 * Las funciones originales del backend se mantienen arriba.
 ******************************************************************************/

/**
 * ============================================================================
 *  KAUDAL FIRME — MÓDULO DE RENDIMIENTO INTEGRADO
 *  Este módulo forma parte del mismo archivo que el backend principal.
 *  Auth.gs continúa siendo una dependencia si allí están las funciones auth*.
 *
 *  APIs públicas:
 *   apiPerfPage(collection, page, pageSize, filters, fields, sessionToken)
 *   apiPerfBatchWrite(operations, sessionToken)
 *   apiPerfDashboardSummary(sessionToken)
 *   apiPerfGetProduct(id, sessionToken)
 *
 * Importante:
 * - Las consultas validan sesion y permiso en cada llamada, incluso si hay cache.
 * - La cache contiene datos de lectura, nunca sesiones, contrasenas ni hashes.
 * - CacheService es una cache temporal: el codigo siempre puede reconstruir el dato.
 * - Las escrituras invalidan el namespace de cache mediante una revision.
 * ============================================================================
 */

var PERF_CACHE_TTL_SECONDS = 60;
var PERF_PAGE_SIZE_DEFAULT = 50;
var PERF_PAGE_SIZE_MAX = 100;
var PERF_REVISION_PROPERTY = 'KF_DATA_REVISION_V1';
var PERF_TOTAL_WRITE_LIMIT = 500;
var PERF_MAX_OPERATIONS = 5;

function perfCache_() {
  return CacheService.getScriptCache();
}

function perfRevision_() {
  return PropertiesService.getScriptProperties().getProperty(PERF_REVISION_PROPERTY) || '1';
}

/** Invalida todas las claves lógicas sin recorrer CacheService. */
function perfInvalidateDataCache_() {
  var props = PropertiesService.getScriptProperties();
  var next = String(Number(props.getProperty(PERF_REVISION_PROPERTY) || 1) + 1);
  props.setProperty(PERF_REVISION_PROPERTY, next);
  return next;
}

function perfCacheKey_(kind, payload) {
  var raw = JSON.stringify({
    revision: perfRevision_(),
    kind: kind,
    payload: payload
  });
  return 'KF_PERF_' + authSha256Hex_(raw).substring(0, 48);
}

function perfTryCacheGet_(key) {
  try {
    var raw = perfCache_().get(key);
    return raw ? JSON.parse(raw) : null;
  } catch (err) {
    return null;
  }
}

function perfTryCachePut_(key, value, ttl) {
  try {
    var raw = JSON.stringify(value);
    // CacheService limita cada valor a 100 KB; no fallamos la operacion si excede.
    if (raw.length <= 95000) perfCache_().put(key, raw, ttl || PERF_CACHE_TTL_SECONDS);
  } catch (err) {
    console.warn('No se pudo guardar en cache: ' + err.message);
  }
}

function perfProjectFields_(name, row, fields) {
  if (!Array.isArray(fields) || !fields.length) return row;
  var def = COLLECTIONS[name];
  var allowed = {};
  def.columns.forEach(function (c) { allowed[c.key] = true; });
  if (name === 'products') allowed.bulkInfo = true;
  var out = {};
  fields.forEach(function (field) {
    if (allowed[field] && Object.prototype.hasOwnProperty.call(row, field)) out[field] = row[field];
  });
  // Mantener siempre la clave para editar o ejecutar una accion sobre el registro.
  var key = name === 'exchangeRateHistory' ? 'date' : 'id';
  if (row[key] !== undefined) out[key] = row[key];
  return out;
}

/**
 * Consulta paginada de servidor con cache.
 * filters admite: q, dateFrom, dateTo, packageType, stockState y method.
 * fields permite devolver solo las propiedades necesarias al navegador.
 */
function apiPerfPage(name, page, pageSize, filters, fields, sessionToken) {
  return withLock_(function () {
    // La autorizacion ocurre ANTES de consultar la cache.
    authRequire_(sessionToken, authPermissionForCollection_(name, false));
    appAssertNoSyncInProgress_();

    if (!COLLECTIONS[name]) throw new Error('Coleccion desconocida.');
    var p = Math.max(1, Math.floor(Number(page) || 1));
    var size = Math.max(1, Math.min(PERF_PAGE_SIZE_MAX, Math.floor(Number(pageSize) || PERF_PAGE_SIZE_DEFAULT)));
    var normalizedFilters = filters && typeof filters === 'object' && !Array.isArray(filters) ? filters : {};
    var normalizedFields = Array.isArray(fields) ? fields.map(String).slice(0, 30).sort() : [];
    var key = perfCacheKey_('page', {
      collection: name,
      page: p,
      pageSize: size,
      filters: normalizedFilters,
      fields: normalizedFields
    });

    var cached = perfTryCacheGet_(key);
    if (cached) {
      cached.cacheHit = true;
      return cached;
    }

    // Consulta propia: lee solo las columnas necesarias para la salida y los filtros.
    var result = perfQueryPage_(name, p, size, normalizedFilters, normalizedFields);
    result.rows = result.rows.map(function (row) { return perfProjectFields_(name, row, normalizedFields); });
    result.revision = perfRevision_();
    result.cacheHit = false;
    perfTryCachePut_(key, result, PERF_CACHE_TTL_SECONDS);
    return result;
  });
}


function perfAllowedSearchFields_(name) {
  var map = {
    exchangeRateHistory: ['date', 'note'],
    products: ['sku', 'name', 'category'],
    purchaseHistory: ['productName', 'sku', 'note'],
    sales: ['productName', 'date', 'method'],
    capitalMovements: ['date', 'category', 'note', 'type']
  };
  return map[name] || [];
}

function perfQueryColumns_(name, outputFields, filters) {
  var def = COLLECTIONS[name];
  var allKeys = def.columns.map(function (c) { return c.key; });
  var selected = {};
  (outputFields && outputFields.length ? outputFields : allKeys).forEach(function (k) { selected[k] = true; });
  selected[name === 'exchangeRateHistory' ? 'date' : 'id'] = true;

  if (filters.dateFrom || filters.dateTo) {
    if (allKeys.indexOf('date') >= 0) selected.date = true;
    if (allKeys.indexOf('createdDate') >= 0) selected.createdDate = true;
  }
  if (filters.packageType) selected.packageType = true;
  if (filters.stockState) { selected.stock = true; selected.minStock = true; }
  if (filters.method) selected.method = true;

  var q = String(filters.q || '').trim();
  if (q) {
    var searchFields = Array.isArray(filters.searchFields) ? filters.searchFields : perfAllowedSearchFields_(name);
    searchFields.forEach(function (k) {
      if (allKeys.indexOf(k) >= 0) selected[k] = true;
    });
  }
  if (name === 'products' && selected.bulkInfo) {
    ['bulkCount', 'bulkQty', 'bulkCost', 'bulkUnitCost', 'bulkPackType', 'packageType'].forEach(function (k) { selected[k] = true; });
  }

  return allKeys.map(function (k, i) { return selected[k] ? i : -1; }).filter(function (i) { return i >= 0; });
}

function perfReadSparseRows_(sheet, def, startRow, rowCount, selectedIndexes) {
  var sparse = [];
  for (var r = 0; r < rowCount; r++) sparse.push(new Array(def.columns.length));
  if (!rowCount || !selectedIndexes.length) return sparse;
  var groups = [];
  var i = 0;
  while (i < selectedIndexes.length) {
    var first = selectedIndexes[i];
    var last = first;
    var j = i + 1;
    while (j < selectedIndexes.length && selectedIndexes[j] === last + 1) { last = selectedIndexes[j]; j++; }
    groups.push({ first: first, width: last - first + 1 });
    i = j;
  }
  groups.forEach(function (g) {
    var values = sheet.getRange(startRow, g.first + 1, rowCount, g.width).getValues();
    for (var r = 0; r < rowCount; r++) {
      for (var c = 0; c < g.width; c++) sparse[r][g.first + c] = values[r][c];
    }
  });
  return sparse;
}

function perfSparseRowToObject_(name, def, row, tz, selectedIndexes) {
  var obj = {};
  selectedIndexes.forEach(function (i) {
    var col = def.columns[i];
    obj[col.key] = castIn_(col.type, row[i], col.key, tz);
  });
  if (name === 'products' && (selectedIndexes.length === def.columns.length || obj.bulkCount !== undefined || obj.bulkQty !== undefined)) {
    var hasPack = Number(obj.bulkCount || 0) > 0 && Number(obj.bulkQty || 0) > 0;
    obj.bulkInfo = hasPack ? {
      packType: obj.bulkPackType || obj.packageType || 'bulk',
      bulkCount: Number(obj.bulkCount || 0),
      bulkQty: Number(obj.bulkQty || 0),
      bulkCost: Number(obj.bulkCost || 0),
      unitCost: Number(obj.bulkUnitCost || 0)
    } : null;
    delete obj.bulkPackType;
    delete obj.bulkCount;
    delete obj.bulkQty;
    delete obj.bulkCost;
    delete obj.bulkUnitCost;
    if (obj.packageType === undefined) obj.packageType = 'unit';
  }
  return obj;
}

function perfQueryPage_(name, page, pageSize, filters, outputFields) {
  var def = COLLECTIONS[name];
  var ss = getDb_();
  var sheet = ss.getSheetByName(def.sheet);
  var lastRow = sheet ? sheet.getLastRow() : 1;
  var totalRaw = Math.max(0, lastRow - 1);
  var tz = ss.getSpreadsheetTimeZone();
  var selectedIndexes = perfQueryColumns_(name, outputFields, filters);
  var q = String(filters.q || '').trim().toLowerCase().substring(0, 100);
  var searchFields = Array.isArray(filters.searchFields) ? filters.searchFields : perfAllowedSearchFields_(name);
  var dateFrom = String(filters.dateFrom || '');
  var dateTo = String(filters.dateTo || '');
  var packageType = String(filters.packageType || '');
  var stockState = String(filters.stockState || '');
  var method = String(filters.method || '');
  var dateRe = /^\d{4}-\d{2}-\d{2}$/;
  if ((dateFrom && !dateRe.test(dateFrom)) || (dateTo && !dateRe.test(dateTo))) throw new Error('El rango de fechas no es valido.');
  if (['', 'low', 'ok'].indexOf(stockState) < 0) throw new Error('El filtro de stock no es valido.');
  if (name !== 'products' && stockState) throw new Error('El filtro de stock solo aplica al inventario.');
  if (packageType && ['unit', 'bulk', 'box'].indexOf(packageType) < 0) throw new Error('La presentacion no es valida.');
  if (method && name !== 'sales') throw new Error('El filtro de metodo de pago solo aplica a ventas.');

  function matches_(o) {
    var d = String(o.date || o.createdDate || '').substring(0, 10);
    if (dateFrom && (!d || d < dateFrom)) return false;
    if (dateTo && (!d || d > dateTo)) return false;
    if (packageType && String(o.packageType || '') !== packageType) return false;
    if (method && String(o.method || '') !== method) return false;
    if (stockState === 'low' && !(Number(o.stock) <= Number(o.minStock))) return false;
    if (stockState === 'ok' && !(Number(o.stock) > Number(o.minStock))) return false;
    if (q) {
      var found = searchFields.some(function (field) {
        return String(o[field] === undefined || o[field] === null ? '' : o[field]).toLowerCase().indexOf(q) >= 0;
      });
      if (!found) return false;
    }
    return true;
  }

  var hasFilters = !!(q || dateFrom || dateTo || packageType || stockState || method);
  var rows = [];
  var total = totalRaw;
  var p = page;
  if (!hasFilters) {
    var maxPages = Math.ceil(totalRaw / pageSize);
    p = Math.min(p, Math.max(1, maxPages));
    var offset = (p - 1) * pageSize;
    var start = 2 + offset;
    var n = Math.max(0, Math.min(pageSize, lastRow - start + 1));
    if (n > 0 && sheet) {
      var sparseRows = perfReadSparseRows_(sheet, def, start, n, selectedIndexes);
      sparseRows.forEach(function (row) {
        if (row[0] !== '' && row[0] !== null) rows.push(perfSparseRowToObject_(name, def, row, tz, selectedIndexes));
      });
    }
  } else {
    // Filtrado en servidor: se leen solo las columnas de salida/filtro en bloques.
    // No se envian todas las filas al browser. CacheService evita repetir la consulta.
    var scanSize = 2500;
    var matched = 0;
    var wantedStart = (p - 1) * pageSize;
    var wantedEnd = wantedStart + pageSize;
    var startRow = 2;
    while (startRow <= lastRow) {
      var nRows = Math.min(scanSize, lastRow - startRow + 1);
      var block = perfReadSparseRows_(sheet, def, startRow, nRows, selectedIndexes);
      block.forEach(function (row) {
        if (row[0] === '' || row[0] === null) return;
        var obj = perfSparseRowToObject_(name, def, row, tz, selectedIndexes);
        if (!matches_(obj)) return;
        if (matched >= wantedStart && matched < wantedEnd) rows.push(perfProjectFields_(name, obj, outputFields));
        matched++;
      });
      startRow += nRows;
    }
    total = matched;
    var pages = Math.ceil(total / pageSize);
    var clamped = Math.min(p, Math.max(1, pages));
    if (total > 0 && clamped !== p) {
      p = clamped;
      rows = [];
      matched = 0;
      wantedStart = (p - 1) * pageSize;
      wantedEnd = wantedStart + pageSize;
      startRow = 2;
      while (startRow <= lastRow) {
        nRows = Math.min(scanSize, lastRow - startRow + 1);
        block = perfReadSparseRows_(sheet, def, startRow, nRows, selectedIndexes);
        block.forEach(function (row) {
          if (row[0] === '' || row[0] === null) return;
          var obj = perfSparseRowToObject_(name, def, row, tz, selectedIndexes);
          if (!matches_(obj)) return;
          if (matched >= wantedStart && matched < wantedEnd) rows.push(perfProjectFields_(name, obj, outputFields));
          matched++;
        });
        startRow += nRows;
      }
    }
  }

  return {
    ok: true,
    collection: name,
    rows: rows,
    total: total,
    page: total ? p : 1,
    pageSize: pageSize,
    totalPages: Math.ceil(total / pageSize),
    hasNext: total > 0 && p < Math.ceil(total / pageSize),
    hasPrevious: total > 0 && p > 1
  };
}

function perfRecordKey_(name, row) {
  return name === 'exchangeRateHistory' ? String(row.date || '') : String(row.id || '');
}

function perfRowKeyFromSheet_(name, rawKey) {
  return String(rawKey === null || rawKey === undefined ? '' : rawKey);
}

function perfEnsureRows_(sheet, neededLastRow) {
  if (sheet.getMaxRows() < neededLastRow) {
    sheet.insertRowsAfter(sheet.getMaxRows(), neededLastRow - sheet.getMaxRows());
  }
}

function perfWriteUpdateGroups_(sheet, def, updates) {
  if (!updates.length) return;
  updates.sort(function (a, b) { return a.row - b.row; });
  var i = 0;
  while (i < updates.length) {
    var group = [updates[i]];
    var j = i + 1;
    while (j < updates.length && updates[j].row === group[group.length - 1].row + 1) {
      group.push(updates[j]);
      j++;
    }
    var firstRow = group[0].row;
    var matrix = group.map(function (x) { return x.values; });
    applyTextFormats_(sheet, def, firstRow, matrix.length);
    sheet.getRange(firstRow, 1, matrix.length, def.columns.length).setValues(matrix);
    i = j;
  }
}

function perfDeleteRowsGrouped_(sheet, rowNumbers) {
  if (!rowNumbers.length) return;
  var rows = Array.from(new Set(rowNumbers)).sort(function (a, b) { return b - a; });
  var i = 0;
  while (i < rows.length) {
    var high = rows[i];
    var low = high;
    var j = i + 1;
    while (j < rows.length && rows[j] === low - 1) {
      low = rows[j];
      j++;
    }
    sheet.deleteRows(low, high - low + 1);
    i = j;
  }
}

/**
 * Ejecuta un upsert y/o borrado de una coleccion con pocas lecturas/escrituras:
 * - Una lectura de la columna clave.
 * - Actualizaciones agrupadas por rangos contiguos.
 * - Nuevos registros en un unico setValues.
 * - Borrados agrupados de abajo hacia arriba.
 */
function perfApplyCollectionOperation_(ss, name, operation) {
  var def = COLLECTIONS[name];
  var sheet = ss.getSheetByName(def.sheet);
  if (!sheet) {
    setupDatabase_();
    sheet = ss.getSheetByName(def.sheet);
  }

  var upserts = authValidateRows_(name, operation.upsert || []);
  var deleteIds = Array.isArray(operation.deleteIds) ? operation.deleteIds.map(function (v) { return String(v); }) : [];
  if (deleteIds.length > 2000) throw new Error('Demasiados identificadores para borrar en una sola operacion.');

  var seenBatch = {};
  upserts.forEach(function (row) {
    var key = perfRecordKey_(name, row);
    if (!key) throw new Error('Registro sin clave primaria en ' + name + '.');
    if (seenBatch[key]) throw new Error('La misma clave aparece mas de una vez en el lote: ' + key);
    seenBatch[key] = true;
  });
  deleteIds.forEach(function (key) {
    if (!key || seenBatch[key]) throw new Error('Clave vacia o repetida entre upsert y delete: ' + key);
    seenBatch[key] = true;
  });

  var lastRow = sheet.getLastRow();
  var rowByKey = {};
  if (lastRow >= 2) {
    var keys = sheet.getRange(2, 1, lastRow - 1, 1).getDisplayValues();
    keys.forEach(function (r, index) {
      var key = perfRowKeyFromSheet_(name, r[0]);
      if (key) {
        if (rowByKey[key]) throw new Error('Clave duplicada en la hoja ' + def.sheet + ': ' + key);
        rowByKey[key] = index + 2;
      }
    });
  }

  var updates = [];
  var appends = [];
  var deletes = [];
  upserts.forEach(function (row) {
    var key = perfRecordKey_(name, row);
    var values = objToRow_(def, row);
    if (rowByKey[key]) updates.push({ row: rowByKey[key], values: values });
    else appends.push(values);
  });
  deleteIds.forEach(function (key) {
    if (rowByKey[key]) deletes.push(rowByKey[key]);
  });

  // Actualizar primero, borrar despues (el deleteRows modifica indices inferiores).
  perfWriteUpdateGroups_(sheet, def, updates);
  perfDeleteRowsGrouped_(sheet, deletes);

  if (appends.length) {
    var firstAppend = Math.max(2, sheet.getLastRow() + 1);
    var lastNeeded = firstAppend + appends.length - 1;
    perfEnsureRows_(sheet, lastNeeded);
    applyTextFormats_(sheet, def, firstAppend, appends.length);
    sheet.getRange(firstAppend, 1, appends.length, def.columns.length).setValues(appends);
  }

  return { updated: updates.length, inserted: appends.length, deleted: deletes.length };
}

/**
 * Escritura por lote. Ejemplo:
 * apiPerfBatchWrite([
 *   { collection:'products', upsert:[productoActualizado], deleteIds:[] },
 *   { collection:'sales', upsert:[ventaNueva], deleteIds:[] }
 * ], token)
 *
 * Cada operacion de cada coleccion vuelve a validar el permiso de escritura.
 */
function apiPerfBatchWrite(operations, sessionToken) {
  return withLock_(function () {
    authRequire_(sessionToken, 'app.access');
    appAssertNoSyncInProgress_();
    if (!Array.isArray(operations) || !operations.length || operations.length > PERF_MAX_OPERATIONS) {
      throw new Error('El lote debe contener entre 1 y ' + PERF_MAX_OPERATIONS + ' operaciones.');
    }

    var totalRows = 0;
    var names = {};
    operations.forEach(function (op) {
      if (!op || typeof op !== 'object' || Array.isArray(op)) throw new Error('Operacion de escritura invalida.');
      var name = String(op.collection || '');
      if (!COLLECTIONS[name]) throw new Error('Coleccion desconocida: ' + name);
      if (names[name]) throw new Error('Incluye una sola operacion por coleccion en cada lote.');
      names[name] = true;
      if (op.upsert !== undefined && !Array.isArray(op.upsert)) throw new Error('upsert debe ser un arreglo.');
      if (op.deleteIds !== undefined && !Array.isArray(op.deleteIds)) throw new Error('deleteIds debe ser un arreglo.');
      var upsertCount = Array.isArray(op.upsert) ? op.upsert.length : 0;
      var deleteCount = Array.isArray(op.deleteIds) ? op.deleteIds.length : 0;
      totalRows += upsertCount + deleteCount;
      if (!upsertCount && !deleteCount) throw new Error('Operacion vacia en ' + name + '.');
      // Valida el permiso por cada operacion, no solo una vez por lote.
      authRequire_(sessionToken, authPermissionForCollection_(name, true));
    });
    if (totalRows > PERF_TOTAL_WRITE_LIMIT) throw new Error('El lote supera el maximo de ' + PERF_TOTAL_WRITE_LIMIT + ' registros.');

    // Validar todos los datos antes de empezar a escribir en cualquier hoja.
    operations.forEach(function (op) {
      var clean = authValidateRows_(op.collection, op.upsert || []);
      var keys = {};
      clean.forEach(function (row) {
        var k = perfRecordKey_(op.collection, row);
        if (!k || keys[k]) throw new Error('Claves vacias o duplicadas en el lote ' + op.collection + '.');
        keys[k] = true;
      });
      (op.deleteIds || []).forEach(function (id) {
        var k = String(id || '');
        if (!k || keys[k]) throw new Error('Clave vacia o duplicada en deleteIds de ' + op.collection + '.');
        keys[k] = true;
      });
    });

    var ss = getDb_();
    var results = {};
    var writeAttempted = false;
    var revision = perfRevision_();
    var now = new Date().toISOString();
    var version = Utilities.getUuid();
    try {
      operations.forEach(function (op) {
        writeAttempted = true;
        results[op.collection] = perfApplyCollectionOperation_(ss, op.collection, op);
      });
      writeConfig_(ss, { version: version, lastModified: now, schemaVersion: SCHEMA_VERSION });
      var user = authRequire_(sessionToken, 'app.access').user;
      authAudit_(user.id, user.email, 'DATA_BATCH_WRITE', JSON.stringify(results).substring(0, 450));
    } finally {
      // Incluso si Sheets falla a mitad de un lote, las lecturas no deben servir datos cacheados antiguos.
      if (writeAttempted) revision = perfInvalidateDataCache_();
    }
    return { ok: true, results: results, version: version, revision: revision, updatedAt: now };
  });
}

function perfReadCollectionAll_(ss, name) {
  var def = COLLECTIONS[name];
  var sh = ss.getSheetByName(def.sheet);
  if (!sh || sh.getLastRow() < 2) return [];
  var n = sh.getLastRow() - 1;
  var values = sh.getRange(2, 1, n, def.columns.length).getValues();
  var tz = ss.getSpreadsheetTimeZone();
  var out = [];
  values.forEach(function (row) {
    if (row[0] === '' || row[0] === null) return;
    out.push(rowToObj_(def, row, tz));
  });
  return out;
}

/**
 * Resumen global calculado en Apps Script. El cliente recibe agregados y no
 * tiene que bajar ventas/compras/capital completos para pintar el dashboard.
 */
function apiPerfDashboardSummary(sessionToken) {
  return withLock_(function () {
    var auth = authRequire_(sessionToken, 'dashboard.read');
    appAssertNoSyncInProgress_();
    var allowed = {};
    Object.keys(COLLECTIONS).forEach(function (name) {
      var perm = authPermissionForCollection_(name, false);
      allowed[name] = authHasPermission_(auth.user.permissions, perm);
    });
    var key = perfCacheKey_('dashboard', { userId: auth.user.id, allowed: allowed });
    var cached = perfTryCacheGet_(key);
    if (cached) { cached.cacheHit = true; return cached; }

    var ss = getDb_();
    var products = allowed.products ? perfReadCollectionAll_(ss, 'products') : [];
    var sales = allowed.sales ? perfReadCollectionAll_(ss, 'sales') : [];
    var moves = allowed.capitalMovements ? perfReadCollectionAll_(ss, 'capitalMovements') : [];

    var m = {
      inventoryCostValue: 0, inventoryRetailValue: 0, totalUnits: 0, lowStockProducts: [],
      totalSalesRevenue: 0, totalSalesRevenueUsdHist: 0, recoveredCostFromSales: 0, grossProfitFromSales: 0,
      capitalInjections: 0, inventoryPurchases: 0, operatingExpenses: 0, ownerWithdrawals: 0,
      liquidCapitalAvailable: 0, totalCapitalPatrimony: 0, netProfitReal: 0, netWithdrawableProfit: 0
    };
    products.forEach(function (p) {
      m.inventoryCostValue += Number(p.cost || 0) * Number(p.stock || 0);
      m.inventoryRetailValue += Number(p.price || 0) * Number(p.stock || 0);
      m.totalUnits += Number(p.stock || 0);
      if (Number(p.stock || 0) <= Number(p.minStock || 0)) m.lowStockProducts.push(p);
    });
    sales.forEach(function (s) {
      m.totalSalesRevenue += Number(s.total || 0);
      m.totalSalesRevenueUsdHist += s.totalUsd !== undefined ? Number(s.totalUsd) : (Number(s.rateAtSale) > 0 ? Number(s.total || 0) / Number(s.rateAtSale) : 0);
      m.recoveredCostFromSales += Number(s.totalCost || 0);
      m.grossProfitFromSales += Number(s.profit || 0);
    });
    moves.forEach(function (v) {
      if (v.type === 'aporte_capital') m.capitalInjections += Number(v.amount || 0);
      else if (v.type === 'ajuste_compra') m.inventoryPurchases += Number(v.amount || 0);
      else if (v.type === 'gasto_operativo') m.operatingExpenses += Number(v.amount || 0);
      else if (v.type === 'retiro_ganancia') m.ownerWithdrawals += Number(v.amount || 0);
    });
    m.liquidCapitalAvailable = m.capitalInjections + m.recoveredCostFromSales - m.inventoryPurchases;
    m.totalCapitalPatrimony = m.liquidCapitalAvailable + m.inventoryCostValue;
    m.netProfitReal = m.grossProfitFromSales - m.operatingExpenses;
    m.netWithdrawableProfit = m.netProfitReal - m.ownerWithdrawals;

    var byProduct = {};
    var byDate = {};
    var payment = {};
    sales.forEach(function (s) {
      var pname = String(s.productName || '');
      if (!byProduct[pname]) byProduct[pname] = { name: pname, qty: 0, revenue: 0, profit: 0 };
      byProduct[pname].qty += Number(s.qty || 0);
      byProduct[pname].revenue += Number(s.total || 0);
      byProduct[pname].profit += Number(s.profit || 0);
      if (!byDate[s.date]) byDate[s.date] = { date: s.date, total: 0, cost: 0, profit: 0 };
      byDate[s.date].total += Number(s.total || 0);
      byDate[s.date].cost += Number(s.totalCost || 0);
      byDate[s.date].profit += Number(s.profit || 0);
      var method = String(s.method || 'Pago Móvil');
      if (!payment[method]) payment[method] = { method: method, amount: 0, amountUsd: 0 };
      payment[method].amount += Number(s.total || 0);
      payment[method].amountUsd += s.totalUsd !== undefined ? Number(s.totalUsd) : (Number(s.rateAtSale) > 0 ? Number(s.total || 0) / Number(s.rateAtSale) : 0);
    });

    var counts = {};
    Object.keys(COLLECTIONS).forEach(function (name) {
      counts[name] = allowed[name] ? countRows_(ss, name) : null;
    });
    var lowStockCount = m.lowStockProducts.length;
    var lowStockTop = m.lowStockProducts.slice(0, 6);
    // No enviar al navegador el inventario completo de productos con stock bajo.
    m.lowStockCount = lowStockCount;
    m.lowStockProducts = lowStockTop;
    var result = {
      ok: true,
      revision: perfRevision_(),
      metrics: m,
      counts: counts,
      lowStockTop: lowStockTop,
      topProducts: Object.keys(byProduct).map(function (k) { return byProduct[k]; }).sort(function (a, b) { return b.profit - a.profit; }).slice(0, 5),
      salesByDay: Object.keys(byDate).map(function (k) { return byDate[k]; }).sort(function (a, b) { return a.date.localeCompare(b.date); }).slice(-6),
      payments: Object.keys(payment).map(function (k) { return payment[k]; }),
      cacheHit: false
    };
    perfTryCachePut_(key, result, PERF_CACHE_TTL_SECONDS);
    return result;
  });
}

/** Busca un producto por ID sin descargar todo el inventario. */
function apiPerfGetProduct(id, sessionToken) {
  return withLock_(function () {
    authRequire_(sessionToken, 'inventory.read');
    appAssertNoSyncInProgress_();
    id = String(id || '').trim();
    if (!id || id.length > 120) throw new Error('Identificador de producto invalido.');
    var key = perfCacheKey_('product', { id: id });
    var cached = perfTryCacheGet_(key);
    if (cached) return cached;
    var hit = authFindRow_('Productos', 1, id, COLLECTIONS.products.columns.length);
    if (!hit) return { ok: true, product: null, revision: perfRevision_() };
    var product = rowToObj_(COLLECTIONS.products, hit.values, getDb_().getSpreadsheetTimeZone());
    var result = { ok: true, product: product, revision: perfRevision_() };
    perfTryCachePut_(key, result, PERF_CACHE_TTL_SECONDS);
    return result;
  });
}



/** Invalida cache tras ediciones manuales del spreadsheet (solo administrador). */
function apiPerfInvalidateCache(sessionToken) {
  return withLock_(function () {
    var auth = authRequire_(sessionToken, 'settings.database.manage');
    var revision = perfInvalidateDataCache_();
    authAudit_(auth.user.id, auth.user.email, 'DATA_CACHE_INVALIDATE', 'Invalidacion manual de cache.');
    return { ok: true, revision: revision };
  });
}
