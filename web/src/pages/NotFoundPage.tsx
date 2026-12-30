import { Logo } from '../components/Logo';
import { ButtonLink } from '../components/ui/Button';

export function NotFoundPage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-canvas px-5 text-center">
      <Logo to="/" />
      <h1 className="font-heading text-2xl font-semibold text-ink">Page not found</h1>
      <p className="text-sm text-muted">There is nothing at this address.</p>
      <ButtonLink to="/">Back to Kinsopa</ButtonLink>
    </main>
  );
}
