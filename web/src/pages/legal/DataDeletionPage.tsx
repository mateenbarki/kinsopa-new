import { Link } from 'react-router-dom';
import { LegalLayout, LegalSection } from './LegalLayout';
import { useAuthState } from '../../lib/auth';

export function DataDeletionPage() {
  const { isSignedIn } = useAuthState();

  return (
    <LegalLayout title="Data deletion" updated="30 December 2026">
      <p>
        This page explains exactly what Kinsopa stores, what it never stores, and how to remove it. It
        also covers the deletion callbacks social platforms use to notify us that you removed our app.
      </p>

      <LegalSection title="Delete it yourself, now">
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <strong className="font-medium text-ink">One post</strong> — open Posts, choose the draft and
            delete it. Its per-platform versions go with it.
          </li>
          <li>
            <strong className="font-medium text-ink">A connection</strong> — open Connections and
            disconnect the account. The stored tokens are deleted immediately; revoke access on the
            platform as well if you want the platform's own record cleared.
          </li>
          <li>
            <strong className="font-medium text-ink">A whole workspace</strong> — Settings → Workspace →
            Delete workspace. This removes its posts, connections, encrypted tokens, invitations and
            memberships.
          </li>
          <li>
            <strong className="font-medium text-ink">Your account</strong> — Settings → Delete account
            and data. This deletes your sign-in account and every workspace you own.
          </li>
        </ul>
        <p>
          <Link
            to={isSignedIn ? '/app/settings/danger' : '/sign-in'}
            className="font-medium text-deep-pink underline transition-colors hover:text-rose-hover"
          >
            {isSignedIn ? 'Go to account deletion →' : 'Sign in to delete your data →'}
          </Link>
        </p>
      </LegalSection>

      <LegalSection title="Media is already gone">
        <p>
          A file you upload exists on temporary disk only while
          it is being delivered to the platforms you selected, then it is deleted. Anything left over is
          removed after two hours, and a startup sweep clears orphans left by a restart.
        </p>
      </LegalSection>

      <LegalSection title="What deletion does not reach">
        <p>
          Posts already published live on the social platforms. Deleting your Kinsopa data does not
          delete them — remove them on the platform itself. Kinsopa only offers deleting a live post
          when the platform supports it.
        </p>
      </LegalSection>

      <LegalSection title="Ask us to delete data for you">
        <p>
          Email{' '}
          <a className="text-deep-pink underline transition-colors hover:text-rose-hover" href="mailto:privacy@kinsopa.com">
            privacy@kinsopa.com
          </a>{' '}
          from the address on your account, with the subject “Delete my data”. We verify the request and
          complete it within 30 days, then confirm by reply. We keep the minimum records the law
          requires (for example, invoices for a paid plan).
        </p>
      </LegalSection>

      <LegalSection title="Platform deletion callbacks">
        <p>
          When you remove Kinsopa from a platform, the platform can send us a signed data-deletion
          request. We verify the signature, find the connection by the platform's user id, and delete
          the account, its encrypted tokens and any pending jobs for it. We answer with a confirmation
          code so the platform can show you the request was handled.
        </p>
      </LegalSection>

      <LegalSection title="Contact">
        <p>
          <a className="text-deep-pink underline transition-colors hover:text-rose-hover" href="mailto:privacy@kinsopa.com">
            privacy@kinsopa.com
          </a>
        </p>
      </LegalSection>
    </LegalLayout>
  );
}
