/*
 * ============================================================================
 # Kaudal Firme — Módulo de Autenticación Empresarial
 # firebase-config.js
 # ============================================================================
 # Configuración e inicialización de Firebase (Authentication + Firestore).
 #
 # PASOS OBLIGATORIOS antes de usar en producción:
 # 1. Crea un proyecto en https://console.firebase.google.com
 # 2. Habilita "Authentication" > Método: Correo electrónico/contraseña.
 # 3. Habilita "Firestore Database".
 # 4. Copia los datos de configuración (Configuración del proyecto >
 #    Tus aplicaciones > Web) y pégalos abajo (o usa variables de entorno).
 # 5. Despliega las reglas de seguridad: firestore/rules/firestore.rules
 #
 # Modos de operación:
 #  - 'firebase': Firebase Auth + Firestore (producción). Las contraseñas se
 #    hashean y validan en servidores de Google; el frontend nunca ve el hash.
 #  - 'mock': simulación con localStorage/sessionStorage (desarrollo / pruebas
 #    sin Firebase). Ideal para probar la UI inmediatamente.
 #
 # SDKs cargados por CDN (módulos ES, Firebase JS SDK v10 modular).
 # ============================================================================*/

 /* ------------------------------------------------------------------ */
 // 1. CONFIGURACIÓN DE TU PROYECTO FIREBASE (REEMPLAZA CON TUS VALORES REALES)
 /* ------------------------------------------------------------------ */
const firebaseConfig = {
  apiKey: "AIzaSyDC3gCyNz3SbNgSxn9o7Hu06sLU1mgcUHg",
  authDomain: "kaudal-database.firebaseapp.com",
  projectId: "kaudal-database",
  storageBucket: "kaudal-database.firebasestorage.app",
  messagingSenderId: "535978678001",
  appId: "1:535978678001:web:d15a462b221abbb0517b50"
};

 /* ------------------------------------------------------------------ */
 // 2. MODO DE OPERACIÓN
 //    'firebase'  -> usa Firebase Auth + Firestore (producción)
 //    'mock'      -> simula auth con sessionStorage (desarrollo / pruebas)
 /* ------------------------------------------------------------------ */
 export const AUTH_MODE = 'firebase'; // cámbialo a 'firebase' cuando tengas credenciales

 /* ------------------------------------------------------------------ */
 // 3. INICIALIZACIÓN LAZY (solo si modo firebase)
 //    Se inicializa bajo demanda para no cargar el SDK en modo mock.
 /* ------------------------------------------------------------------ */
 let firebaseApp = null;
 let firebaseAuth = null;
 let firebaseDb = null;
 let firebaseInitialized = false;

 export async function ensureFirebase() {
   if (firebaseInitialized) return { firebaseAuth, firebaseDb };
   firebaseInitialized = true;

   if (AUTH_MODE !== 'firebase') {
     return { firebaseAuth: null, firebaseDb: null };
   }

   try {
     const { initializeApp } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js');
     firebaseApp = initializeApp(firebaseConfig);

     const { getAuth } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js');
     firebaseAuth = getAuth(firebaseApp);

     const { getFirestore } = await import('https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js');
     firebaseDb = getFirestore(firebaseApp);

     console.info('[KF Auth] Firebase inicializado (modo producción)');
   } catch (e) {
     console.error('[KF Auth] No se pudieron cargar los SDK de Firebase:', e);
     firebaseAuth = null;
     firebaseDb = null;
   }

   return { firebaseAuth, firebaseDb };
 }

 /* Exportaciones estáticas (pueden ser null hasta ensureFirebase) */
 export { firebaseAuth, firebaseDb };

 /* ------------------------------------------------------------------ */
 // 4. UTILIDAD: obtener el tenant/id del proyecto desde config
 /* ------------------------------------------------------------------ */
 export function getProjectId() {
   return firebaseConfig.projectId || '';
 }
