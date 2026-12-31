import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

/** The way back to the landing page from the standalone pages (pricing, sign-in, sign-up). */
export function BackHomeLink({ className = '' }: { className?: string }) {
  return (
    <Link
      to="/"
      className={`inline-flex items-center gap-2 rounded-full py-1 pr-2 text-[15px] font-medium text-ink transition-colors hover:text-rose ${className}`}
    >
      <ArrowLeft className="size-[18px]" aria-hidden="true" />
      Home
    </Link>
  );
}
