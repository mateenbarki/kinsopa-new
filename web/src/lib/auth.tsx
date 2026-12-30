import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { ClerkProvider, useAuth, useUser } from '@clerk/react';
import { apiRequest } from './api';

export interface AuthUser {
  name: string | null;
  email: string;
  imageUrl: string | null;
}

export interface AuthState {
  /** False when VITE_CLERK_PUBLISHABLE_KEY is missing: sign-in is not available yet. */
  configured: boolean;
  isLoaded: boolean;
  isSignedIn: boolean;
  user: AuthUser | null;
  getToken: () => Promise<string | null>;
  signOut: () => Promise<void>;
  /** Development only: the API answers 404 in production. */
  signInDemo: () => Promise<void>;
}

/** The demo session lives in this tab only, and ends when the tab closes. */
const DEMO_TOKEN_KEY = 'kinsopa.demoToken';
const DEMO_USER: AuthUser = { name: 'Demo account', email: 'demo@kinsopa.test', imageUrl: null };

function readDemoToken(): string | null {
  try {
    return window.sessionStorage.getItem(DEMO_TOKEN_KEY);
  } catch {
    return null;
  }
}

function storeDemoToken(token: string | null): void {
  try {
    if (token) window.sessionStorage.setItem(DEMO_TOKEN_KEY, token);
    else window.sessionStorage.removeItem(DEMO_TOKEN_KEY);
  } catch {
    // Without storage the session still works, it just doesn't survive a reload.
  }
}

const UNCONFIGURED: AuthState = {
  configured: false,
  isLoaded: true,
  isSignedIn: false,
  user: null,
  getToken: async () => null,
  signOut: async () => {},
  signInDemo: async () => {
    throw new Error('Sign-in is not available.');
  },
};

const AuthContext = createContext<AuthState>(UNCONFIGURED);

const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined;

export function useAuthState(): AuthState {
  return useContext(AuthContext);
}

export function useAuthConfigured(): boolean {
  return useContext(AuthContext).configured;
}

function ClerkBridge({ children, signInDemo }: { children: ReactNode; signInDemo: () => Promise<void> }) {
  const { isLoaded, isSignedIn, getToken, signOut } = useAuth();
  const { user } = useUser();

  const readToken = useCallback(async () => {
    try {
      return await getToken();
    } catch {
      return null;
    }
  }, [getToken]);

  const value = useMemo<AuthState>(
    () => ({
      configured: true,
      isLoaded,
      isSignedIn: Boolean(isSignedIn),
      user: user
        ? {
            name: user.fullName ?? user.username ?? null,
            email: user.primaryEmailAddress?.emailAddress ?? '',
            imageUrl: user.imageUrl ?? null,
          }
        : null,
      getToken: readToken,
      signOut: async () => {
        await signOut();
      },
      signInDemo,
    }),
    [isLoaded, isSignedIn, user, readToken, signOut, signInDemo],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [demoToken, setDemoToken] = useState<string | null>(readDemoToken);

  const signInDemo = useCallback(async () => {
    const result = await apiRequest<{ token: string }>('/v1/demo/session', { method: 'POST' });
    storeDemoToken(result.token);
    setDemoToken(result.token);
  }, []);

  const signOutDemo = useCallback(async () => {
    storeDemoToken(null);
    setDemoToken(null);
  }, []);

  // A demo session replaces Clerk entirely; nothing else in the app changes.
  const demoValue = useMemo<AuthState | null>(
    () =>
      demoToken
        ? {
            configured: true,
            isLoaded: true,
            isSignedIn: true,
            user: DEMO_USER,
            getToken: async () => demoToken,
            signOut: signOutDemo,
            signInDemo,
          }
        : null,
    [demoToken, signOutDemo, signInDemo],
  );

  const closedValue = useMemo<AuthState>(
    () => ({
      configured: false,
      isLoaded: true,
      isSignedIn: false,
      user: null,
      getToken: async () => null,
      signOut: async () => {},
      signInDemo,
    }),
    [signInDemo],
  );

  if (demoValue) {
    return <AuthContext.Provider value={demoValue}>{children}</AuthContext.Provider>;
  }

  if (!publishableKey) {
    console.warn('[admin] VITE_CLERK_PUBLISHABLE_KEY is not set, so sign-in is closed.');
    return <AuthContext.Provider value={closedValue}>{children}</AuthContext.Provider>;
  }

  return (
    <ClerkProvider
      publishableKey={publishableKey}
      afterSignOutUrl="/"
      signInFallbackRedirectUrl="/app/home"
      signUpFallbackRedirectUrl="/choose-plan"
    >
      <ClerkBridge signInDemo={signInDemo}>{children}</ClerkBridge>
    </ClerkProvider>
  );
}
