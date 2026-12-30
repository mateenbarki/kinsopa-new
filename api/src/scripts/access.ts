/**
 * Admin only (needs server access): complimentary access for testers and
 * platform reviewers. The person must have signed up first.
 *   pnpm --filter @kinsopa/api complimentary grant someone@example.com
 *   pnpm --filter @kinsopa/api complimentary revoke someone@example.com
 */
import { closeDatabase } from '../db/client.js';
import { recordAudit } from '../services/audit.js';
import { setComplimentaryAccess } from '../services/subscriptions.js';

const [action, email] = process.argv.slice(2);

if ((action !== 'grant' && action !== 'revoke') || !email) {
  console.error('Usage: complimentary <grant|revoke> <email>');
  process.exitCode = 1;
} else {
  const count = await setComplimentaryAccess(email.toLowerCase(), action === 'grant');
  if (count === 0) {
    console.error('No account uses that email. Ask them to sign up first.');
    process.exitCode = 1;
  } else {
    await recordAudit({ action: `access.${action}`, targetType: 'user', metadata: { email } });
    console.log(`Complimentary access ${action === 'grant' ? 'granted' : 'revoked'}.`);
  }
}
await closeDatabase();
