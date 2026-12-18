/*
 * ============================================================================
 # Kaudal Firme — Módulo de Autenticación Empresarial
 # auth-ui.js
 # ============================================================================
 # Interfaz de usuario del módulo de autenticación.
 # Reutiliza el diseño visual de "mi app": tema oscuro, tarjetas, toasts,
 # modales, botones (btn, btn-primary, btn-emerald, btn-danger, btn-sm) e inputs.
 #
 # Funciones expuestas (se anexan a window.KF.AuthUI):
 #  - renderLoginModal(container, onSuccess)        -> muestra modal de login
 #  - renderAuthHeader(targetId, user)              -> usuario + cerrar sesión en topbar
 #  - renderUserManagement(container)               -> tabla de usuarios (solo admin)
 #  - renderProfile(container, user)                -> perfil y cambio de contraseña
 #  - showAuthToast(msg, type)                      -> reutiliza el contenedor #toastContainer
 # ============================================================================

 import { AuthService } from './auth-service.js';
 import { PERMISSIONS, ROLES } from './permissions.js';

 /* ------------------------------------------------------------------ */
 // Selectores de DOM reutilizables de la app
 /* ------------------------------------------------------------------ */
 const TOAST_CONTAINER_ID = 'toastContainer';
 const CONFIRM_MODAL_ID = 'confirmModal';

 /* ------------------------------------------------------------------ */
 // Utilidades de DOM
 /* ------------------------------------------------------------------ */
 const $ = (sel, root = document) => root.querySelector(sel);
 const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

 function escapeHtml(str) {
   return String(str ?? '').replace(/[&<>"']/g, (m) => ({
     '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
   }[m]));
 }

 function showAuthToast(message, type = 'success') {
   const container = document.getElementById(TOAST_CONTAINER_ID);
   if (!container) {
     const c = document.createElement('div');
     c.id = TOAST_CONTAINER_ID;
     c.className = 'toast-container';
     document.body.appendChild(c);
     container = c;
   }
   const toast = document.createElement('div');
   toast.className = `toast ${type === 'warn' ? 'warn' : type === 'error' ? 'error' : ''}`;
   toast.textContent = message;
   container.appendChild(toast);
   setTimeout(() => {
     toast.style.opacity = '0';
     toast.style.transform = 'translateX(18px)';
     toast.style.transition = 'all 0.25s ease';
     setTimeout(() => toast.remove(), 250);
   }, 3800);
 }

 function openConfirmModal(title, message, onConfirm) {
   const modal = document.getElementById(CONFIRM_MODAL_ID);
   if (!modal) {
     showAuthToast('Modal de confirmación no disponible.', 'error');
     return;
   }
   document.getElementById('confirmModalTitle').textContent = title;
   document.getElementById('confirmModalMessage').textContent = message;
   const btn = document.getElementById('confirmModalActionBtn');
   const newBtn = btn.cloneNode(true);
   btn.parentNode.replaceChild(newBtn, btn);
   newBtn.addEventListener('click', () => {
     document.getElementById(CONFIRM_MODAL_ID).classList.remove('open');
     onConfirm();
   });
   modal.classList.add('open');
 }

 /* ------------------------------------------------------------------ */
 // Estilos del módulo auth (inyectados si no existen)
 /* ------------------------------------------------------------------ */
 function ensureAuthStyles() {
   if (document.getElementById('kf-auth-styles')) return;
   const style = document.createElement('style');
   style.id = 'kf-auth-styles';
   style.textContent = `
 /* ========== KAUDAL FIRME AUTH ========== */
 .kf-auth-wrap { max-width: 410px; margin: 6vh auto 2vh; padding: 0 1rem; }
 .kf-auth-card {
   background: var(--bg-card); border: 1px solid var(--border-strong);
   border-radius: var(--radius-md); padding: 1.6rem 1.4rem;
   box-shadow: var(--shadow-card); animation: fadeIn 0.28s ease;
 }
 .kf-auth-card .brand {
   display: flex; align-items: center; gap: 0.6rem; margin-bottom: 0.2rem;
 }
 .kf-auth-brand-icon {
   width: 34px; height: 34px; border-radius: 8px;
   background: linear-gradient(135deg, var(--accent-blue), var(--accent-emerald));
   display: flex; align-items: center; justify-content: center;
   color: #fff; font-weight: 800; font-size: 1.1rem;
 }
 .kf-auth-brand-text h2 {
   font-size: 1.15rem; font-weight: 700; color: var(--text-primary); margin: 0;
 }
 .kf-auth-brand-text p {
   font-size: 0.76rem; color: var(--text-secondary); margin: 0.15rem 0 0;
 }
 .kf-auth-divider {
   display: flex; align-items: center; gap: 0.6rem; margin: 1.15rem 0;
   color: var(--text-muted); font-size: 0.72rem; font-weight: 600;
 }
 .kf-auth-divider::before, .kf-auth-divider::after {
   content: ''; flex: 1; height: 1px; background: var(--border-subtle);
 }
 .kf-auth-footer {
   margin-top: 1.2rem; text-align: center; font-size: 0.78rem; color: var(--text-secondary);
 }
 .kf-auth-footer a {
   color: var(--accent-blue); text-decoration: none; cursor: pointer;
   font-weight: 600;
 }
 .kf-auth-footer a:hover { text-decoration: underline; color: #8ab4ff; }
 .kf-auth-error {
   margin-bottom: 0.85rem; padding: 0.6rem 0.8rem; border-radius: var(--radius-sm);
   background: rgba(255, 77, 109, 0.1); border: 1px solid rgba(255, 77, 109, 0.3);
   color: #ff8a9e; font-size: 0.78rem; display: none;
 }
 .kf-auth-error.visible { display: block; }

 /* Tarjeta de perfil / usuarios */
 .kf-user-card {
   background: var(--bg-card); border: 1px solid var(--border-strong);
   border-radius: var(--radius-md); padding: 1.15rem;
   box-shadow: var(--shadow-card);
 }
 .kf-user-avatar {
   width: 56px; height: 56px; border-radius: 12px;
   background: linear-gradient(135deg, var(--accent-purple), var(--accent-cyan));
   display: flex; align-items: center; justify-content: center;
   color: #fff; font-weight: 800; font-size: 1.4rem; flex-shrink: 0;
 }
 .kf-user-meta h3 {
   font-size: 1rem; color: var(--text-primary); margin: 0 0 0.2rem;
 }
 .kf-user-meta p {
   font-size: 0.78rem; color: var(--text-secondary); margin: 0 0 0.1rem;
 }
 .kf-user-badge {
   display: inline-flex; align-items: center; gap: 0.35rem;
   padding: 0.18rem 0.55rem; border-radius: 999px; font-size: 0.71rem; font-weight: 700;
 }
 .kf-user-badge.admin { background: var(--accent-purple-soft); color: #c79cff; }
 .kf-user-badge.manager { background: var(--accent-blue-soft); color: #8ab4ff; }
 .kf-user-badge.cashier { background: var(--accent-emerald-soft); color: #3fffae; }
 .kf-user-badge.viewer { background: var(--accent-amber-soft); color: #ffc933; }

 /* Tabla usuarios admin */
 .kf-users-table-wrap { overflow-x: auto; border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); margin-top: 1rem; }
 .kf-users-table-wrap table { width: 100%; border-collapse: collapse; font-size: 0.82rem; text-align: left; }
 .kf-users-table-wrap th {
   padding: 0.7rem 0.82rem; font-size: 0.72rem; font-weight: 700;
   text-transform: uppercase; color: var(--text-secondary);
   border-bottom: 1px solid var(--border-subtle); white-space: nowrap;
 }
 .kf-users-table-wrap td {
   padding: 0.68rem 0.82rem; border-bottom: 1px solid rgba(42,58,90,0.55); vertical-align: middle;
 }
 .kf-users-table-wrap tr:last-child td { border-bottom: none; }
 .kf-users-table-wrap tr:hover td { background: rgba(24,35,58,0.5); }

 /* Badge rol en tabla */
 .kf-role-badge {
   display: inline-flex; align-items: center; gap: 0.3rem;
   padding: 0.2rem 0.5rem; border-radius: 999px; font-size: 0.7rem; font-weight: 700;
   border: 1px solid transparent;
 }
 .kf-role-badge.super_admin { background: rgba(155,92,246,0.2); color: #c79cff; border-color: rgba(155,92,246,0.4); }
 .kf-role-badge.admin { background: rgba(77,144,255,0.2); color: #8ab4ff; border-color: rgba(77,144,255,0.4); }
 .kf-role-badge.manager { background: rgba(6,182,212,0.2); color: #5eead4; border-color: rgba(6,182,212,0.4); }
 .kf-role-badge.cashier { background: rgba(0,212,138,0.2); color: #3fffae; border-color: rgba(0,212,138,0.4); }
 .kf-role-badge.viewer { background: rgba(255,179,0,0.2); color: #ffc933; border-color: rgba(255,179,0,0.4); }

 /* Header de app (usuario logueado en topbar) */
 .kf-app-user {
   display: flex; align-items: center; gap: 0.65rem;
   padding: 0.35rem 0.75rem; background: var(--bg-input);
   border: 1px solid var(--border-subtle); border-radius: var(--radius-sm);
   font-size: 0.78rem; color: var(--text-primary); cursor: default;
 }
 .kf-app-user .kf-app-user-avatar {
   width: 28px; height: 28px; border-radius: 6px;
   background: var(--accent-blue); display: flex; align-items: center; justify-content: center;
   color: #fff; font-weight: 800; font-size: 0.85rem; flex-shrink: 0;
 }
 .kf-app-user-name { font-weight: 600; color: var(--text-primary); font-size: 0.82rem; }
 .kf-app-user-role { font-size: 0.7rem; color: var(--text-secondary); }
 .kf-app-user-signout {
   margin-left: auto; background: transparent; border: none; color: var(--text-muted);
   font-size: 0.78rem; cursor: pointer; padding: 0.2rem 0.5rem; border-radius: var(--radius-sm);
 }
 .kf-app-user-signout:hover { color: #ff8a9e; background: rgba(255,77,109,0.1); }

 /* Badge de modo desarrollo */
 .kf-dev-badge {
   display: inline-flex; align-items: center; gap: 0.4rem;
   padding: 0.15rem 0.5rem; border-radius: 999px; font-size: 0.68rem;
   background: rgba(255,179,0,0.18); color: #ffc933; border: 1px solid rgba(255,179,0,0.35);
   margin-left: 0.5rem;
 }

 /* Overlay de login (cuando no hay sesión) */
 #auth-overlay {
   position: fixed; inset: 0;
   background: rgba(2, 4, 12, 0.75);
   backdrop-filter: blur(6px);
   z-index: 1000;
   display: flex; align-items: center; justify-content: center;
   padding: 1rem;
 }
 #auth-overlay.hidden { display: none !important; }
 `;
   document.head.appendChild(style);
 }

 /* ------------------------------------------------------------------ */
 // Modal de login / registro
 /* ------------------------------------------------------------------ */
 export function renderLoginModal({ container, onSuccess, onRegister, mode = 'login' } = {}) {
   ensureAuthStyles();
   if (container) container.innerHTML = '';

   const wrap = document.createElement('div');
   wrap.className = 'kf-auth-wrap';
   wrap.innerHTML = `
     <div class="kf-auth-card">
       <div class="brand">
         <div class="kf-auth-brand-icon">KF</div>
         <div class="kf-auth-brand-text">
           <h2>${mode === 'login' ? 'Iniciar sesión' : 'Crear cuenta'}</h2>
           <p>Kaudal Firme — Sistema de Gestión Empresarial</p>
         </div>
       </div>

       <div class="kf-auth-error" id="kf-auth-error"></div>

       <form id="kf-auth-form">
         <div class="form-grid">
           <div class="form-group">
             <label for="kf-auth-email">Correo electrónico</label>
             <input type="email" id="kf-auth-email" placeholder="tú@empresa.com" required autocomplete="email" />
           </div>
           <div class="form-group">
             <label for="kf-auth-password">${mode === 'login' ? 'Contraseña' : 'Nueva contraseña'}</label>
             <input type="password" id="kf-auth-password" required autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" />
           </div>
         </div>

         ${mode === 'register' ? `
         <div class="form-group">
           <label for="kf-auth-name">Nombre completo</label>
           <input type="text" id="kf-auth-name" placeholder="Juan Pérez" required />
         </div>
         <div class="form-group">
           <label for="kf-auth-role">Rol inicial</label>
           <select id="kf-auth-role" required>
             <option value="viewer">Solo lectura</option>
             <option value="cashier">Cajero / Vendedor</option>
             <option value="manager">Gerente</option>
             <option value="admin">Administrador</option>
           </select>
         </div>
         ` : ''}

         <div style="margin-top:1rem; display:flex; justify-content:flex-end;">
           <button type="submit" id="kf-auth-submit" class="btn btn-primary">${mode === 'login' ? 'Ingresar' : 'Crear cuenta'}</button>
         </div>
       </form>

       <div class="kf-auth-divider"><span>o</span></div>

       <div style="display:flex; flex-direction:column; gap:0.5rem; align-items:center;">
         ${mode === 'login'
           ? `<button type="button" id="kf-auth-forgot" class="btn btn-sm" style="width:100%; background:transparent; border:none; color:var(--accent-blue); font-weight:600; padding:0.4rem 0;">¿Olvidaste tu contraseña?</button>`
           : `<button type="button" id="kf-auth-login-link" class="btn btn-sm" style="width:100%; background:transparent; border:none; color:var(--accent-blue); font-weight:600; padding:0.4rem 0;">Ya tienes cuenta. Inicia sesión</button>`
         }
       </div>

       <div class="kf-auth-footer">
         ${mode === 'login'
           ? '<a href="#" id="kf-auth-go-register">Crear una cuenta nueva</a>'
           : '<a href="#" id="kf-auth-go-login">Volver a iniciar sesión</a>'
         }
       </div>
     </div>
   `;

   const form = wrap.querySelector('#kf-auth-form');
   const errorEl = wrap.querySelector('#kf-auth-error');
   const submitBtn = wrap.querySelector('#kf-auth-submit');

   function setError(msg) {
     errorEl.textContent = msg;
     errorEl.classList.add('visible');
   }
   function clearError() {
     errorEl.classList.remove('visible');
   }

   form.addEventListener('submit', async (e) => {
     e.preventDefault();
     clearError();
     const email = form.querySelector('#kf-auth-email').value;
     const password = form.querySelector('#kf-auth-password').value;

     const origText = submitBtn.textContent;
     submitBtn.disabled = true;
     submitBtn.textContent = 'Procesando...';

     try {
       if (mode === 'login') {
         const user = await window.KF.Auth.login(email, password);
         showAuthToast(`Bienvenido, ${user.displayName || user.email}`);
         if (onSuccess) onSuccess(user);
       } else {
         const displayName = form.querySelector('#kf-auth-name').value;
         const role = form.querySelector('#kf-auth-role').value;
         const result = await window.KF.Auth.register({ email, password, displayName, role });
         showAuthToast(result.message || 'Cuenta creada correctamente');
         if (onRegister) onRegister(result.user);
       }
     } catch (err) {
       setError(err.message || 'Ocurrió un error. Intenta nuevamente.');
     } finally {
       submitBtn.disabled = false;
       submitBtn.textContent = origText;
     }
   });

   // Cambiar entre login y registro
   const goRegister = wrap.querySelector('#kf-auth-go-register');
   const goLogin = wrap.querySelector('#kf-auth-go-login');
   const forgot = wrap.querySelector('#kf-auth-forgot');
   const loginLink = wrap.querySelector('#kf-auth-login-link');

   if (goRegister && mode === 'login') {
     goRegister.addEventListener('click', (e) => { e.preventDefault(); if (onRegister) onRegister(); });
   }
   if (goLogin && mode === 'register') {
     goLogin.addEventListener('click', (e) => { e.preventDefault(); if (onSuccess) onSuccess(); });
   }
   if (forgot) {
     forgot.addEventListener('click', async (e) => {
       e.preventDefault();
       const email = prompt('Ingresa tu correo electrónico para recibir instrucciones de restablecimiento:');
       if (!email) return;
       try {
         await window.KF.Auth.sendPasswordReset(email);
         showAuthToast('Si el correo existe, recibirás instrucciones para restablecer tu contraseña.');
       } catch (err) {
         showAuthToast(err.message || 'No se pudo enviar la solicitud.', 'error');
       }
     });
   }
   if (loginLink) {
     loginLink.addEventListener('click', (e) => { e.preventDefault(); if (onSuccess) onSuccess(); });
   }

   if (container) container.appendChild(wrap);
   return wrap;
 }

 /* ------------------------------------------------------------------ */
 // Cabecera de app con usuario logueado
 /* ------------------------------------------------------------------ */
 export function renderAuthHeader({ targetId, user, onLogout } = {}) {
   ensureAuthStyles();
   const target = targetId ? document.getElementById(targetId) : null;
   if (target) {
     const initials = (user.displayName || user.email || 'U')
       .split(/[\s@.]+/)
       .map((p) => p[0])
       .filter(Boolean)
       .slice(0, 2)
       .join('')
       .toUpperCase() || 'U';

     target.innerHTML = `
       <div class="kf-app-user" id="kf-app-user-block">
         <div class="kf-app-user-avatar">${initials}</div>
         <div>
           <div class="kf-app-user-name">${escapeHtml(user.displayName || user.email)}</div>
           <div class="kf-app-user-role">${ROLES[user.role]?.label || user.role}</div>
         </div>
         <button type="button" id="kf-app-user-signout" class="kf-app-user-signout" title="Cerrar sesión">Salir</button>
         ${window.KF.Auth.mode === 'mock' ? '<span class="kf-dev-badge">Modo desarrollo</span>' : ''}
       </div>
     `;
     target.querySelector('#kf-app-user-signout').addEventListener('click', async () => {
       await window.KF.Auth.logout();
       showAuthToast('Sesión cerrada correctamente');
       if (onLogout) onLogout();
     });
   }
   return target;
 }

 /* ------------------------------------------------------------------ */
 // Gestión de usuarios (solo administradores)
 /* ------------------------------------------------------------------ */
 export async function renderUserManagement({ container } = {}) {
   ensureAuthStyles();
   if (!container) return;
   const user = window.KF.Auth.getCurrentUser();
   if (!user || !window.KF.Auth.hasPermission(PERMISSIONS.USERS_READ)) {
     container.innerHTML = `<div class="card" style="padding:2rem; text-align:center; color:var(--text-secondary);">No tienes permisos para ver esta sección.</div>`;
     return;
   }

   container.innerHTML = `
     <div class="card">
       <div class="card-title">
         <span>Gestión de Usuarios y Roles</span>
         <button type="button" id="kf-users-add-btn" class="btn btn-primary btn-sm">+ Agregar Usuario</button>
       </div>
       <p class="card-subtitle">Administra cuentas, roles y permisos de acceso al sistema.</p>
       <div class="kf-users-table-wrap">
         <table>
           <thead>
             <tr>
               <th>Usuario</th><th>Correo</th><th>Rol</th><th>Estado</th><th>Acciones</th>
             </tr>
           </thead>
           <tbody id="kf-users-table-body"></tbody>
         </table>
       </div>
     </div>
   `;

   const tbody = container.querySelector('#kf-users-table-body');
   const addBtn = container.querySelector('#kf-users-add-btn');

   async function loadUsers() {
     let users = [];
     try {
       users = await window.KF.Auth.listUsers();
     } catch (err) {
       showAuthToast(err.message || 'No se pudieron cargar los usuarios.', 'error');
       return;
     }
     const actor = window.KF.Auth.getCurrentUser();
     tbody.innerHTML = users.map((u) => {
       const canManage = window.KF.Auth.permissions.canManageUser(actor, u);
       const canDelete = window.KF.Auth.permissions.canDeleteUser(actor, u);
       const isSelf = actor && actor.uid === u.id;
       const roleHtml = `<span class="kf-role-badge ${u.role || 'viewer'}">${ROLES[u.role]?.label || u.role}</span>`;
       const actions = [];
       if (canManage && !isSelf) {
         actions.push(`<button class="btn btn-sm" onclick="window.KF.AuthUI.editUserRole('${u.id}', '${escapeHtml(u.displayName)}', '${u.role}')" title="Cambiar rol">✏️ Rol</button>`);
       }
       if (canDelete && !isSelf) {
         actions.push(`<button class="btn btn-danger btn-sm" onclick="window.KF.AuthUI.deleteUser('${u.id}', '${escapeHtml(u.displayName)}')" title="Eliminar">🗑️ Eliminar</button>`);
       }
       return `<tr>
         <td><strong>${escapeHtml(u.displayName || u.email)}</strong></td>
         <td class="mono" style="color:var(--text-secondary);">${escapeHtml(u.email)}</td>
         <td>${roleHtml}</td>
         <td><span class="badge badge-emerald">${u.emailVerified ? 'Verificado' : 'Pendiente'}</span></td>
         <td><div style="display:flex; gap:0.3rem;">${actions.join('') || '<span style="color:var(--text-muted); font-size:0.72rem;">—</span>'}</div></td>
       </tr>`;
     }).join('');
   }

   addBtn.addEventListener('click', () => {
     const modalContainer = document.createElement('div');
     document.body.appendChild(modalContainer);
     renderLoginModal({
       container: modalContainer,
       mode: 'register',
       onRegister: async (newUser) => {
         modalContainer.remove();
         showAuthToast(`Usuario "${newUser.displayName}" creado.`);
         loadUsers();
       }
     });
     // Overlay simple para el modal de registro
     modalContainer.style.position = 'fixed';
     modalContainer.style.inset = '0';
     modalContainer.style.background = 'rgba(2,4,12,0.6)';
     modalContainer.style.zIndex = '100';
     modalContainer.style.display = 'flex';
     modalContainer.style.alignItems = 'center';
     modalContainer.style.justifyContent = 'center';
     modalContainer.style.padding = '1rem';
     const card = modalContainer.querySelector('.kf-auth-card');
     if (card) {
       card.style.position = 'relative';
       card.style.zIndex = '101';
     }
     modalContainer.querySelector('.kf-auth-footer a').addEventListener('click', (e) => {
       e.preventDefault();
       modalContainer.remove();
     });
   });

   window.KF.AuthUI.editUserRole = async (uid, displayName, currentRole) => {
     const actor = window.KF.Auth.getCurrentUser();
     const assignable = window.KF.Auth.permissions.assignableRoles(actor);
     if (!assignable || assignable.length === 0) {
       showAuthToast('No puedes asignar roles.', 'error');
       return;
     }
     const optionsHtml = assignable.map((r) => `<option value="${r}" ${r === currentRole ? 'selected' : ''}>${ROLES[r]?.label || r}</option>`).join('');
     const newRole = prompt(
       `Cambiar rol de "${displayName}" (actual: ${ROLES[currentRole]?.label || currentRole})\n\nOpciones: ${assignable.map((r) => ROLES[r]?.label || r).join(', ')}\n\nEscribe el rol exactamente: ${assignable.join(', ')}`,
       currentRole
     );
     if (!newRole || !assignable.includes(newRole)) {
       if (newRole !== null) showAuthToast('Rol no válido o no asignable.', 'error');
       return;
     }
     try {
       await window.KF.Auth.updateUserRole(uid, newRole, actor.uid);
       showAuthToast(`Rol actualizado a ${ROLES[newRole]?.label || newRole}`);
       loadUsers();
     } catch (err) {
       showAuthToast(err.message || 'No se pudo cambiar el rol.', 'error');
     }
   };

   window.KF.AuthUI.deleteUser = async (uid, displayName) => {
     const actor = window.KF.Auth.getCurrentUser();
     openConfirmModal('Eliminar usuario', `¿Eliminar a "${displayName}" del sistema? Esta acción no se puede deshacer.`, async () => {
       try {
         await window.KF.Auth.deleteUser(uid, actor.uid);
         showAuthToast('Usuario eliminado.', 'warn');
         loadUsers();
       } catch (err) {
         showAuthToast(err.message || 'No se pudo eliminar el usuario.', 'error');
       }
     });
   };

   loadUsers();
 }

 /* ------------------------------------------------------------------ */
 // Perfil y cambio de contraseña
 /* ------------------------------------------------------------------ */
 export async function renderProfile({ container, user } = {}) {
   ensureAuthStyles();
   if (!container) return;
   const u = user || window.KF.Auth.getCurrentUser();
   if (!u) {
     container.innerHTML = `<div class="card" style="padding:2rem; text-align:center; color:var(--text-secondary);">Inicia sesión para ver tu perfil.</div>`;
     return;
   }

   const initials = (u.displayName || u.email || 'U')
     .split(/[\s@.]+/)
     .map((p) => p[0])
     .filter(Boolean)
     .slice(0, 2)
     .join('')
     .toUpperCase() || 'U';

   container.innerHTML = `
     <div class="card kf-user-card">
       <div style="display:flex; gap:1rem; align-items:flex-start; flex-wrap:wrap;">
         <div class="kf-user-avatar">${initials}</div>
         <div class="kf-user-meta" style="flex:1; min-width:200px;">
           <h3>${escapeHtml(u.displayName || u.email)}</h3>
           <p style="margin:0 0 0.25rem; font-family:monospace; color:var(--text-secondary);">${escapeHtml(u.email)}</p>
           <p style="margin:0 0 0.5rem;"><span class="kf-user-badge ${u.role || 'viewer'}">${ROLES[u.role]?.label || u.role}</span></p>
           <p style="font-size:0.72rem; color:var(--text-muted); margin:0;">UID: ${escapeHtml(u.uid)} · ${u.emailVerified ? 'Correo verificado' : 'Correo no verificado'}</p>
         </div>
       </div>

       <div style="margin-top:1.3rem; border-top:1px solid var(--border-subtle); padding-top:0.9rem;">
         <div style="font-weight:700; font-size:0.85rem; margin-bottom:0.65rem; color:var(--text-primary);">Cambiar contraseña</div>
         <form id="kf-profile-password-form" class="form-grid">
           <div class="form-group">
             <label for="kf-pw-current">Contraseña actual</label>
             <input type="password" id="kf-pw-current" required />
           </div>
           <div class="form-group">
             <label for="kf-pw-new">Nueva contraseña (mín. 8 caracteres)</label>
             <input type="password" id="kf-pw-new" required />
           </div>
           <div style="grid-column: 1 / -1; display:flex; justify-content:flex-end; gap:0.5rem; margin-top:0.5rem;">
             <button type="button" class="btn btn-sm" onclick="this.closest('form').reset()">Cancelar</button>
             <button type="submit" class="btn btn-primary">Guardar cambios</button>
           </div>
         </form>
       </div>

       <div style="margin-top:1rem; padding:0.8rem; background:var(--bg-input); border:1px solid var(--border-subtle); border-radius:var(--radius-sm); font-size:0.75rem; color:var(--text-secondary);">
         <strong>Permisos activos:</strong><br>
         ${(u.permissions || []).map((p) => `<span class="badge" style="margin:0.15rem 0.4rem 0 0; font-size:0.68rem;">${p}</span>`).join(' ') || '<span style="color:var(--text-muted);">Sin permisos adicionales</span>'}
       </div>
     </div>
   `;

   const form = container.querySelector('#kf-profile-password-form');
   form.addEventListener('submit', async (e) => {
     e.preventDefault();
     const current = form.querySelector('#kf-pw-current').value;
     const newPw = form.querySelector('#kf-pw-new').value;
     const submitBtn = form.querySelector('button[type="submit"]');
     const orig = submitBtn.textContent;
     submitBtn.disabled = true;
     submitBtn.textContent = 'Guardando...';
     try {
       await window.KF.Auth.changePassword(current, newPw);
       showAuthToast('Contraseña actualizada correctamente.');
       form.reset();
     } catch (err) {
       showAuthToast(err.message || 'No se pudo cambiar la contraseña.', 'error');
     } finally {
       submitBtn.disabled = false;
       submitBtn.textContent = orig;
     }
   });
 }

 /* ------------------------------------------------------------------ */
 // Exportación global
 /* ------------------------------------------------------------------ */
 export const AuthUI = {
   renderLoginModal,
   renderAuthHeader,
   renderUserManagement,
   renderProfile,
   showAuthToast,
   openConfirmModal
 };