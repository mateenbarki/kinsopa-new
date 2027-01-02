import { LegalLayout, LegalSection } from './LegalLayout';

export function PrivacyPage() {
  return (
    <LegalLayout title="Privacy policy" updated="2 January 2027">
      <p>
        Kinsopa is a publishing bridge. We hold the text and settings of your posts, the metadata of
        the accounts you connect, and the status of each publish. Your media is stored only for
        publishing, not as a library.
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

      <LegalSection title="Your media">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>
            <strong className="font-medium text-ink">Before you post</strong>: files you select stay in
            your browser. If a platform needs another format, your own device converts the file.
            Drafts keep newly added files in the browser they were saved in, and we only receive their
            names.
          </li>
          <li>
            <strong className="font-medium text-ink">When you click Post or Schedule</strong>: the final
            files are uploaded to private temporary storage at Cloudflare R2. The platforms you
            selected receive them from there, through links that expire or as a direct upload.
          </li>
          <li>
            <strong className="font-medium text-ink">While a post needs them</strong>: the files stay
            stored. A scheduled post keeps its files until it has been published, however far away its
            date is. They also stay while a platform is still fetching or processing them, and while a
            publish is being retried.
          </li>
          <li>
            <strong className="font-medium text-ink">If publishing fails</strong>: the files are kept for
            about 7 days after the failure so you can try again.
          </li>
          <li>
            <strong className="font-medium text-ink">Afterwards</strong>: once no post needs a file any
            more, it becomes eligible for automatic deletion. That is not instant: it can be delayed by
            retries, or until our cleanup process has run.
          </li>
        </ul>
      </LegalSection>

      <LegalSection title="Cookies and storage">
        <p>
          We set only what the product needs to work: the Clerk session cookie that keeps you signed
          in, and browser storage for the workspace you last had open, your composer choices, the
          files of your drafts and temporary files while your device converts a video. We do not run
          advertising or analytics trackers.
        </p>
      </LegalSection>

      <LegalSection title="Who we share data with">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Clerk — authentication and session management.</li>
          <li>The social platforms you connect, when you publish or refresh a connection.</li>
          <li>Polar — payments and subscriptions.</li>
          <li>Cloudflare — temporary storage of the media you publish.</li>
          <li>Our hosting providers, which process data on our instructions.</li>
        </ul>
        <p>We do not sell personal data.</p>
      </LegalSection>

      <LegalSection title="Retention and deletion">
        <p>
          Post text and connection metadata stay until you delete them, delete the workspace, or delete
          your account. Deleting a workspace removes its posts, connections, encrypted tokens and
          memberships. Deleting your account removes your workspaces you own and your memberships.
          Published media follows its own rules, described under “Your media” above.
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
