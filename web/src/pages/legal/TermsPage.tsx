import { LegalLayout, LegalSection } from './LegalLayout';

export function TermsPage() {
  return (
    <LegalLayout title="Terms of service" updated="30 December 2026">
      <p>
        These terms cover your use of Kinsopa at kinsopa.com and api.kinsopa.com. By creating an
        account you agree to them.
      </p>

      <LegalSection title="Your account">
        <p>
          You must be old enough to hold a social account in your jurisdiction and able to enter a
          contract. You are responsible for what is published through the accounts you connect, and for
          keeping access to your own email and Clerk sign-in secure.
        </p>
      </LegalSection>

      <LegalSection title="Connecting accounts">
        <p>
          Kinsopa connects to platforms only through their official authorization flows. You must own
          or be authorized to manage every account you connect. We never ask for a social account
          password. Disconnecting an account removes our stored tokens; you can also revoke access from
          the platform itself at any time.
        </p>
      </LegalSection>

      <LegalSection title="Your content">
        <p>
          You keep all rights to the content you publish. You grant us the limited permission needed to
          transmit it to the platforms you selected and to store the text and settings that make up your
          post. We do not add watermarks or promotional text to your content, and we do not use it for
          advertising.
        </p>
      </LegalSection>

      <LegalSection title="Acceptable use">
        <ul className="list-disc space-y-1.5 pl-5">
          <li>Do not publish unlawful, hateful, harassing or deceptive content.</li>
          <li>Do not attempt to access another workspace, bypass authentication or probe our systems.</li>
          <li>Do not use Kinsopa to spam, or to evade a platform's rate limits or review process.</li>
          <li>Do not resell access without a written agreement.</li>
        </ul>
      </LegalSection>

      <LegalSection title="Platforms and availability">
        <p>
          Publishing depends on third-party APIs, their review processes and their limits. A platform
          that is not configured on your deployment shows “Not available yet” with the reason, and
          cannot be published to. We do not guarantee that any platform will accept a post, and a
          platform may change its rules at any time.
        </p>
      </LegalSection>

      <LegalSection title="Plans and payment">
        <p>
          Plan limits (workspaces, people, connected accounts and publishes per month) are enforced by
          the service. Paid plans are billed through Polar, monthly or yearly, and renew automatically
          until cancelled. Yearly billing is charged as ten months. Cancelling keeps your access until
          the end of the paid period; after that the workspace moves to the Free plan limits.
        </p>
        <p>
          Nothing in a paid plan includes scheduling, analytics or AI features — those are not built.
        </p>
      </LegalSection>

      <LegalSection title="Suspension and termination">
        <p>
          You can delete your account at any time from Settings. We may suspend an account that breaks
          these terms or puts other users or the service at risk, and will tell you why when we can.
        </p>
      </LegalSection>

      <LegalSection title="Liability">
        <p>
          Kinsopa is provided “as is”. To the extent the law allows, we are not liable for indirect or
          consequential losses, or for a platform rejecting, limiting or removing a post. Our total
          liability is limited to what you paid us in the previous twelve months.
        </p>
      </LegalSection>

      <LegalSection title="Changes and contact">
        <p>
          We will post any material change to these terms on this page with a new date. Questions:{' '}
          <a className="text-deep-green underline" href="mailto:hello@kinsopa.com">
            hello@kinsopa.com
          </a>
          .
        </p>
      </LegalSection>
    </LegalLayout>
  );
}
