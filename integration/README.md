# 🔐 Integración de Autenticación — Kaudal Firme

Esta carpeta contiene la capa de integración que conecta el **módulo de autenticación**
(`auth-module/`) con tu aplicación Kaudal Firme sin reescribir `app.js` ni `index.html`.

## Archivos

| Archivo | Propósito |
|---------|-----------|
| `auth-bootstrap.js` | Conecta auth con la app: login como primera vista, oculta/muestra app, protege `switchTab`, maneja logout y expiración de sesión. |
| `auth-operations.js` | Envuelve las funciones globales de `app.js` con `AuthGuard` para exigir permisos en cada operación (guardar producto, registrar venta, exportar, etc.). |
| `README.md` | Esta guía. |

## Cómo integrar (pasos)

### 1. Agrega los enlaces a tu `index.html`

En `<head>`, debajo de tu hoja de estilos actual:

```html
<link rel="stylesheet" href="css/style.css" />
<link rel="stylesheet" href="auth-module/styles.css" />
```

Antes de `</body>`, después de `<script src="js/app.js"></script>`:

```html
<script src="js/app.js"></script>
<script type="module" src="auth-module/auth-entry.js"></script>
<script src="integration/auth-bootstrap.js"></script>
<script src="integration/auth-operations.js"></script>
```

> `auth-entry.js` es `type="module"` porque importa los SDK de Firebase.
> Los otros scripts son clásicos y se ejecutan tras cargar el módulo.

### 2. Asegura que `.app-shell` empiece oculto

En `index.html`, el elemento `<div class="app-shell">` debe iniciar con
`style="display:none"` para que el login sea la primera vista. `auth-bootstrap.js`
lo mostrará automáticamente tras un login exitoso.

### 3. Abre la app

Verás el overlay de login. Credenciales de prueba (modo desarrollo):

| Correo | Contraseña | Rol |
|--------|------------|-----|
| `admin@kaudal.com` | `AdminKF2026!` | Super Administrador |

Tras iniciar sesión, aparecerá el usuario en el topbar con botón **Salir**.
Las pestañas se protegen según el rol.

## Producción con Firebase

### 1. Crea el proyecto en Firebase

1. Ve a https://console.firebase.google.com
2. Crear proyecto → **Authentication** → Método **Correo electrónico/contraseña** → Habilitar.
3. **Firestore Database** → Crear base de datos → desplega las reglas en
   `firestore/rules/firestore.rules`.
4. Configuración del proyecto → Tus aplicaciones → **Agregar aplicación (web)**
   → copia `firebaseConfig`.

### 2. Configura `auth-module/firebase-config.js`

Reemplaza los valores de `firebaseConfig` y cambia:

```js
export const AUTH_MODE = 'firebase';
```

### 3. Despliega las reglas de Firestore

```bash
firebase deploy --only firestore:rules
```

### 4. Crea el primer super_admin

En modo `firebase`, crea el primer usuario desde **Firebase Console >
Authentication > Usuarios**. Luego, en Firestore, crea el documento
`users/{uid}` con `role: "super_admin"` y todos los permisos.

## Seguridad

- Las contraseñas se hashean en servidores de Google (Firebase Auth).
- El frontend nunca ve hashes, contraseñas ni tokens.
- Los errores de login son genéricos (no revelan si el correo existe).
- Se bloquea tras 5 intentos fallidos por 15 minutos.
- Las sesiones expiran por tiempo (8h) e inactividad (30min).
- Todas las operaciones de escritura se validan contra el rol del usuario.
- Firestore Security Rules replican la autorización en el servidor.

## Modo desarrollo vs producción

| | Modo mock (`mock`) | Modo Firebase (`firebase`) |
|---|---|---|
| Base de usuarios | `sessionStorage` (mock) | Firebase Auth + Firestore |
| Contraseñas | Simuladas (no usar en producción) | Hash en servidores de Google |
| Reglas de seguridad | No aplica | `firestore.rules` desplegadas |
| Úsalo para | Probar UI y flujo | Producción real |

Cambia `AUTH_MODE` en `auth-module/firebase-config.js`.