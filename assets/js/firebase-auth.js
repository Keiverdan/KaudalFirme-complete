
import { initializeApp } from
  "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";

import {
  getAuth,
  signInWithEmailAndPassword,
  onAuthStateChanged,
  signOut
} from
  "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyDC3gCyNz3SbNgSxn9o7Hu06sLU1mgcUHg",
  authDomain: "kaudal-database.firebaseapp.com",
  projectId: "kaudal-database",
  storageBucket: "kaudal-database.firebasestorage.app",
  messagingSenderId: "535978678001",
  appId: "1:535978678001:web:d15a462b221abbb0517b50"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);

export const FirebaseAuth = {
  async login(email, password) {
    const result = await signInWithEmailAndPassword(
      auth,
      email.trim(),
      password
    );

    return {
      uid: result.user.uid,
      email: result.user.email,
      displayName: result.user.displayName,
      token: await result.user.getIdToken()
    };
  },

  onChange(callback) {
    return onAuthStateChanged(auth, callback);
  },

  async getToken() {
    const user = auth.currentUser;
    if (!user) throw new Error("No hay una sesión activa.");

    return user.getIdToken();
  },

  async logout() {
    await signOut(auth);
  },

  currentUser() {
    return auth.currentUser;
  }
};
