import { Link } from 'react-router-dom';
import { LegalLayout, LegalSection } from './LegalLayout';
import { useAuthState } from '../../lib/auth';

export function DataDeletionPage() {
  const { isSignedIn } = useAuthState();

  return (
    <LegalLayout title="Data deletion" updated="2 January 2027">
      <p>
        This page explains exactly what Kinsopa stores, what it never stores, and how to remove it. It
        also covers the deletion callbacks social platforms use to notify us that you removed our app.
      </p>

      <LegalSection title="Delete it yourself, now">
        <ul className="list-disc space-y-2 pl-5">
          <li>
            <strong className="font-medium text-ink">One post</strong> — open Posts, choose the draft and
            delete it. Its per-platform versions go with it, and so do its uploaded files unless
            another post uses them.
          </li>
          <li>
            <strong className="font-medium text-ink">A connection</strong> — open Connections and
            disconnect the account. The stored tokens are deleted immediately; revoke access on the
            platform as well if you want the platform's own record cleared.
          </li>
          <li>
            <strong className="font-medium text-ink">A whole workspace</strong> — Settings → Workspace →
            Delete workspace. This removes its posts, connections, encrypted tokens, invitations and
            memberships, and queues its stored media files for deletion.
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

      <LegalSection title="Your media files">
        <ul className="list-disc space-y-2 pl-5">
          <li>
            Files you select stay in your browser until you click Post or Schedule. To remove the files
            of a draft, delete the draft in the browser you saved it in, or clear that browser’s data.
          </li>
          <li>
            After you click Post or Schedule, the final files are in private temporary storage. They stay
            there while a scheduled post waits for its time and while publishing, platform processing or
            retries still need them.
          </li>
          <li>
            If publishing fails, the files are kept for about 7 days after the failure so you can try
            again.
          </li>
          <li>
            Once no post needs a file, it becomes eligible for automatic deletion. Deletion is not
            instant: retries or the cleanup process can delay it. To have it done sooner, write to us
            using the address below.
          </li>
        </ul>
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
