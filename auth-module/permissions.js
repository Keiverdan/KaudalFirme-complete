/*
 * ============================================================================
 # Kaudal Firme — Módulo de Autenticación Empresarial
 # permissions.js
 # ============================================================================
 # Motor de roles y permisos.
 #
 # Modelos:
 #  - Rol: conjunto de permisos.
 #  - Permiso: acción sobre un recurso (ej. "inventory:write").
 #  - Usuario: tiene un rol y opcionalmente permisos extra/personalizados.
 #
 # Todas las comprobaciones se hacen contra el objeto de usuario en sesión.
 # En producción, Firestore Security Rules replican estas reglas del servidor.
 # ============================================================================

 /* ------------------------------------------------------------------ */
 // Catálogo de permisos del sistema
 /* ------------------------------------------------------------------ */
 export const PERMISSIONS = {
   // Usuarios y accesos
   USERS_READ: 'users:read',
   USERS_WRITE: 'users:write',
   USERS_DELETE: 'users:delete',
   USERS_MANAGE_ROLES: 'users:manage_roles',
   USERS_IMPERSONATE: 'users:impersonate',

   // Inventario
   INVENTORY_READ: 'inventory:read',
   INVENTORY_WRITE: 'inventory:write',
   INVENTORY_DELETE: 'inventory:delete',
   INVENTORY_RESTOCK: 'inventory:restock',

   // Ventas
   SALES_READ: 'sales:read',
   SALES_WRITE: 'sales:write',
   SALES_DELETE: 'sales:delete', // anular venta

   // Capital / balance
   CAPITAL_READ: 'capital:read',
   CAPITAL_WRITE: 'capital:write',

   // Tasas de cambio
   RATES_READ: 'rates:read',
   RATES_WRITE: 'rates:write',

   // Reportes / exportación
   REPORTS_READ: 'reports:read',
   REPORTS_EXPORT: 'reports:export',

   // Configuración del negocio
   SETTINGS_READ: 'settings:read',
   SETTINGS_WRITE: 'settings:write',

   // Administración de autenticación
   AUTH_READ: 'auth:read',
   AUTH_MANAGE: 'auth:manage', // habilitar/deshabilitar registro, ver logs de auth

   // Perfil propio
   PROFILE_OWN_WRITE: 'profile:own:write',
   PASSWORD_OWN_CHANGE: 'password:own:change'
 };

 /* ------------------------------------------------------------------ */
 // Roles predefinidos y sus permisos
 /* ------------------------------------------------------------------ */
 export const ROLES = {
   super_admin: {
     label: 'Super Administrador',
     description: 'Acceso total al sistema, incluida gestión de usuarios y otros super_admin.',
     permissions: Object.values(PERMISSIONS),
     canManageOthers: true,
     isSystem: true
   },
   admin: {
     label: 'Administrador',
     description: 'Gestión completa de negocio, usuarios (excepto super_admin) y configuración.',
     permissions: [
       PERMISSIONS.USERS_READ,
       PERMISSIONS.USERS_WRITE,
       PERMISSIONS.USERS_DELETE,
       PERMISSIONS.INVENTORY_READ,
       PERMISSIONS.INVENTORY_WRITE,
       PERMISSIONS.INVENTORY_DELETE,
       PERMISSIONS.INVENTORY_RESTOCK,
       PERMISSIONS.SALES_READ,
       PERMISSIONS.SALES_WRITE,
       PERMISSIONS.SALES_DELETE,
       PERMISSIONS.CAPITAL_READ,
       PERMISSIONS.CAPITAL_WRITE,
       PERMISSIONS.RATES_READ,
       PERMISSIONS.RATES_WRITE,
       PERMISSIONS.REPORTS_READ,
       PERMISSIONS.REPORTS_EXPORT,
       PERMISSIONS.SETTINGS_READ,
       PERMISSIONS.SETTINGS_WRITE,
       PERMISSIONS.AUTH_READ,
       PERMISSIONS.PROFILE_OWN_WRITE,
       PERMISSIONS.PASSWORD_OWN_CHANGE
     ],
     canManageOthers: true,
     isSystem: true
   },
   manager: {
     label: 'Gerente',
     description: 'Gestión de inventario, ventas y capital. Puede ver usuarios.',
     permissions: [
       PERMISSIONS.USERS_READ,
       PERMISSIONS.INVENTORY_READ,
       PERMISSIONS.INVENTORY_WRITE,
       PERMISSIONS.INVENTORY_RESTOCK,
       PERMISSIONS.SALES_READ,
       PERMISSIONS.SALES_WRITE,
       PERMISSIONS.CAPITAL_READ,
       PERMISSIONS.CAPITAL_WRITE,
       PERMISSIONS.RATES_READ,
       PERMISSIONS.REPORTS_READ,
       PERMISSIONS.REPORTS_EXPORT,
       PERMISSIONS.SETTINGS_READ,
       PERMISSIONS.PROFILE_OWN_WRITE,
       PERMISSIONS.PASSWORD_OWN_CHANGE
     ],
     canManageOthers: false,
     isSystem: true
   },
   cashier: {
     label: 'Cajero / Vendedor',
     description: 'Registra ventas, consulta inventario y capital de solo lectura.',
     permissions: [
       PERMISSIONS.INVENTORY_READ,
       PERMISSIONS.SALES_READ,
       PERMISSIONS.SALES_WRITE,
       PERMISSIONS.CAPITAL_READ,
       PERMISSIONS.RATES_READ,
       PERMISSIONS.PROFILE_OWN_WRITE,
       PERMISSIONS.PASSWORD_OWN_CHANGE
     ],
     canManageOthers: false,
     isSystem: true
   },
   viewer: {
     label: 'Solo Lectura',
     description: 'Puede consultar tablero, inventario, ventas, capital y tasas. Sin escribir.',
     permissions: [
       PERMISSIONS.INVENTORY_READ,
       PERMISSIONS.SALES_READ,
       PERMISSIONS.CAPITAL_READ,
       PERMISSIONS.RATES_READ,
       PERMISSIONS.REPORTS_READ,
       PERMISSIONS.PROFILE_OWN_WRITE,
       PERMISSIONS.PASSWORD_OWN_CHANGE
     ],
     canManageOthers: false,
     isSystem: true
   }
 };

 /* Rol por defecto asignado a nuevos usuarios registrados */
 export const DEFAULT_ROLE = 'viewer';

 /* ------------------------------------------------------------------ */
 // Rutas protegidas y el permiso mínimo requerido para entrar
 // Se usa para proteger switchTab (pestañas/vistas de la app)
 /* ------------------------------------------------------------------ */
 export const ROUTE_PERMISSIONS = {
   dashboard: PERMISSIONS.INVENTORY_READ,
   inventario: PERMISSIONS.INVENTORY_READ,
   ventas: PERMISSIONS.SALES_READ,
   historial: PERMISSIONS.INVENTORY_READ,
   capital: PERMISSIONS.CAPITAL_READ,
   exportar: PERMISSIONS.REPORTS_EXPORT,
   usuarios: PERMISSIONS.USERS_READ,
   perfil: PERMISSIONS.PROFILE_OWN_WRITE
 };

 /* ------------------------------------------------------------------ */
 // Clase de control de permisos
 /* ------------------------------------------------------------------ */
 export class PermissionManager {
   constructor({ roles = ROLES, defaultRole = DEFAULT_ROLE } = {}) {
     this.roles = roles;
     this.defaultRole = defaultRole;
   }

   /* Devuelve la definición de un rol o null */
   getRole(roleKey) {
     return this.roles[roleKey] || null;
   }

   /* Devuelve el conjunto de permisos efectivos de un usuario */
   getPermissions(user) {
     if (!user) return new Set();
     const role = this.getRole(user.role);
     const base = role ? new Set(role.permissions) : new Set();
     const extra = new Set(user.permissions || []);
     return new Set([...base, ...extra]);
   }

   /* Comprueba si el usuario tiene AL MENOS UNO de los permisos listados */
   hasAny(user, permissions) {
     const perms = this.getPermissions(user);
     const required = Array.isArray(permissions) ? permissions : [permissions];
     return required.some((p) => perms.has(p));
   }

   /* Comprueba si el usuario tiene TODOS los permisos listados */
   hasAll(user, permissions) {
     const perms = this.getPermissions(user);
     const required = Array.isArray(permissions) ? permissions : [permissions];
     return required.every((p) => perms.has(p));
   }

   /* Alias legible: can(user, 'inventory:write') */
   can(user, permission) {
     return this.hasAny(user, permission);
   }

   /* Comprueba acceso a una ruta de la app */
   canAccessRoute(user, route) {
     const required = ROUTE_PERMISSIONS[route];
     if (!required) return true; // ruta sin restricción explícita
     return this.hasAny(user, required);
   }

   /* Puede el actor administrar/editar al usuario objetivo? */
   canManageUser(actor, target) {
     if (!actor) return false;
     const actorRole = this.getRole(actor.role);
     if (!actorRole) return false;
     if (!actorRole.canManageOthers) return false;
     // No se puede gestionar a un super_admin ni a uno mismo con rol inferior
     if (target.role === 'super_admin') return actor.role === 'super_admin';
     if (actor.uid === target.uid && actor.role !== 'super_admin') return false;
     return true;
   }

   /* Puede el actor eliminar al usuario objetivo? */
   canDeleteUser(actor, target) {
     if (!this.canManageUser(actor, target)) return false;
     // Un admin no puede eliminar al único super_admin (regla de negocio)
     if (target.role === 'super_admin' && actor.role !== 'super_admin') return false;
     return true;
   }

   /* Lista de roles que un actor puede asignar a otros */
   assignableRoles(actor) {
     if (!actor) return [];
     const actorRole = this.getRole(actor.role);
     if (!actorRole) return [];
     if (actor.role === 'super_admin') return Object.keys(this.roles);
     if (actorRole.canManageOthers) {
       // admin puede asignar cualquier rol excepto super_admin
       return Object.keys(this.roles).filter((r) => r !== 'super_admin');
     }
     return [];
   }
 }