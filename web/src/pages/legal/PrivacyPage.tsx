import { LegalLayout, LegalSection } from './LegalLayout';

export function PrivacyPage() {
  return (
    <LegalLayout title="Privacy policy" updated="30 December 2026">
      <p>
        Kinsopa is a publishing bridge. We hold the text and settings of your posts, the metadata of
        the accounts you connect, and the status of each publish. We do not keep your media.
      </p>

      <LegalSection title="What we collect">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong className="font-medium text-ink">Account details</strong> from Clerk: your email
            address, name and avatar. Clerk handles passwords and sessions; we never see them.
          </li>
          <li>
            <strong className="font-medium text-ink">Workspace data</strong>: workspace names, who
            belongs to them, their roles and invitations.
          </li>
          <li>
            <strong className="font-medium text-ink">Post content</strong>: the text, hashtags, link
            and alt text you write, plus the per-platform settings you choose.
          </li>
          <li>
            <strong className="font-medium text-ink">Connection data</strong>: the platform, the
            account name and id, granted scopes, token expiry and status. Access and refresh tokens are
            encrypted with AES-256-GCM before they touch the database.
          </li>
          <li>
            <strong className="font-medium text-ink">Usage records</strong> so plan limits can be
            enforced, and an audit log of workspace actions (who did what, and when).
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="What we never keep">
        <p>
          Media files you upload are written to temporary disk, streamed or handed to the platforms as
          expiring signed URLs, and deleted as soon as every target has finished. A hard expiry removes
          anything left after two hours, and a startup sweep removes orphans from a restart. We don’t keep a
          copy.
        </p>
      </LegalSection>

      <LegalSection title="Cookies and storage">
        <p>
          We set only what the product needs to work: the Clerk session cookie that keeps you signed
          in, and a local storage entry remembering which workspace you last had open. We do not run
          advertising or analytics trackers.
        </p>
      </LegalSection>

      <LegalSection title="Who we share data with">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Clerk — authentication and session management.</li>
          <li>The social platforms you connect, when you publish or refresh a connection.</li>
          <li>Polar — payments and subscriptions.</li>
          <li>Our hosting providers, which process data on our instructions.</li>
        </ul>
        <p>We do not sell personal data.</p>
      </LegalSection>

      <LegalSection title="Retention and deletion">
        <p>
          Post text and connection metadata stay until you delete them, delete the workspace, or delete
          your account. Deleting a workspace removes its posts, connections, encrypted tokens and
          memberships. Deleting your account removes your workspaces you own and your memberships.
          Temporary media is removed automatically and never survives two hours.
        </p>
        <p>
          See <a className="text-deep-pink underline transition-colors hover:text-rose-hover" href="/data-deletion">data deletion</a> for the
          exact steps, including how to ask us to delete data on your behalf.
        </p>
      </LegalSection>

      <LegalSection title="Security">
        <p>
          Social tokens are encrypted at rest, never returned by the API, and never written to logs.
          Every API request verifies a Clerk session token, and every workspace query is checked
          server-side against your membership and role.
        </p>
      </LegalSection>

      <LegalSection title="Your rights">
        <p>
          You can access, correct, export or delete your data from Settings. For anything else, email{' '}
          <a className="text-deep-pink underline transition-colors hover:text-rose-hover" href="mailto:privacy@kinsopa.com">
            privacy@kinsopa.com
          </a>
          . If you are in the EEA or UK, you also have the right to complain to your local supervisory
          authority.
        </p>
      </LegalSection>

      <LegalSection title="Contact">
        <p>
          Kinsopa ·{' '}
          <a className="text-deep-pink underline transition-colors hover:text-rose-hover" href="mailto:privacy@kinsopa.com">
            privacy@kinsopa.com
          </a>
        </p>
      </LegalSection>
    </LegalLayout>
  );
}
