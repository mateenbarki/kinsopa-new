import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  type ReactNode,
} from 'react';
import { ClerkProvider, useAuth, useUser } from '@clerk/react';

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
}

const UNCONFIGURED: AuthState = {
  configured: false,
  isLoaded: true,
  isSignedIn: false,
  user: null,
  getToken: async () => null,
  signOut: async () => {},
};

const AuthContext = createContext<AuthState>(UNCONFIGURED);

const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY as string | undefined;

export function useAuthState(): AuthState {
  return useContext(AuthContext);
}

export function useAuthConfigured(): boolean {
  return useContext(AuthContext).configured;
}

function ClerkBridge({ children }: { children: ReactNode }) {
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
    }),
    [isLoaded, isSignedIn, user, readToken, signOut],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  if (!publishableKey) {
    console.warn('[admin] VITE_CLERK_PUBLISHABLE_KEY is not set, so sign-in is closed.');
    return <AuthContext.Provider value={UNCONFIGURED}>{children}</AuthContext.Provider>;
  }

  return (
    <ClerkProvider
      publishableKey={publishableKey}
      afterSignOutUrl="/"
      signInFallbackRedirectUrl="/app/home"
      signUpFallbackRedirectUrl="/choose-plan"
    >
      <ClerkBridge>{children}</ClerkBridge>
    </ClerkProvider>
  );
}
