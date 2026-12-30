import { useSearchParams } from 'react-router-dom';

/** Where to go after signing in. Only same-site paths are accepted. */
export function useReturnPath(fallback: string): string {
  const [params] = useSearchParams();
  const target = params.get('redirect_url');
  return target && target.startsWith('/') && !target.startsWith('//') ? target : fallback;
}
