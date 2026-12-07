import { initializeApp, getApps } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  GoogleAuthProvider,
  onAuthStateChanged,
  User,
  signOut
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

// Ensure single Firebase App instance
const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApps()[0];
const auth = getAuth(app);

export const SCOPES = ['https://www.googleapis.com/auth/spreadsheets'];

const provider = new GoogleAuthProvider();
SCOPES.forEach((scope) => {
  provider.addScope(scope);
});
provider.setCustomParameters({
  prompt: 'select_account'
});

// Flag to indicate if we are in the middle of a sign-in flow.
let isSigningIn = false;
// Cache the access token in memory ONLY (never localStorage/sessionStorage).
let cachedAccessToken: string | null = null;
let cachedUser: User | null = null;

export const isInIframe = (): boolean => {
  try {
    return typeof window !== 'undefined' && window.self !== window.top;
  } catch {
    return true;
  }
};

export const isInAppBrowser = (): boolean => {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /Line\/|FBAN|FBAV|Instagram|Twitter|MicroMessenger|TikTok|Snapchat|; wv\)/i.test(ua);
};

// Initialize auth state listener. Call this on app load.
export const initAuth = (
  onAuthSuccess?: (user: User, token: string) => void,
  onAuthFailure?: () => void
) => {
  return onAuthStateChanged(auth, async (user: User | null) => {
    cachedUser = user;
    if (user) {
      if (cachedAccessToken) {
        if (onAuthSuccess) onAuthSuccess(user, cachedAccessToken);
      } else if (!isSigningIn) {
        cachedAccessToken = null;
        if (onAuthFailure) onAuthFailure();
      }
    } else {
      cachedAccessToken = null;
      if (onAuthFailure) onAuthFailure();
    }
  });
};

// Check redirect result on page load (for mobile/redirect login flow)
export const checkRedirectSignIn = async (): Promise<{ user: User; accessToken: string } | null> => {
  try {
    isSigningIn = true;
    const result = await getRedirectResult(auth);
    if (!result) return null;
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      return null;
    }
    cachedAccessToken = credential.accessToken;
    cachedUser = result.user;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (error) {
    console.warn('Redirect sign-in check error:', error);
    throw error;
  } finally {
    isSigningIn = false;
    try {
      sessionStorage.removeItem('tsumeShogiAuthRedirectPending');
    } catch {}
  }
};

// Must be called from a button click or user interaction
export const googleSignIn = async (): Promise<{ user: User; accessToken: string } | null> => {
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Googleアカウントからのアクセストークンの取得に失敗しました。');
    }

    cachedAccessToken = credential.accessToken;
    cachedUser = result.user;
    return { user: result.user, accessToken: cachedAccessToken };
  } catch (error: any) {
    console.error('Google Sign in error:', error);
    const code = error?.code || '';
    // On mobile / standalone browsers where popup is blocked or unsupported, fall back to redirect flow
    if (
      !isInIframe() &&
      (code === 'auth/popup-blocked' || code === 'auth/operation-not-supported-in-this-environment')
    ) {
      await googleSignInWithRedirect();
      return null;
    }
    throw error;
  } finally {
    isSigningIn = false;
  }
};

export const googleSignInWithRedirect = async (): Promise<void> => {
  if (isInIframe()) {
    throw new Error('プレビュー枠（iframe）内では画面遷移ログインが使えません。別タブで開くかポップアップを許可してください。');
  }
  try {
    isSigningIn = true;
    try {
      sessionStorage.setItem('tsumeShogiAuthRedirectPending', '1');
    } catch {}
    await signInWithRedirect(auth, provider);
  } catch (error) {
    isSigningIn = false;
    try {
      sessionStorage.removeItem('tsumeShogiAuthRedirectPending');
    } catch {}
    throw error;
  }
};

// Load Google Identity Services script lazily for direct OAuth fallback (bypasses firebaseapp.com cross-origin storage issues)
let gisLoadPromise: Promise<void> | null = null;
const loadGisScript = (): Promise<void> => {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if ((window as any).google?.accounts?.oauth2) return Promise.resolve();
  if (gisLoadPromise) return gisLoadPromise;

  gisLoadPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector('script[src="https://accounts.google.com/gsi/client"]');
    if (existing) {
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error('GIS script failed to load')), { once: true });
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisLoadPromise = null;
      reject(new Error('Google認証スクリプトの読み込みに失敗しました。'));
    };
    document.head.appendChild(script);
  });
  return gisLoadPromise;
};

export const googleSignInWithGIS = async (): Promise<{ accessToken: string }> => {
  const clientId = (firebaseConfig as any).oAuthClientId;
  if (!clientId) {
    throw new Error('OAuthクライアントIDが設定されていません。');
  }
  await loadGisScript();
  const oauth2 = (window as any).google?.accounts?.oauth2;
  if (!oauth2?.initTokenClient) {
    throw new Error('Google Identity Servicesが利用できません。');
  }

  return await new Promise<{ accessToken: string }>((resolve, reject) => {
    try {
      const tokenClient = oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPES.join(' '),
        callback: (resp: any) => {
          if (resp?.error) {
            reject(new Error(resp.error_description || resp.error || 'Google認証がキャンセルまたは拒否されました。'));
            return;
          }
          if (!resp?.access_token) {
            reject(new Error('アクセストークンを取得できませんでした。'));
            return;
          }
          cachedAccessToken = resp.access_token;
          resolve({ accessToken: resp.access_token });
        },
        error_callback: (err: any) => {
          reject(new Error(err?.message || err?.type || 'ポップアップを開けませんでした。'));
        }
      });
      tokenClient.requestAccessToken({ prompt: 'select_account' });
    } catch (e: any) {
      reject(e);
    }
  });
};

export const formatGoogleAuthError = (error: any): string => {
  const code = error?.code || '';
  const msg = error?.message || '';
  if (code === 'auth/popup-blocked') {
    return 'ブラウザでポップアップがブロックされました。ポップアップを許可するか、下の「画面遷移でログイン」をお試しください。';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'ログイン画面が閉じられました（スマホのブラウザ制限で閉じる場合は、下の「画面遷移でログイン」または「別方式でログイン」をお試しください）。';
  }
  if (code === 'auth/unauthorized-domain') {
    return `このURL（${typeof window !== 'undefined' ? window.location.hostname : ''}）はFirebaseの承認済みドメインに未登録の可能性があります。下の「Google OAuthで直接ログイン（別方式）」をお試しください。`;
  }
  if (code === 'auth/operation-not-supported-in-this-environment') {
    return 'このブラウザ環境ではポップアップログインが利用できません。下の「画面遷移でログイン」をお試しください。';
  }
  if (code === 'auth/network-request-failed') {
    return 'ネットワークエラーによりログインできませんでした。通信環境をご確認ください。';
  }
  return msg ? `ログインに失敗しました: ${msg}${code ? ` (${code})` : ''}` : 'ログインに失敗しました。';
};

export const getAccessToken = async (): Promise<string | null> => {
  return cachedAccessToken;
};

export const getCurrentUser = (): User | null => {
  return cachedUser || auth.currentUser;
};

export const logout = async () => {
  const tokenToRevoke = cachedAccessToken;
  try {
    await signOut(auth);
  } catch {}
  if (tokenToRevoke && typeof window !== 'undefined' && (window as any).google?.accounts?.oauth2?.revoke) {
    try {
      (window as any).google.accounts.oauth2.revoke(tokenToRevoke, () => {});
    } catch {}
  }
  cachedAccessToken = null;
  cachedUser = null;
};
