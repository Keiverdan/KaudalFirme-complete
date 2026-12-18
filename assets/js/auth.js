/* AuthClient no recibe, almacena ni transmite tokens de sesión. El backend vincula la sesión a una huella temporal de Google calculada en servidor. */
window.AuthClient = (function () {
  'use strict';
  var isAuthenticated = false;
  var currentUser = null;
  var permissions = [];
  var publicMethods = new Set(['authGetPublicConfig','authLogin','authRegister','authActivateAccount','authRequestPasswordReset','authResetPassword']);

  function hasGas() { return typeof google !== 'undefined' && google && google.script && google.script.run; }
  function invoke(name, args) {
    return new Promise(function (resolve, reject) {
      if (!hasGas()) { reject(new Error('Esta aplicación debe ejecutarse como Web App de Apps Script.')); return; }
      if (!publicMethods.has(name) && !isAuthenticated) { reject(new Error('AUTH_REQUIRED: Inicia sesión para continuar.')); return; }
      var finalArgs = publicMethods.has(name) ? args : [currentUser && currentUser.userId ? currentUser.userId : ''].concat(args);
      google.script.run.withSuccessHandler(resolve).withFailureHandler(function (err) {
        var e = new Error(err && err.message ? err.message : String(err));
        if (/AUTH_(REQUIRED|EXPIRED):/.test(e.message) && window.AuthUI) window.AuthUI.expireSession(e.message);
        reject(e);
      })[name].apply(null, finalArgs);
    });
  }
  return {
    call: invoke,
    setSession: function (data) { isAuthenticated = true; currentUser = data.user || null; permissions = data.permissions || []; },
    setValidated: function (data) { currentUser = data.user || currentUser; permissions = data.permissions || permissions; },
    clear: function () { isAuthenticated = false; currentUser = null; permissions = []; },
    user: function () { return currentUser ? Object.assign({}, currentUser) : null; },
    can: function (permission) { return permissions.indexOf(permission) >= 0; },
    permissionList: function () { return permissions.slice(); },
    authenticated: function () { return isAuthenticated; }
  };
})();

window.AuthUI = (function () {
  'use strict';
  var config = {};
  var roles = [];
  var accessControl = null;
  var userPage = 1;
  var auditPage = 1;
  var idleTimer = null;
  var idleMs = 30 * 60 * 1000;
  var appStarted = false;
  var lastHeartbeatAt = 0;
  var heartbeatPending = false;
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]); }); };

  function message(el, text, type) {
    if (!el) return;
    el.textContent = text || '';
    el.className = 'kf-auth-message' + (type ? ' ' + type : '');
    el.style.display = text ? 'block' : 'none';
  }
  function busy(form, yes) { var b = form && form.querySelector('button[type="submit"]'); if (b) b.disabled = !!yes; }
  function showView(name) {
    document.querySelectorAll('.kf-auth-view').forEach(function (v) { v.classList.remove('active'); });
    var v = $('authView' + name.charAt(0).toUpperCase() + name.slice(1));
    if (v) v.classList.add('active');
    message($('authGateMessage'), '', '');
  }
  function showGate() { $('authGate').style.display = 'flex'; $('appRoot').style.display = 'none'; }
  function startIdleTimer() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(function () { expireSession('La sesión se cerró por inactividad.'); }, idleMs);
  }
  function onActivity() {
    if (!AuthClient.authenticated()) return;
    startIdleTimer();
    var now = Date.now();
    if (heartbeatPending || now - lastHeartbeatAt < 4 * 60 * 1000) return;
    heartbeatPending = true;
    AuthClient.call('authSessionValidate').then(function (valid) {
      var before = AuthClient.permissionList().slice().sort().join('|');
      var after = (valid.permissions || []).slice().sort().join('|');
      AuthClient.setValidated(valid);
      if (before !== after) {
        // Cambios de rol/permisos fuerzan una nueva autenticación y una limpieza
        // del estado local según los permisos recién asignados.
        AuthClient.call('authLogout').catch(function () {}).finally(function () {
          expireSession('Los permisos de tu cuenta han cambiado. Inicia sesión nuevamente.');
        });
        return;
      }
      lastHeartbeatAt = Date.now();
      applyPermissions();
    }).catch(function () {}).finally(function () { heartbeatPending = false; });
  }
  function attachActivity() { ['click','keydown','mousemove','touchstart','scroll'].forEach(function (evt) { document.addEventListener(evt, onActivity, { passive:true }); }); startIdleTimer(); }
  function applyPermissions() {
    document.querySelectorAll('[data-permission]').forEach(function (el) {
      el.style.display = AuthClient.can(el.getAttribute('data-permission')) ? '' : 'none';
    });
    document.querySelectorAll('[data-permission-all]').forEach(function (el) {
      var required = el.getAttribute('data-permission-all').split(',').map(function (p) { return p.trim(); }).filter(Boolean);
      el.style.display = required.every(function (p) { return AuthClient.can(p); }) ? '' : 'none';
    });
    document.querySelectorAll('[data-permission-form]').forEach(function (el) {
      var allowed = AuthClient.can(el.getAttribute('data-permission-form'));
      el.querySelectorAll('input,select,textarea,button').forEach(function (control) { control.disabled = !allowed; });
      el.setAttribute('aria-disabled', allowed ? 'false' : 'true');
    });
    var admin = AuthClient.can('users.manage') || AuthClient.can('roles.manage') || AuthClient.can('settings.manage') || AuthClient.can('audit.view');
    if ($('authAdminButton')) $('authAdminButton').style.display = admin ? '' : 'none';
    if ($('authProfileButton')) $('authProfileButton').style.display = AuthClient.can('profile.view') ? '' : 'none';
    var u = AuthClient.user();
    if ($('authTopUserLabel')) $('authTopUserLabel').textContent = u ? (u.displayName + ' · ' + u.roleName) : '';
  }
  async function finishLogin(data) {
    AuthClient.setSession(data);
    lastHeartbeatAt = Date.now(); heartbeatPending = false;
    var valid = await AuthClient.call('authSessionValidate');
    AuthClient.setValidated(valid);
    idleMs = Math.max(1, Number(config.sessionIdleMinutes) || 30) * 60 * 1000;
    $('authGate').style.display = 'none';
    $('appRoot').style.display = 'flex';
    appStarted = true;
    applyPermissions();
    attachActivity();
    if (typeof window.startAuthenticatedApp === 'function') await window.startAuthenticatedApp(AuthClient.user(), AuthClient.permissionList());
  }
  async function initialize() {
    showGate();
    try {
      config = await AuthClient.call('authGetPublicConfig');
      $('authShowRegister').style.display = config.allowSelfRegistration ? '' : 'none';
      $('authProvisionNote').style.display = config.hasActiveAdmin ? 'none' : '';
      idleMs = Math.max(1, Number(config.sessionIdleMinutes) || 30) * 60 * 1000;
    } catch (err) { message($('authGateMessage'), err.message || 'No se pudo conectar con Apps Script.', 'error'); }
    wireForms();
  }
  function wireForms() {
    $('authLoginForm').addEventListener('submit', async function (e) {
      e.preventDefault(); var form = this; busy(form,true);
      try {
        var data = await AuthClient.call('authLogin', $('authLoginEmail').value, $('authLoginPassword').value);
        $('authLoginPassword').value = '';
        await finishLogin(data);
      } catch (err) { message($('authGateMessage'), err.message.replace(/^AUTH_[A-Z_]+:\s*/, ''), 'error'); }
      finally { busy(form,false); }
    });
    $('authRegisterForm').addEventListener('submit', async function (e) {
      e.preventDefault(); var form = this; busy(form,true);
      try {
        var r = await AuthClient.call('authRegister', $('authRegisterName').value, $('authRegisterEmail').value);
        $('authActivateEmail').value = $('authRegisterEmail').value;
        showView('activate'); message($('authGateMessage'), r.message, 'success');
      } catch (err) { message($('authGateMessage'), err.message, 'error'); }
      finally { busy(form,false); }
    });
    $('authActivateForm').addEventListener('submit', async function (e) {
      e.preventDefault(); var form = this; busy(form,true);
      try {
        var r = await AuthClient.call('authActivateAccount', $('authActivateEmail').value, $('authActivateCode').value, $('authActivatePassword').value);
        $('authActivateCode').value = ''; $('authActivatePassword').value = '';
        showView('login'); message($('authGateMessage'), r.message, 'success');
      } catch (err) { message($('authGateMessage'), err.message, 'error'); }
      finally { busy(form,false); }
    });
    $('authRecoverForm').addEventListener('submit', async function (e) {
      e.preventDefault(); var form = this; busy(form,true);
      try {
        var r = await AuthClient.call('authRequestPasswordReset', $('authRecoverEmail').value);
        $('authResetForm').style.display = 'grid';
        message($('authGateMessage'), r.message, 'success');
      } catch (err) { message($('authGateMessage'), err.message, 'error'); }
      finally { busy(form,false); }
    });
    $('authResetForm').addEventListener('submit', async function (e) {
      e.preventDefault(); var form = this; busy(form,true);
      try {
        var r = await AuthClient.call('authResetPassword', $('authRecoverEmail').value, $('authResetCode').value, $('authResetPassword').value);
        $('authResetCode').value = ''; $('authResetPassword').value = ''; $('authResetForm').style.display = 'none';
        showView('login'); message($('authGateMessage'), r.message, 'success');
      } catch (err) { message($('authGateMessage'), err.message, 'error'); }
      finally { busy(form,false); }
    });
    $('authProfileForm').addEventListener('submit', saveProfile);
    $('authChangePasswordForm').addEventListener('submit', changePassword);
    $('authInviteForm').addEventListener('submit', inviteUser);
    $('authRoleForm').addEventListener('submit', saveRole);
    $('authUserSearch').addEventListener('keydown', function(e){ if(e.key==='Enter'){e.preventDefault();loadUsers(1);} });
  }
  async function expireSession(reason) {
    if (!AuthClient.authenticated()) return;
    clearTimeout(idleTimer);
    lastHeartbeatAt = 0; heartbeatPending = false;
    AuthClient.clear();
    if (typeof window.stopAuthenticatedApp === 'function') window.stopAuthenticatedApp();
    appStarted = false;
    showGate();
    $('authLoginPassword').value = '';
    message($('authGateMessage'), (reason || 'La sesión expiró.') + ' Inicia sesión nuevamente.', 'error');
  }
  async function logout() {
    try { await AuthClient.call('authLogout'); } catch (e) {}
    await expireSession('Sesión cerrada.');
  }
  async function openProfile() {
    if (!AuthClient.can('profile.view')) return;
    try {
      var r = await AuthClient.call('authGetMyProfile');
      $('authProfileName').value = r.user.displayName; $('authProfileEmail').value = r.user.email; $('authProfileRole').value = r.user.roleName;
      $('authProfileModal').classList.add('open'); message($('authProfileMessage'),'','');
    } catch (e) { message($('authProfileMessage'),e.message,'error'); }
  }
  function closeProfile() { $('authProfileModal').classList.remove('open'); }
  async function saveProfile(e) {
    e.preventDefault();
    try { var r = await AuthClient.call('authUpdateMyProfile',{displayName:$('authProfileName').value}); message($('authProfileMessage'),'Perfil actualizado.','success'); $('authTopUserLabel').textContent = r.user.displayName + ' · ' + r.user.roleName; }
    catch (err) { message($('authProfileMessage'),err.message,'error'); }
  }
  async function changePassword(e) {
    e.preventDefault();
    try {
      var r = await AuthClient.call('authChangeMyPassword',$('authCurrentPassword').value,$('authNewPassword').value);
      $('authCurrentPassword').value = ''; $('authNewPassword').value = '';
      message($('authProfileMessage'),r.message,'success');
      setTimeout(function(){ logout(); },700);
    } catch (err) { message($('authProfileMessage'),err.message,'error'); }
  }

  async function openAdmin() {
    if (!(AuthClient.can('users.manage') || AuthClient.can('roles.manage') || AuthClient.can('settings.manage') || AuthClient.can('audit.view'))) return;
    $('authAdminModal').classList.add('open'); message($('authAdminMessage'),'','');
    document.querySelector('[data-auth-tab="users"]').style.display = AuthClient.can('users.manage') ? '' : 'none';
    $('authRolesTabButton').style.display = AuthClient.can('roles.manage') ? '' : 'none';
    $('authSettingsTabButton').style.display = AuthClient.can('settings.manage') ? '' : 'none';
    $('authAuditTabButton').style.display = AuthClient.can('audit.view') ? '' : 'none';
    await loadAdminPrerequisites();
    var firstTab = AuthClient.can('users.manage') ? 'users' : (AuthClient.can('roles.manage') ? 'roles' : (AuthClient.can('settings.manage') ? 'settings' : 'audit'));
    showAdminTab(firstTab);
  }
  function closeAdmin() { $('authAdminModal').classList.remove('open'); }
  async function loadAdminPrerequisites() {
    try {
      if (AuthClient.can('users.manage')) {
        var data = await AuthClient.call('authAdminGetUserRoles'); roles = data.roles || [];
        var opts = roles.map(function(r){return '<option value="'+esc(r.roleId)+'">'+esc(r.name)+'</option>';}).join('');
        $('authInviteRole').innerHTML = opts; $('authUserRoleFilter').innerHTML = '<option value="ALL">Todos los roles</option>'+opts;
        await loadUsers(1);
      }
      if (AuthClient.can('roles.manage')) { accessControl = await AuthClient.call('authAdminGetAccessControl'); roles = accessControl.roles || roles; renderRoleList(); }
      if (AuthClient.can('settings.manage')) { var c = await AuthClient.call('authGetPublicConfig'); $('authAllowRegistration').checked = !!c.allowSelfRegistration; $('authRegistrationApproval').checked = c.registrationNeedsApproval !== false; }
    } catch (err) { message($('authAdminMessage'),err.message,'error'); }
  }
  function showAdminTab(name) {
    var required = {users:'users.manage',roles:'roles.manage',settings:'settings.manage',audit:'audit.view'};
    if (required[name] && !AuthClient.can(required[name])) return;
    document.querySelectorAll('[data-auth-tab]').forEach(function(b){b.classList.toggle('active',b.getAttribute('data-auth-tab')===name);});
    document.querySelectorAll('.kf-auth-panel').forEach(function(p){p.classList.remove('active');});
    var panel = $('authAdminPanel'+name.charAt(0).toUpperCase()+name.slice(1)); if(panel)panel.classList.add('active');
    if(name==='users')loadUsers(userPage||1); if(name==='audit')loadAudit(auditPage||1);
  }
  async function loadUsers(page) {
    userPage = page || 1; $('authUsersTableBody').innerHTML = '<tr><td colspan="5">Consultando usuarios…</td></tr>';
    try {
      var r = await AuthClient.call('authAdminListUsers',userPage,10,$('authUserSearch').value,$('authUserStatus').value,$('authUserRoleFilter').value);
      if(!r.items.length){$('authUsersTableBody').innerHTML='<tr><td colspan="5" class="kf-auth-small">No hay usuarios para esos filtros.</td></tr>';}
      else $('authUsersTableBody').innerHTML = r.items.map(function(u){
        var canChangeRole = AuthClient.can('roles.manage');
        var roleOpts = roles.map(function(x){return '<option value="'+esc(x.roleId)+'" '+(u.roleId===x.roleId?'selected':'')+'>'+esc(x.name)+'</option>';}).join('');
        var statuses = ['ACTIVE','INVITED','PENDING','INACTIVE'].map(function(s){return '<option value="'+s+'" '+(u.status===s?'selected':'')+'>'+s+'</option>';}).join('');
        var last = u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleString() : '—';
        return '<tr><td><input class="kf-auth-inline-input" id="auth-name-'+esc(u.userId)+'" value="'+esc(u.displayName)+'" maxlength="100"/><div class="kf-auth-small">'+esc(u.email)+'</div></td><td><select id="auth-role-'+esc(u.userId)+'" '+(canChangeRole?'':'disabled')+'>'+roleOpts+'</select></td><td><select id="auth-status-'+esc(u.userId)+'">'+statuses+'</select></td><td>'+esc(last)+'</td><td><button class="kf-auth-btn secondary" type="button" onclick="AuthUI.updateUser(\''+esc(u.userId)+'\')">Guardar</button></td></tr>';
      }).join('');
      renderPager('authUsersPagination',r,'AuthUI.loadUsers');
    } catch(err) { $('authUsersTableBody').innerHTML='<tr><td colspan="5">'+esc(err.message)+'</td></tr>'; }
  }
  function renderPager(id,r,handler) {
    var el=$(id); if(!el)return;
    var start=r.total?((r.page-1)*r.pageSize+1):0, end=Math.min(r.total,r.page*r.pageSize);
    el.innerHTML='<span>Mostrando '+start+'–'+end+' de '+r.total+' · Página '+r.page+'/'+r.totalPages+'</span><span><button '+(r.page<=1?'disabled':'')+' onclick="'+handler+'('+(r.page-1)+')">Anterior</button> <button '+(r.page>=r.totalPages?'disabled':'')+' onclick="'+handler+'('+(r.page+1)+')">Siguiente</button></span>';
  }
  async function updateUser(userId) {
    try {
      await AuthClient.call('authAdminUpdateUser',{userId:userId,displayName:$('auth-name-'+userId).value,roleId:$('auth-role-'+userId).value,status:$('auth-status-'+userId).value});
      message($('authAdminMessage'),'Usuario actualizado.','success'); await loadUsers(userPage);
    } catch(err) { message($('authAdminMessage'),err.message,'error'); }
  }
  async function inviteUser(e) {
    e.preventDefault();
    try {
      var r = await AuthClient.call('authAdminInviteUser',{displayName:$('authInviteName').value,email:$('authInviteEmail').value,roleId:$('authInviteRole').value});
      $('authInviteName').value='';$('authInviteEmail').value='';message($('authAdminMessage'),r.message,'success');await loadUsers(1);
    } catch(err) { message($('authAdminMessage'),err.message,'error'); }
  }
  function renderRoleList() {
    var box=$('authRoleList'); if(!box||!accessControl)return;
    box.innerHTML=accessControl.roles.map(function(r){return '<button type="button" class="kf-auth-tab" style="text-align:left" onclick="AuthUI.editRole(\''+esc(r.roleId)+'\')">'+esc(r.name)+'</button>';}).join('');
  }
  function editRole(roleId) {
    var role=accessControl.roles.find(function(r){return r.roleId===roleId;}); if(!role)return;
    $('authRoleId').value=role.roleId;$('authRoleName').value=role.name;$('authRoleDescription').value=role.description;$('authRoleEditorTitle').textContent='Editar · '+role.name;
    renderPermissionChecks(role.permissions);
  }
  function newRole() { $('authRoleId').value='';$('authRoleName').value='';$('authRoleDescription').value='';$('authRoleEditorTitle').textContent='Crear nuevo rol';renderPermissionChecks([]); }
  function renderPermissionChecks(selected) {
    var groups={};(accessControl.permissions||[]).forEach(function(p){(groups[p.group]||(groups[p.group]=[])).push(p);});
    $('authRolePermissions').innerHTML=Object.keys(groups).map(function(g){return '<div style="grid-column:1/-1;color:#8ab4ff;font-weight:750;font-size:11px;margin-top:5px">'+esc(g)+'</div>'+groups[g].map(function(p){return '<label class="kf-auth-perm"><input type="checkbox" value="'+esc(p.id)+'" '+(selected.indexOf(p.id)>=0?'checked':'')+'/> '+esc(p.label)+'</label>';}).join('');}).join('');
    if($('authRoleId').value==='ADMIN') document.querySelectorAll('#authRolePermissions input').forEach(function(c){c.checked=true;c.disabled=true;});
  }
  function toggleAllRolePermissions(checked) { document.querySelectorAll('#authRolePermissions input:not(:disabled)').forEach(function(c){c.checked=!!checked;}); }
  async function saveRole(e) {
    e.preventDefault();
    try {
      var permissions=Array.from(document.querySelectorAll('#authRolePermissions input:checked')).map(function(x){return x.value;});
      var r=await AuthClient.call('authAdminSaveRole',{roleId:$('authRoleId').value,name:$('authRoleName').value,description:$('authRoleDescription').value,permissions:permissions});
      message($('authAdminMessage'),r.message,'success');accessControl=await AuthClient.call('authAdminGetAccessControl');renderRoleList();editRole(r.roleId);
      if (AuthClient.can('users.manage')) {
        var rr=await AuthClient.call('authAdminGetUserRoles');roles=rr.roles;var opts=roles.map(function(x){return '<option value="'+esc(x.roleId)+'">'+esc(x.name)+'</option>';}).join('');$('authInviteRole').innerHTML=opts;$('authUserRoleFilter').innerHTML='<option value="ALL">Todos los roles</option>'+opts;
      }
    } catch(err){message($('authAdminMessage'),err.message,'error');}
  }
  async function saveRegistrationSettings() {
    try { await AuthClient.call('authAdminSetRegistration',$('authAllowRegistration').checked,$('authRegistrationApproval').checked);message($('authAdminMessage'),'Configuración de registro guardada.','success'); }
    catch(err){message($('authAdminMessage'),err.message,'error');}
  }
  async function loadAudit(page) {
    auditPage=page||1;$('authAuditBody').innerHTML='<tr><td colspan="4">Cargando…</td></tr>';
    try { var r=await AuthClient.call('authAdminListAudit',auditPage,10,$('authAuditSearch').value);$('authAuditBody').innerHTML=r.items.length?r.items.map(function(a){return '<tr><td>'+esc(new Date(a.createdAt).toLocaleString())+'</td><td>'+esc(a.email||'Sistema')+'</td><td>'+esc(a.action)+'</td><td>'+esc(a.details)+'</td></tr>';}).join(''):'<tr><td colspan="4">Sin eventos.</td></tr>';renderPager('authAuditPagination',r,'AuthUI.loadAudit'); }
    catch(err){$('authAuditBody').innerHTML='<tr><td colspan="4">'+esc(err.message)+'</td></tr>';}
  }

  return {
    initialize: initialize, showView: showView, finishLogin: finishLogin, logout: logout,
    expireSession: expireSession, openProfile: openProfile, closeProfile: closeProfile,
    openAdmin: openAdmin, closeAdmin: closeAdmin, showAdminTab: showAdminTab,
    loadUsers: loadUsers, updateUser: updateUser, editRole: editRole, newRole: newRole, applyPermissions: applyPermissions,
    toggleAllRolePermissions: toggleAllRolePermissions, saveRegistrationSettings: saveRegistrationSettings,
    loadAudit: loadAudit
  };
})();
