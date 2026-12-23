import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from 'firebase/auth';
import firebaseConfig from '../firebase-applet-config.json';
import './firebase-sync';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export interface GoogleAuthResult {
  idToken: string;
  email: string;
  displayName: string;
  photoURL: string;
  uid: string;
}

declare global {
  interface Window {
    FirebaseGoogleAuth?: {
      signInWithGoogle: () => Promise<GoogleAuthResult>;
      signOut: () => Promise<void>;
    };
  }
}

window.FirebaseGoogleAuth = {
  async signInWithGoogle(): Promise<GoogleAuthResult> {
    try {
      const result = await signInWithPopup(auth, googleProvider);
      const idToken = await result.user.getIdToken();
      return {
        idToken,
        email: result.user.email || '',
        displayName: result.user.displayName || '',
        photoURL: result.user.photoURL || '',
        uid: result.user.uid
      };
    } catch (err: any) {
      const code = String(err?.code || '');
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        throw new Error('Autenticação Google cancelada pelo utilizador.');
      }
      if (code === 'auth/popup-blocked') {
        throw new Error('O navegador bloqueou a janela da Google. Permita pop-ups para este site e clique novamente.');
      }
      if (code === 'auth/unauthorized-domain') {
        throw new Error('Domínio ainda não autorizado na consola Firebase Auth.');
      }
      throw new Error(err?.message || 'Não foi possível concluir a autenticação com a Google.');
    }
  },
  async signOut(): Promise<void> {
    try {
      await signOut(auth);
    } catch (_) {
      // Ignore client signOut errors
    }
  }
};
