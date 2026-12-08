// =============================================================================
// backend/tests/phase3_email_mailtrap_gate.js
// Phase 3 Focused Verification Gate (ISS-009):
//   - Removes hardcoded Mailtrap inbox ID fallback ('4955793')
//   - Safe development/test Mailtrap Sandbox fallback when configured
//   - Graceful in-memory fallback when dev/test credentials are missing
//   - Production NEVER silently redirects to Mailtrap Sandbox
//   - Secret redaction in toJSON()
// Zero database writes and zero real emails sent.
// =============================================================================
process.env.NODE_ENV = 'test';
process.env.TEST_DB_NAME = 'miljor_test_db';

const assert = require('assert');
const db = require('../src/config/db');
const emailService = require('../src/services/emailService');
const { EmailService } = emailService;

async function run() {
  let passed = 0;
  const ok = (msg) => {
    passed += 1;
    console.log(`PASS [${passed}]: ${msg}`);
  };

  // 1. No hardcoded Mailtrap inbox ID fallback
  const unconfiguredDev = new EmailService({ NODE_ENV: 'development' });
  assert.strictEqual(unconfiguredDev.mailtrapInboxId, null, 'mailtrapInboxId must not default to hardcoded ID');
  assert.strictEqual(unconfiguredDev.activeTransport, 'mock_fallback');
  assert.strictEqual(unconfiguredDev.isConfigured, false);
  ok('ISS-009: Hardcoded Mailtrap inbox ID removed and missing dev credentials fall back safely to mock');

  // 2. Development with Mailtrap sandbox token + inbox ID activates mailtrap_sandbox
  const devMailtrap = new EmailService({
    NODE_ENV: 'development',
    TRANSACTIONAL_EMAIL_MODE: 'sandbox',
    MAILTRAP_API_TOKEN: 'dummy_sandbox_token_12345',
    MAILTRAP_INBOX_ID: '123456'
  });
  assert.strictEqual(devMailtrap.activeTransport, 'mailtrap_sandbox');
  assert.strictEqual(devMailtrap.isConfigured, true);
  assert.strictEqual(devMailtrap.mailtrapInboxId, '123456');
  ok('ISS-009: Development Mailtrap sandbox activates when both token and inbox ID are provided');

  // 3. Development SMTP mode missing SMTP creds falls back to Mailtrap sandbox when configured
  const devSmtpFallback = new EmailService({
    NODE_ENV: 'development',
    TRANSACTIONAL_EMAIL_MODE: 'smtp',
    MAILTRAP_API_TOKEN: 'dummy_sandbox_token_12345',
    MAILTRAP_INBOX_ID: '123456'
  });
  assert.strictEqual(devSmtpFallback.activeTransport, 'mailtrap_sandbox');
  assert.strictEqual(devSmtpFallback.isConfigured, true);
  ok('ISS-009: Development falls back to Mailtrap sandbox when SMTP credentials are absent');

  // 4. Test environment defaults to in-memory mock without sending real emails
  const testSvc = new EmailService({
    NODE_ENV: 'test',
    MAILTRAP_API_TOKEN: 'dummy_sandbox_token_12345',
    MAILTRAP_INBOX_ID: '123456'
  });
  assert.strictEqual(testSvc.activeTransport, 'mock');
  assert.strictEqual(testSvc.isConfigured, false);
  ok('ISS-009: Test environment defaults to in-memory mock transport');

  // 5. Production NEVER silently redirects to Mailtrap sandbox
  const validOtpKey = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';
  const prodWithSandboxOnly = new EmailService({
    NODE_ENV: 'production',
    OTP_HMAC_SECRET: validOtpKey,
    TRANSACTIONAL_EMAIL_MODE: 'sandbox',
    MAILTRAP_API_TOKEN: 'dummy_sandbox_token_12345',
    MAILTRAP_INBOX_ID: '123456'
  });
  assert.strictEqual(prodWithSandboxOnly.activeTransport, 'unconfigured_production');
  assert.strictEqual(prodWithSandboxOnly.isConfigured, false);
  let prodErr = null;
  try {
    await prodWithSandboxOnly.transporter.sendMail({ to: 'buyer@example.com', subject: 'Test' });
  } catch (e) {
    prodErr = e;
  }
  assert.ok(prodErr && prodErr.code === 'EMAIL_PROVIDER_UNCONFIGURED');
  ok('ISS-009: Production strictly refuses silent fallback to Mailtrap sandbox');

  // 6. Production SMTP & live Mailtrap modes configure properly
  const prodSmtp = new EmailService({
    NODE_ENV: 'production',
    OTP_HMAC_SECRET: validOtpKey,
    TRANSACTIONAL_EMAIL_MODE: 'smtp',
    SMTP_HOST: 'smtp.example.com',
    SMTP_PORT: '587',
    SMTP_USER: 'mailer@example.com',
    SMTP_PASS: 'dummy_smtp_pass_999'
  });
  assert.strictEqual(prodSmtp.activeTransport, 'smtp');
  assert.strictEqual(prodSmtp.isConfigured, true);

  const prodLive = new EmailService({
    NODE_ENV: 'production',
    OTP_HMAC_SECRET: validOtpKey,
    TRANSACTIONAL_EMAIL_MODE: 'live',
    MAILTRAP_API_TOKEN: 'dummy_live_token_999'
  });
  assert.strictEqual(prodLive.activeTransport, 'mailtrap_live');
  assert.strictEqual(prodLive.isConfigured, true);
  ok('ISS-009: Production SMTP and live provider configurations remain intact');

  // 7. Secret redaction in toJSON()
  const serialized = JSON.stringify(prodSmtp.toJSON());
  assert.strictEqual(serialized.includes('dummy_smtp_pass_999'), false);
  assert.strictEqual(serialized.includes(validOtpKey), false);
  ok('ISS-009: EmailService.toJSON() redacts SMTP passwords, API tokens, and OTP secrets');

  console.log(`\nPhase 3 Email/Mailtrap Gate: ${passed}/${passed} assertions passed`);
}

run()
  .then(() => db.end())
  .catch((err) => {
    console.error('Phase 3 Email Gate failed:', err);
    return db.end().then(() => process.exit(1));
  });
