# 🔐 Kaudal Firme — Módulo de Autenticación Empresarial

Sistema de gestión empresarial (Inventario, Ventas, Balance de Capital y Tasa Cambiaria)
con **módulo de autenticación integrado**, seguro, responsive, reutilizable y de alto
rendimiento, usando **Firebase Authentication + Firestore**.

**Primera vista: inicio de sesión.** Tras autenticarse, se muestra la aplicación con control
de acceso basado en roles y permisos (RBAC).

---

## 📂 Estructura del proyecto (listo para GitHub)

```
codepages/
├── index.html                    # App principal (login como primera vista)
├── css/
│   └── style.css                 # Estilos originales de la app (tema oscuro)
├── js/
│   └── app.js                    # Lógica original de la app (sin cambios)
├── auth-module/                  # ◀─ MÓDULO DE AUTENTICACIÓN (reutilizable)
│   ├── firebase-config.js        # Configuración de Firebase (modo mock / firebase)
│   ├── session.js                # Gestión de sesiones (TTL, inactividad)
│   ├── permissions.js            # Roles y permisos (RBAC)
│   ├── auth-service.js           # Servicio central (login, registro, reset, perfil, usuarios)
│   ├── auth-ui.js                # Interfaz de usuario (login, perfil, gestión usuarios)
│   ├── auth-guard.js             # Protección de rutas y operaciones
│   ├── auth-entry.js             # Punto de entrada (expone window.KF.Auth…)
│   └── styles.css                # Estilos del módulo auth
├── firestore/
│   └── rules/
│       └── firestore.rules       # Reglas de seguridad del servidor (desplegar en Firebase)
├── integration/
│   ├── auth-bootstrap.js         # Integración no invasiva con la app (login primero)
│   ├── auth-operations.js        # Protección de funciones de app.js con AuthGuard
│   └── README.md                 # Guía de integración
├── .env.example                  # Ejemplo de variables de entorno
├── .gitignore                    # Archivos ignorados por Git
├── package.json                  # Metadata del proyecto
└── README.md                     # Esta guía
```

---

## 🚀 Inicio rápido (modo desarrollo, sin Firebase)

El módulo viene en **modo mock** (`AUTH_MODE = 'mock'`). Puedes probar login, sesiones,
roles y permisos inmediatamente sin configurar Firebase.

### 1. Abre la aplicación

Ejecuta `index.html` en un servidor local (por ejemplo con Live Server de VS Code o
`npx serve`). No lo abras directamente como `file://` porque los módulos ES (`type="module"`)
requieren HTTP.

```bash
# Opción A: con npx serve
npx serve .

# Opción B: con Python
python -m http.server 8000
```

### 2. Primera vista: login

Verás el **overlay de inicio de sesión** cubriendo la app. Credenciales de prueba
(modo desarrollo):

| Correo | Contraseña | Rol | Puede |
|--------|------------|-----|-------|
| `admin@kaudal.com` | `AdminKF2026!` | Super Administrador | Acceso total, gestionar usuarios y roles |

### 3. Tras iniciar sesión

- El overlay de login desaparece y se muestra la app (Panel General).
- El usuario aparece en el **topbar superior** con su nombre, rol y botón **Salir**.
- Las pestañas se protegen según el rol del usuario.
- La sesión expira tras 8 horas de uso o 30 minutos de inactividad.

---

## ☁️ Producción con Firebase

### 1. Crea el proyecto en Firebase

1. Ve a https://console.firebase.google.com
2. Crear proyecto
3. **Authentication** → Método **Correo electrónico/contraseña** → Habilitar
4. **Firestore Database** → Crear base de datos
5. Configuración del proyecto → Tus aplicaciones → **Agregar aplicación (web)**
   → copia los valores de `firebaseConfig`

### 2. Configura las variables de entorno

Copia `.env.example` a `.env` y rellena con tus valores reales:

```bash
cp .env.example .env
```

O edita directamente `auth-module/firebase-config.js`:

```js
export const firebaseConfig = {
  apiKey: "TU_API_KEY_REAL",
  authDomain: "TU_PROYECTO.firebaseapp.com",
  projectId: "TU_PROYECTO",
  storageBucket: "TU_PROYECTO.appspot.com",
  messagingSenderId: "123456789012",
  appId: "1:123456789012:web:TU_APP_ID"
};

export const AUTH_MODE = 'firebase'; // cambia de 'mock' a 'firebase'
```

> ⚠️ **Nunca subas el archivo `.env` real a GitHub.** Está en `.gitignore`.

### 3. Despliega las reglas de Firestore

Desde Firebase Console o Firebase CLI:

```bash
firebase deploy --only firestore:rules
```

Archivo: `firestore/rules/firestore.rules` (incluido en la entrega).

### 4. Crea el primer super_admin

En modo `firebase`, crea el primer usuario desde **Firebase Console > Authentication > Usuarios**.
Luego, en Firestore, crea el documento `users/{uid}` con:

```json
{
  "email": "admin@tuempresa.com",
  "displayName": "Super Administrador",
  "role": "super_admin",
  "permissions": ["todos los permisos"],
  "emailVerified": true,
  "createdAt": <timestamp>
}
```

---

## 🔑 Funcionalidades del módulo de autenticación

| Funcionalidad | Descripción |
|--------------|-------------|
| **Inicio de sesión** | Overlay de login (correo + contraseña). Errores genéricos (no revela si el correo existe). |
| **Cierre de sesión** | Botón **Salir** en el topbar. Limpia la sesión y vuelve al login. |
| **Registro de usuarios** | Configurable por administrador. Puede estar abierto o cerrado. Rol asignable por el admin. |
| **Recuperación de contraseña** | "¿Olvidaste tu contraseña?" → envío de reset por correo (Firebase). Mensaje genérico siempre. |
| **Gestión de usuarios, roles y permisos** | Vista de administración (solo admin/super_admin). Cambiar rol, eliminar usuarios, listar todos. |
| **Protección de rutas** | `switchTab` comprueba `ROUTE_PERMISSIONS` antes de mostrar cada vista. |
| **Protección de operaciones** | `AuthGuard.guardOperation()` envuelve funciones de `app.js` (guardar producto, registrar venta, exportar, etc.). |
| **Expiración de sesión** | TTL absoluto (por defecto 8h) + inactividad (30min). Cierre automático. |
| **Perfil y cambio de contraseña** | Sección de perfil con cambio de contraseña (requiere contraseña actual y reautenticación). |

---

## 🔐 Seguridad implementada

1. **Contraseñas hasheadas:** Firebase Auth hashea y valida contraseñas en sus servidores. El frontend **nunca** ve el hash ni la contraseña fuera del envío cifrado (HTTPS).
2. **Validación en servidor:** Firestore Security Rules aplican autorización del lado del servidor; el cliente no puede eludirlas.
3. **Sesiones protegidas:** TTL absoluto + inactividad. Almacenamiento en `sessionStorage` (se limpia al cerrar pestaña).
4. **Rate limiting:** Máximo 5 intentos fallidos → bloqueo de 15 minutos (por correo). Firebase también aplica sus propios límites.
5. **Sin enumeración de correos:** Todos los errores de login/reset son genéricos ("Correo o contraseña incorrectos" / "Si el correo existe...").
6. **No expone tokens/hashes:** Los ID tokens los gestiona el SDK de Firebase internamente; nunca se escriben en logs ni se envían al frontend expuestos.
7. **Validación de datos:** Correos con regex, contraseña mínima 8 caracteres, roles válidos.
8. **Primera vista segura:** La app (`app-shell`) inicia oculta y solo se muestra tras autenticación exitosa.

---

## 👥 Roles y permisos incluidos

| Rol | Puede | Puede gestionar usuarios |
|-----|-------|--------------------------|
| `super_admin` | Todo el sistema, incluida gestión de usuarios y otros super_admin | Sí (todos) |
| `admin` | Gestión completa de negocio, usuarios (excepto super_admin), configuración | Sí (excepto super_admin) |
| `manager` | Inventario, ventas, capital, reportes, ver usuarios | No |
| `cashier` | Registrar ventas, ver inventario/capital (solo lectura) | No |
| `viewer` | Solo lectura de todo | No |

El rol por defecto al registrar es `viewer` (configurable).

---

## 🛠️ Proteger operaciones de `app.js` (recomendado)

El `auth-bootstrap.js` ya protege las pestañas (`switchTab`). Para proteger operaciones específicas
(guardar producto, registrar venta, exportar, etc.), carga `integration/auth-operations.js` después
de `auth-bootstrap.js`. Esto envuelve las funciones globales de `app.js` con `AuthGuard`.

Ejemplo manual (si quieres envolver una función específica):

```js
const { Auth, AuthGuard, Permissions } = window.KF;

const originalSaveProduct = window.saveProduct;
window.saveProduct = AuthGuard.guardOperation(
  Permissions.PERMISSIONS.INVENTORY_WRITE,
  originalSaveProduct
);
```

Si una operación falla por falta de auth/permiso, lanza error con código `AUTH_REQUIRED`
o `AUTH_FORBIDDEN` que se muestra como toast amigable.

---

## 🧪 Modo desarrollo vs producción

| | Modo mock (`mock`) | Modo Firebase (`firebase`) |
|---|---|---|
| Base de usuarios | `sessionStorage` (mock) | Firebase Auth + Firestore |
| Contraseñas | Simuladas (no usar en producción) | Hash en servidores de Google |
| Reglas de seguridad | No aplica | `firestore.rules` desplegadas |
| Registro público | Controlado por `sessionStorage` | Controlado por `systemConfig` en Firestore |
| Úsalo para | Probar UI y flujo | Producción real |

Cambia `AUTH_MODE` en `auth-module/firebase-config.js`.

---

## 📌 Cómo subir a GitHub

```bash
git init
git add .
git commit -m "feat: Kaudal Firme con módulo de autenticación empresarial"
git branch -M main
git remote add origin https://github.com/TU_USUARIO/kaudal-firme.git
git push -u origin main
```

**Antes de subir:**
1. ✅ Copia `.env.example` a `.env` y rellena con tus claves de Firebase (si usas modo producción).
2. ✅ Asegúrate de que `.env` está en `.gitignore` (ya lo está).
3. ✅ No subas claves privadas, archivos `.env` reales, ni `node_modules/`.

---

## 📞 Soporte

Este módulo está diseñado para ser **reutilizable en futuras aplicaciones**. No modifiques
los archivos dentro de `auth-module/` si quieres mantenerlos reutilizables. Personaliza
`integration/` y `AUTH_CONFIG` según tu negocio.

Para cambiar el diseño del login, edita `auth-module/auth-ui.js` y `auth-module/styles.css`.
Para cambiar los roles y permisos, edita `auth-module/permissions.js`.