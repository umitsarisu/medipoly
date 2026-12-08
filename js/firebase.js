import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getDatabase, ref, set, get, update, push, onValue, off, runTransaction, onDisconnect, query, limitToLast } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyDVLZeCErfESIVMZiQqL3Fjt_kLGf8uv-I",
  authDomain: "medipoly.firebaseapp.com",
  databaseURL: "https://medipoly-default-rtdb.firebaseio.com",
  projectId: "medipoly",
  storageBucket: "medipoly.firebasestorage.app",
  messagingSenderId: "1003752598296",
  appId: "1:1003752598296:web:8de2708045c2408cef8c6d"
};

const app = initializeApp(firebaseConfig);
export const db = getDatabase(app);
export const auth = getAuth(app);

export { ref, set, get, update, push, onValue, off, runTransaction, onDisconnect, query, limitToLast };

let currentUid = localStorage.getItem("medipoly_uid") || ("u_" + Math.random().toString(36).slice(2, 9));
localStorage.setItem("medipoly_uid", currentUid);

let authReadyPromise = null;

export function ensureAuth() {
  if (auth.currentUser) {
    currentUid = auth.currentUser.uid;
    localStorage.setItem("medipoly_uid", currentUid);
    return Promise.resolve(currentUid);
  }
  if (!authReadyPromise) {
    authReadyPromise = new Promise((resolve) => {
      const unsub = onAuthStateChanged(auth, (user) => {
        if (user && user.uid) {
          currentUid = user.uid;
          localStorage.setItem("medipoly_uid", currentUid);
          unsub();
          resolve(currentUid);
        }
      });
      signInAnonymously(auth).catch(() => {
        // Anonim giriş Firebase konsolunda kapalıysa fallback UID ile devam et
        resolve(currentUid);
      });
    });
  }
  return authReadyPromise;
}

ensureAuth();

export function getMyId() {
  return auth.currentUser?.uid || currentUid;
}

let serverOffset = 0;
onValue(ref(db, ".info/serverTimeOffset"), (s) => {
  serverOffset = s.val() || 0;
});

export function nowMs() {
  return Date.now() + serverOffset;
}
