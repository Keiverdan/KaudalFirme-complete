/*
 * ============================================================================
 # Kaudal Firme — Módulo de Autenticación Empresarial
 # auth-service.js
 # ============================================================================
 # Servicio central de autenticación. Soporta dos modos:
 #  - 'firebase': Firebase Auth + Firestore (producción). Las contraseñas se
 #    hashean y validan en servidores de Google; el frontend nunca ve el hash.
 #  - 'mock': simulación con sessionStorage (desarrollo y pruebas sin Firebase).
 #
 # Reglas de seguridad aplicadas:
 #  - Nunca se almacena contraseña en texto plano en el cliente.
 #  - Los mensajes de error son genéricos para evitar enumeración de correos.
 #  - El registro público puede habilitarse/deshabilitarse por un administrador.
 #  - Se registran intentos fallidos y se bloquea temporalmente tras el límite.
 #  - Nunca se exponen hashes, contraseñas ni tokens al frontend ni a los logs.
 #  - Validación de entrada en correo y contraseña antes de cualquier operación.
 # ============================================================================*/

 import { firebaseAuth, ensureFirebase, AUTH_MODE, firebaseDb } from './firebase-config.js';
 import { SessionManager } from './session.js';
 import { PermissionManager, DEFAULT_ROLE, ROLES, PERMISSIONS } from './permissions.js';

 /* ------------------------------------------------------------------ */
 // Errores genéricos (no revelan si el correo existe)
 /* ------------------------------------------------------------------ */
 const ERR_INVALID_CREDENTIALS = 'Correo o contraseña incorrectos.';
 const ERR_EMAIL_SENT = 'Si el correo existe en el sistema, recibirás instrucciones para restablecer tu contraseña.';
 const ERR_ACCOUNT_LOCKED = 'Demasiados intentos fallidos. Intenta de nuevo en %minutos% minutos.';
 const ERR_REGISTRATION_CLOSED = 'El registro de usuarios está deshabilitado. Solicita acceso a un administrador.';
 const ERR_NOT_AUTHENTICATED = 'Debes iniciar sesión para realizar esta acción.';
 const ERR_NOT_AUTHORIZED = 'No tienes permisos para realizar esta acción.';
 const ERR_SESSION_EXPIRED = 'Tu sesión ha expirado. Inicia sesión nuevamente.';
 const ERR_USER_NOT_FOUND = 'Usuario no encontrado.';

 /* ------------------------------------------------------------------ */
 // Configuración del servicio
 /* ------------------------------------------------------------------ */
 export const AUTH_CONFIG = {
   // Tiempo de vida de sesión (minutos). 480 = 8 horas laborales
   sessionTtlMinutes: 480,
   // Inactividad antes de cerrar sesión (minutos)
   sessionInactivityMinutes: 30,
   // Máximo de intentos fallidos antes de bloqueo
   maxFailedAttempts: 5,
   // Tiempo de bloqueo tras superar intentos (minutos)
   lockoutMinutes: 15,
   // Registro público habilitado? (solo afecta modo mock y se valida en Firestore en firebase)
   registrationOpenByDefault: false,
   // Rol asignado por defecto a registros nuevos
   defaultRole: DEFAULT_ROLE
 };

 /* ------------------------------------------------------------------ */
 // Clase AuthService
 /* ------------------------------------------------------------------ */
 export class AuthService {
   constructor(opts = {}) {
     this.config = { ...AUTH_CONFIG, ...opts };
     this.mode = AUTH_MODE;
     this.session = new SessionManager({
       ttlMinutes: this.config.sessionTtlMinutes,
       inactivityMinutes: this.config.sessionInactivityMinutes,
       onExpire: () => this._onSessionExpired(),
       onWarn: () => this._onSessionWarn()
     });
     this.permissions = new PermissionManager();
     this.currentUser = null;
     this.listeners = [];
     this.authStateReady = false;
     this.firebaseInitialized = false;

     this._init();
   }

   /* ------------------------------------------------------------------ */
   _init() {
     if (this.mode === 'firebase') {
       this._initFirebase();
     } else {
       this._initMock();
       this.authStateReady = true;
       this._notifyListeners();
     }
   }

   /* ------------------------------------------------------------------ */
   /* Firebase                                                           */
   /* ------------------------------------------------------------------ */
   async _initFirebase() {
     try {
       await ensureFirebase();
       this.firebaseInitialized = true;
     } catch (e) {
       console.warn('[KF Auth] Firebase no disponible. Cambiando a modo mock.', e);
       this.mode = 'mock';
       this._initMock();
       this.authStateReady = true;
       this._notifyListeners();
       return;
     }

     if (!firebaseAuth) {
       this.mode = 'mock';
       this._initMock();
       this.authStateReady = true;
       this._notifyListeners();
       return;
     }

     firebaseAuth.onAuthStateChanged(async (firebaseUser) => {
       if (firebaseUser) {
         try {
           const userDoc = await this._getFirestoreUser(firebaseUser.uid);
           const user = this._mapFirebaseUserToAppUser(firebaseUser, userDoc);
           this.session.start(user);
           this.currentUser = user;
         } catch (e) {
           console.error('[KF Auth] Error cargando perfil de Firestore:', e);
           // aún así permitimos sesión con datos mínimos del token
           this.currentUser = {
             uid: firebaseUser.uid,
             email: firebaseUser.email,
             displayName: firebaseUser.displayName || '',
             role: 'viewer',
             permissions: [],
             emailVerified: !!firebaseUser.emailVerified
           };
           this.session.start(this.currentUser);
         }
       } else {
         this.currentUser = null;
         this.session.end();
       }
       this.authStateReady = true;
       this._notifyListeners();
     });
   }

   async _getFirestoreUser(uid) {
     if (!firebaseDb) throw new Error('Firestore no disponible');
     const { doc, getDoc } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js');
     const docRef = doc(firebaseDb, 'users', uid);
     const snap = await getDoc(docRef);
     if (!snap.exists()) return null;
     return { id: snap.id, ...snap.data() };
   }

   _mapFirebaseUserToAppUser(firebaseUser, firestoreDoc) {
     const role = (firestoreDoc && firestoreDoc.role) || 'viewer';
     const permissions = (firestoreDoc && Array.isArray(firestoreDoc.permissions))
       ? firestoreDoc.permissions
       : [];
     return {
       uid: firebaseUser.uid,
       email: firebaseUser.email,
       displayName: firestoreDoc?.displayName || firebaseUser.displayName || '',
       role,
       permissions,
       photoURL: firebaseUser.photoURL || null,
       emailVerified: !!firebaseUser.emailVerified,
       createdAt: (firestoreDoc && firestoreDoc.createdAt) || Date.now()
     };
   }

   /* ------------------------------------------------------------------ */
   /* Mock                                                               */
   /* ------------------------------------------------------------------ */
   _initMock() {
     // Crear super_admin por defecto si no existe (solo desarrollo)
     const stored = this._mockGetUsers();
     const hasSuper = stored.some((u) => u.role === 'super_admin');
     if (!hasSuper) {
       const adminUser = {
         uid: 'mock_super_admin_001',
         email: 'admin@kaudal.com',
         displayName: 'Super Administrador',
         role: 'super_admin',
         permissions: Object.values(PERMISSIONS),
         passwordHash: this._mockHash('AdminKF2026!'),
         emailVerified: true,
         createdAt: Date.now(),
         isMock: true
       };
       this._mockSaveUsers([adminUser]);
     }
   }

   _mockGetUsers() {
     try {
       return JSON.parse(sessionStorage.getItem('kaudal_firme_mock_users') || '[]');
     } catch (e) {
       return [];
     }
   }
   _mockSaveUsers(users) {
     try { sessionStorage.setItem('kaudal_firme_mock_users', JSON.stringify(users)); } catch (e) {}
   }
   _mockHash(password) {
     /* Solo simulación: en Firebase el hash real está en el servidor de Google */
     return 'mock_hash_' + btoa(unescape(encodeURIComponent(password))).slice(0, 32);
   }

   /* ------------------------------------------------------------------ */
   /* Escucha de cambios de autenticación                                */
   /* ------------------------------------------------------------------ */
   onAuthStateChanged(callback) {
     this.listeners.push(callback);
     if (this.currentUser) callback(this.currentUser);
     return () => {
       this.listeners = this.listeners.filter((cb) => cb !== callback);
     };
   }

   _notifyListeners() {
     this.listeners.forEach((cb) => {
       try { cb(this.currentUser); } catch (e) {}
     });
   }

   /* ------------------------------------------------------------------ */
   /* Helpers de intentos / bloqueo                                      */
   /* ------------------------------------------------------------------ */
   _getAttemptsKey(email) {
     return `kaudal_firme_attempts_${String(email).toLowerCase()}`;
   }
   _getLockoutKey(email) {
     return `kaudal_firme_lockout_${String(email).toLowerCase()}`;
   }

   _isLocked(email) {
     try {
       const raw = sessionStorage.getItem(this._getLockoutKey(email));
       if (!raw) return false;
       const data = JSON.parse(raw);
       return Date.now() < data.unlockAt;
     } catch (e) {
       return false;
     }
   }
   _remainingLockoutMinutes(email) {
     try {
       const raw = sessionStorage.getItem(this._getLockoutKey(email));
       if (!raw) return 0;
       const data = JSON.parse(raw);
       const remaining = Math.ceil((data.unlockAt - Date.now()) / 60000);
       return remaining > 0 ? remaining : 0;
     } catch (e) {
       return 0;
     }
   }
   _recordFailedAttempt(email) {
     try {
       const key = this._getAttemptsKey(email);
       const raw = sessionStorage.getItem(key);
       const data = raw ? JSON.parse(raw) : { count: 0, firstAt: Date.now() };
       data.count += 1;
       data.firstAt = data.firstAt || Date.now();
       if (data.count >= this.config.maxFailedAttempts) {
         const unlockAt = Date.now() + this.config.lockoutMinutes * 60 * 1000;
         sessionStorage.setItem(this._getLockoutKey(email), JSON.stringify({ unlockAt, count: data.count }));
       }
       sessionStorage.setItem(key, JSON.stringify(data));
     } catch (e) {}
   }
   _clearAttempts(email) {
     try {
       sessionStorage.removeItem(this._getAttemptsKey(email));
       sessionStorage.removeItem(this._getLockoutKey(email));
     } catch (e) {}
   }

   /* ------------------------------------------------------------------ */
   /* LÍNEA BASE DE OPERACIONES PÚBLICAS                                 */
   /* ------------------------------------------------------------------ */

   /* Espera a que el estado de auth esté listo (Firebase) */
   async ready() {
     if (this.authStateReady) return;
     return new Promise((resolve) => {
       const check = () => {
         if (this.authStateReady) resolve();
         else setTimeout(check, 50);
       };
       check();
     });
   }

   getCurrentUser() {
     this.session.touch();
     return this.session.getUser() || this.currentUser || null;
   }

   isAuthenticated() {
     return this.session.isAuthenticated();
   }

   hasPermission(permission) {
     const user = this.getCurrentUser();
     if (!user) return false;
     return this.permissions.can(user, permission);
   }

   hasAnyPermission(permissions) {
     const user = this.getCurrentUser();
     if (!user) return false;
     return this.permissions.hasAny(user, permissions);
   }

   canAccessRoute(route) {
     const user = this.getCurrentUser();
     if (!user) return false;
     return this.permissions.canAccessRoute(user, route);
   }

   /* ------------------------------------------------------------------ */
   /* VALIDACIÓN DE ENTRADA                                              */
   /* ------------------------------------------------------------------ */
   _validateEmail(email) {
     const trimmed = String(email || '').trim().toLowerCase();
     if (!trimmed) throw new Error(ERR_INVALID_CREDENTIALS);
     if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
       throw new Error('Correo inválido.');
     }
     return trimmed;
   }

   _validatePassword(password, minLength = 6) {
     if (typeof password !== 'string' || password.length < minLength) {
       throw new Error(`La contraseña debe tener al menos ${minLength} caracteres.`);
     }
     return password;
   }

   /* ------------------------------------------------------------------ */
   /* LOGIN                                                              */
   /* ------------------------------------------------------------------ */
   async login(email, password) {
     await this.ready();
     const trimmedEmail = this._validateEmail(email);
     this._validatePassword(password, 6);

     // Bloqueo por intentos
     if (this._isLocked(trimmedEmail)) {
       const mins = this._remainingLockoutMinutes(trimmedEmail);
       throw new Error(ERR_ACCOUNT_LOCKED.replace('%minutos%', String(mins)));
     }

     try {
       if (this.mode === 'firebase') {
         await ensureFirebase();
         const { signInWithEmailAndPassword } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js');
         await signInWithEmailAndPassword(firebaseAuth, trimmedEmail, password);
         this._clearAttempts(trimmedEmail);
         // El perfil se carga vía onAuthStateChanged
         return this.getCurrentUser();
       } else {
         return await this._mockLogin(trimmedEmail, password);
       }
     } catch (err) {
       this._recordFailedAttempt(trimmedEmail);
       // Siempre error genérico: no revela si el correo existe
       throw new Error(ERR_INVALID_CREDENTIALS);
     }
   }

   async _mockLogin(email, password) {
     const users = this._mockGetUsers();
     const user = users.find((u) => u.email === email);
     if (!user || !user.passwordHash || user.passwordHash !== this._mockHash(password)) {
       throw new Error(ERR_INVALID_CREDENTIALS);
     }
     this._clearAttempts(email);
     const appUser = {
       uid: user.uid,
       email: user.email,
       displayName: user.displayName,
       role: user.role,
       permissions: user.permissions || [],
       photoURL: user.photoURL || null,
       emailVerified: !!user.emailVerified,
       createdAt: user.createdAt || Date.now(),
       isMock: true
     };
     this.session.start(appUser);
     this.currentUser = appUser;
     this._notifyListeners();
     return appUser;
   }

   /* ------------------------------------------------------------------ */
   /* LOGOUT                                                             */
   /* ------------------------------------------------------------------ */
   async logout() {
     await this.ready();
     try {
       if (this.mode === 'firebase' && firebaseAuth) {
         const { signOut } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js');
         await signOut(firebaseAuth);
       }
     } catch (e) {
       // ignore sign-out errors
     }
     this.session.end();
     this.currentUser = null;
     this._notifyListeners();
     return { success: true };
   }

   /* ------------------------------------------------------------------ */
   /* REGISTRO (configurable por admin)                                  */
   /* ------------------------------------------------------------------ */
   async register({ email, password, displayName, role = this.config.defaultRole, permissions = [] }) {
     await this.ready();
     const trimmedEmail = this._validateEmail(email);
     this._validatePassword(password, 8);
     if (!displayName || !String(displayName).trim()) {
       throw new Error('Completa correo, contraseña y nombre.');
     }

     // ¿Está abierto el registro público?
     const open = await this._isRegistrationOpen();
     if (!open) {
       throw new Error(ERR_REGISTRATION_CLOSED);
     }

     try {
       if (this.mode === 'firebase') {
         await ensureFirebase();
         const { createUserWithEmailAndPassword } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js');
         const userCredential = await createUserWithEmailAndPassword(firebaseAuth, trimmedEmail, password);
         // Crear documento de perfil en Firestore (las reglas de seguridad controlan quién puede escribir)
         const appUser = {
           uid: userCredential.user.uid,
           email: trimmedEmail,
           displayName: String(displayName).trim(),
           role,
           permissions,
           emailVerified: false,
           createdAt: Date.now(),
           updatedAt: Date.now()
         };
         await this._saveFirestoreUser(appUser);
         // No iniciamos sesión automáticamente: el admin decide si se autologuea
         return { success: true, user: appUser, message: 'Usuario creado. Ya puede iniciar sesión.' };
       } else {
         return await this._mockRegister({ email: trimmedEmail, password, displayName, role, permissions });
       }
     } catch (err) {
       // Errores de Firebase (correo ya existe, etc.) -> mensaje genérico
       if (this.mode === 'firebase') {
         if (err.code === 'auth/email-already-in-use') {
           throw new Error('No se pudo completar el registro. Intenta con otro correo.');
         }
         if (err.code === 'auth/weak-password') {
           throw new Error('La contraseña es demasiado débil.');
         }
         throw new Error('No se pudo registrar el usuario. Intenta nuevamente.');
       }
       throw err;
     }
   }

   async _mockRegister({ email, password, displayName, role, permissions }) {
     const users = this._mockGetUsers();
     if (users.find((u) => u.email === email)) {
       throw new Error('No se pudo completar el registro. Intenta con otro correo.');
     }
     const uid = 'mock_' + Date.now() + '_' + Math.floor(Math.random() * 10000);
     const newUser = {
       uid,
       email,
       displayName: String(displayName).trim(),
       role,
       permissions: permissions || [],
       passwordHash: this._mockHash(password),
       emailVerified: false,
       createdAt: Date.now(),
       isMock: true
     };
     users.push(newUser);
     this._mockSaveUsers(users);
     return {
       success: true,
       user: {
         uid, email, displayName: newUser.displayName, role, permissions, emailVerified: false, createdAt: newUser.createdAt
       },
       message: 'Usuario creado. Ya puede iniciar sesión.'
     };
   }

   /* ------------------------------------------------------------------ */
   /* RECUPERACIÓN DE CONTRASEÑA POR CORREO                              */
   /* ------------------------------------------------------------------ */
   async sendPasswordReset(email) {
     await this.ready();
     const trimmedEmail = this._validateEmail(email);

     // Siempre respondemos igual, exista o no el correo, para evitar enumeración.
     try {
       if (this.mode === 'firebase' && firebaseAuth) {
         const { sendPasswordResetEmail } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js');
         await sendPasswordResetEmail(firebaseAuth, trimmedEmail);
       } else {
         await this._mockSendPasswordReset(trimmedEmail);
       }
     } catch (err) {
       // En modo firebase, si el correo no existe Firebase lanza error; lo ocultamos.
       if (this.mode === 'firebase') {
         // no revelar si el correo existe
       } else {
         throw err;
       }
     }
     return { success: true, message: ERR_EMAIL_SENT };
   }

   async _mockSendPasswordReset(email) {
     // Simulación: solo verifica que exista el usuario, pero no revela si existe
     const users = this._mockGetUsers();
     const exists = users.some((u) => u.email === email);
     if (exists) {
       // en un sistema real se enviaría un token de un solo uso por correo
       console.debug('[KF Auth mock] Token de reseteo generado para', email);
     }
     return { success: true };
   }

   /* ------------------------------------------------------------------ */
   /* PERFIL Y CONTRASEÑA                                                */
   /* ------------------------------------------------------------------ */
   async updateProfile(updates) {
     await this.ready();
     const user = this.getCurrentUser();
     if (!user) throw new Error(ERR_NOT_AUTHENTICATED);
     if (!this.permissions.can(user, 'profile:own:write')) {
       throw new Error(ERR_NOT_AUTHORIZED);
     }

     const clean = {};
     if (updates.displayName !== undefined) clean.displayName = String(updates.displayName).trim();

     try {
       if (this.mode === 'firebase') {
         await ensureFirebase();
         const { updateProfile } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js');
         const fbUser = firebaseAuth.currentUser;
         if (fbUser && clean.displayName) await updateProfile(fbUser, { displayName: clean.displayName });
         await this._saveFirestoreUser({ ...user, ...clean, updatedAt: Date.now() }, true);
       } else {
         await this._mockUpdateProfile(user.uid, clean);
       }
       const updated = this.getCurrentUser();
       this.session.start(updated, this.config.sessionTtlMinutes);
       this.currentUser = updated;
       this._notifyListeners();
       return { success: true, user: updated };
     } catch (err) {
       if (this.mode === 'firebase') throw new Error('No se pudo actualizar el perfil.');
       throw err;
     }
   }

   async _mockUpdateProfile(uid, clean) {
     const users = this._mockGetUsers();
     const idx = users.findIndex((u) => u.uid === uid);
     if (idx === -1) throw new Error(ERR_NOT_AUTHENTICATED);
     if (clean.displayName) users[idx].displayName = clean.displayName;
     users[idx].updatedAt = Date.now();
     this._mockSaveUsers(users);
   }

   async changePassword(currentPassword, newPassword) {
     await this.ready();
     const user = this.getCurrentUser();
     if (!user) throw new Error(ERR_NOT_AUTHENTICATED);
     if (!this.permissions.can(user, 'password:own:change')) {
       throw new Error(ERR_NOT_AUTHORIZED);
     }
     this._validatePassword(newPassword, 8);
     if (currentPassword === newPassword) {
       throw new Error('La nueva contraseña debe ser diferente a la actual.');
     }

     try {
       if (this.mode === 'firebase') {
         await ensureFirebase();
         const { EmailAuthProvider, reauthenticateWithCredential, updatePassword } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js');
         const fbUser = firebaseAuth.currentUser;
         if (!fbUser) throw new Error(ERR_SESSION_EXPIRED);
         // Reautenticación obligatoria antes de cambiar contraseña
         const credential = EmailAuthProvider.credential(user.email, currentPassword);
         await reauthenticateWithCredential(fbUser, credential);
         await updatePassword(fbUser, newPassword);
       } else {
         await this._mockChangePassword(user.uid, currentPassword, newPassword);
       }
       return { success: true, message: 'Contraseña actualizada correctamente.' };
     } catch (err) {
       if (this.mode === 'firebase') {
         if (err.code === 'auth/wrong-password' || err.code === 'auth/invalid-credential' || err.code === 'auth/user-not-found') {
           throw new Error('La contraseña actual es incorrecta.');
         }
         if (err.code === 'auth/requires-recent-login') {
           throw new Error(ERR_SESSION_EXPIRED);
         }
         throw new Error('No se pudo cambiar la contraseña.');
       }
       throw err;
     }
   }

   async _mockChangePassword(uid, currentPassword, newPassword) {
     const users = this._mockGetUsers();
     const idx = users.findIndex((u) => u.uid === uid);
     if (idx === -1) throw new Error(ERR_NOT_AUTHENTICATED);
     if (users[idx].passwordHash !== this._mockHash(currentPassword)) {
       throw new Error('La contraseña actual es incorrecta.');
     }
     users[idx].passwordHash = this._mockHash(newPassword);
     users[idx].updatedAt = Date.now();
     this._mockSaveUsers(users);
   }

   /* ------------------------------------------------------------------ */
   /* GESTIÓN DE USUARIOS (solo administradores)                         */
   /* ------------------------------------------------------------------ */
   async listUsers() {
     await this.ready();
     const user = this.getCurrentUser();
     if (!user) throw new Error(ERR_NOT_AUTHENTICATED);
     if (!this.permissions.can(user, 'users:read')) {
       throw new Error(ERR_NOT_AUTHORIZED);
     }

     if (this.mode === 'firebase') {
       await ensureFirebase();
       if (!firebaseDb) throw new Error('Firestore no disponible');
       const { collection, getDocs } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js');
       const snap = await getDocs(collection(firebaseDb, 'users'));
       return snap.docs.map((d) => {
         const data = d.data();
         return {
           id: d.id,
           email: data.email,
           displayName: data.displayName || '',
           role: data.role || 'viewer',
           permissions: data.permissions || [],
           emailVerified: !!data.emailVerified,
           createdAt: data.createdAt,
           updatedAt: data.updatedAt
         };
       });
     } else {
       return this._mockGetUsers().map((u) => ({
         id: u.uid,
         email: u.email,
         displayName: u.displayName,
         role: u.role,
         permissions: u.permissions || [],
         emailVerified: !!u.emailVerified,
         createdAt: u.createdAt,
         updatedAt: u.updatedAt,
         isMock: u.isMock
       }));
     }
   }

   async updateUserRole(uid, newRole, actorUid) {
     await this.ready();
     const actor = this.getCurrentUser();
     if (!actor) throw new Error(ERR_NOT_AUTHENTICATED);
     const target = (await this.listUsers()).find((u) => u.id === uid);
     if (!target) throw new Error(ERR_USER_NOT_FOUND);
     if (!this.permissions.canManageUser(actor, target)) {
       throw new Error(ERR_NOT_AUTHORIZED);
     }
     if (!ROLES[newRole]) throw new Error('Rol inválido.');
     if (actor.role !== 'super_admin' && newRole === 'super_admin') {
       throw new Error(ERR_NOT_AUTHORIZED);
     }

     if (this.mode === 'firebase') {
       await ensureFirebase();
       if (!firebaseDb) throw new Error('Firestore no disponible');
       const { doc, updateDoc } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js');
       const roleDef = ROLES[newRole];
       await updateDoc(doc(firebaseDb, 'users', uid), {
         role: newRole,
         permissions: roleDef.permissions,
         updatedAt: Date.now(),
         updatedBy: actorUid
       });
     } else {
       await this._mockUpdateUserRole(uid, newRole);
     }
     return { success: true };
   }

   async _mockUpdateUserRole(uid, newRole) {
     const users = this._mockGetUsers();
     const idx = users.findIndex((u) => u.uid === uid);
     if (idx === -1) throw new Error(ERR_USER_NOT_FOUND);
     const roleDef = ROLES[newRole];
     users[idx].role = newRole;
     users[idx].permissions = roleDef.permissions;
     users[idx].updatedAt = Date.now();
     this._mockSaveUsers(users);
   }

   async deleteUser(uid, actorUid) {
     await this.ready();
     const actor = this.getCurrentUser();
     if (!actor) throw new Error(ERR_NOT_AUTHENTICATED);
     const target = (await this.listUsers()).find((u) => u.id === uid);
     if (!target) throw new Error(ERR_USER_NOT_FOUND);
     if (!this.permissions.canDeleteUser(actor, target)) {
       throw new Error(ERR_NOT_AUTHORIZED);
     }
     if (actor.uid === uid) throw new Error('No puedes eliminarte a ti mismo.');

     if (this.mode === 'firebase') {
       await ensureFirebase();
       if (!firebaseDb) throw new Error('Firestore no disponible');
       const { doc, deleteDoc } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js');
       // Borrar documento de perfil (Auth se gestiona desde Firebase Console o Admin SDK)
       await deleteDoc(doc(firebaseDb, 'users', uid));
     } else {
       await this._mockDeleteUser(uid);
     }
     return { success: true };
   }

   async _mockDeleteUser(uid) {
     const users = this._mockGetUsers();
     const filtered = users.filter((u) => u.uid !== uid);
     this._mockSaveUsers(filtered);
   }

   /* ------------------------------------------------------------------ */
   /* CONFIGURACIÓN DE REGISTRO PÚBLICO                                  */
   /* ------------------------------------------------------------------ */
   async _isRegistrationOpen() {
     if (this.mode === 'mock') {
       try {
         const raw = sessionStorage.getItem('kaudal_firme_registration_open');
         return raw === 'true';
       } catch (e) {
         return this.config.registrationOpenByDefault;
       }
     }
    if (!firebaseDb) return this.config.registrationOpenByDefault;
     try {
       const { doc, getDoc } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js');
       const snap = await getDoc(doc(firebaseDb, 'systemConfig', 'auth'));
       if (!snap.exists()) return this.config.registrationOpenByDefault;
       return snap.data().registrationOpen === true;
     } catch (e) {
       return this.config.registrationOpenByDefault;
     }
   }

   async setRegistrationOpen(open, actorUid) {
     await this.ready();
     const actor = this.getCurrentUser();
     if (!actor || actor.role !== 'super_admin') {
       throw new Error(ERR_NOT_AUTHORIZED);
     }
     if (this.mode === 'mock') {
       try { sessionStorage.setItem('kaudal_firme_registration_open', String(!!open)); } catch (e) {}
       return { success: true };
     }
     await ensureFirebase();
     if (!firebaseDb) throw new Error('Firestore no disponible');
     const { doc, setDoc } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js');
     await setDoc(doc(firebaseDb, 'systemConfig', 'auth'),
       { registrationOpen: !!open, updatedAt: Date.now(), updatedBy: actorUid },
       { merge: true }
     );
     return { success: true };
   }

   /* ------------------------------------------------------------------ */
   /* Internos                                                           */
   /* ------------------------------------------------------------------ */
   async _saveFirestoreUser(userData, merge = false) {
     await ensureFirebase();
     if (!firebaseDb) throw new Error('Firestore no disponible');
     const { doc, setDoc } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js');
     const ref = doc(firebaseDb, 'users', userData.uid);
     const payload = { ...userData, updatedAt: Date.now() };
     if (merge) {
       await setDoc(ref, payload, { merge: true });
     } else {
       await setDoc(ref, payload);
     }
   }

   _onSessionExpired() {
     this.currentUser = null;
     this._notifyListeners();
   }

   _onSessionWarn() {
     // Se puede usar para mostrar un aviso en UI antes de cerrar
   }
 }
