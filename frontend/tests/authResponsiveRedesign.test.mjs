import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const srcDir = path.resolve(__dirname, '../src');

function read(rel) {
  return fs.readFileSync(path.join(srcDir, rel), 'utf8');
}

test('Login, Register, and Forgot Password share AuthPageShell for mobile background-hero layout', () => {
  for (const rel of [
    'pages/LoginPage.jsx',
    'pages/RegisterPage.jsx',
    'pages/ForgotPasswordPage.jsx',
  ]) {
    const src = read(rel);
    assert.ok(src.includes('AuthPageShell'), `${rel} must use AuthPageShell`);
  }
});

test('Mobile auth uses cohesive procurement images (not old Sign In studio image) while desktop AuthHeroPanel is unchanged', () => {
  const heroSrc = read('components/auth/AuthHeroPanel.jsx');
  assert.ok(heroSrc.includes('miljor-flour-milling-hero.jpg'), 'Mobile Sign In must use cohesive burlap/wheat procurement image');
  assert.ok(heroSrc.includes('miljor-sugar-sweeteners-hero.jpg'), 'Mobile Forgot Password must use cohesive burlap/brass-scoop image');
  assert.ok(heroSrc.includes('miljor-chana-dal-premium.webp'), 'Mobile Verify Email must use cohesive procurement image');
  assert.ok(heroSrc.includes('premium_rice_sack.jpg'), 'Mobile Register must preserve premium_rice_sack.jpg');
  // Desktop AuthHeroPanel still imports original signInHeroDark / signInHeroLight
  assert.ok(heroSrc.includes('miljor-rice-hero-dark.png'), 'Desktop dark Sign In image preserved');
  assert.ok(heroSrc.includes('miljor-rice-hero-light.png'), 'Desktop light Sign In image preserved');
});

test('AuthPageShell places mobile background image on OUTER page wrapper without overlays, masks, filters or blend modes', () => {
  const shellSrc = read('components/auth/AuthPageShell.jsx');
  const outerBgIdx = shellSrc.indexOf('lg:hidden absolute inset-0 z-0');
  const cardIdx = shellSrc.indexOf('auth-box-enhanced');
  assert.ok(outerBgIdx > -1 && cardIdx > -1 && outerBgIdx < cardIdx, 'Mobile background layer must be placed on outer page before .auth-box-enhanced card');
  assert.equal(shellSrc.lastIndexOf('lg:hidden absolute inset-0 z-0'), outerBgIdx, 'There must be only ONE outer mobile background layer, never inside cards');
  assert.equal(shellSrc.includes('mixBlendMode'), false, 'No blend mode altering original var(--bg-auth) color');
  assert.equal(shellSrc.includes('maskImage'), false, 'No gradient mask on outer mobile background');
  assert.equal(shellSrc.includes('linear-gradient'), false, 'No gradient overlay altering original var(--bg-auth) color');
  assert.ok(shellSrc.includes('hidden lg:flex lg:col-span-5'), 'Desktop AuthHeroPanel must remain hidden on mobile/tablet');
});

test('VerifyEmailPage places mobile background image on OUTER page wrapper without overlays, masks, filters or blend modes', () => {
  const verifySrc = read('pages/VerifyEmailPage.jsx');
  const outerBgIdx = verifySrc.indexOf('lg:hidden absolute inset-0 z-0');
  const cardIdx = verifySrc.indexOf('auth-box-enhanced');
  assert.ok(outerBgIdx > -1 && cardIdx > -1 && outerBgIdx < cardIdx, 'VerifyEmailPage mobile background layer must be on outer page before card');
  assert.equal(verifySrc.includes('mixBlendMode'), false, 'No blend mode altering original var(--bg-auth) color');
  assert.equal(verifySrc.includes('maskImage'), false, 'No gradient mask on outer mobile background');
  assert.equal(verifySrc.includes('linear-gradient'), false, 'No gradient overlay altering original var(--bg-auth) color');
});

test('PasswordStrengthIndicator keeps all 4 password requirements on one horizontal line on mobile', () => {
  const pwSrc = read('components/auth/PasswordStrengthIndicator.jsx');
  assert.ok(pwSrc.includes('flex-nowrap lg:flex-wrap'), 'Password requirements row must use flex-nowrap on mobile');
  assert.ok(pwSrc.includes('8+ characters'));
  assert.ok(pwSrc.includes('Contains letters'));
  assert.ok(pwSrc.includes('Contains numbers'));
  assert.ok(pwSrc.includes('Passwords match'));
});

test('LandingPage uses MilJor Logo as mobile menu trigger and removes 3-line Menu hamburger button', () => {
  const landingSrc = read('pages/LandingPage.jsx');
  assert.ok(landingSrc.includes('aria-controls="landing-mobile-nav"'), 'Mobile logo trigger must control landing-mobile-nav');
  assert.ok(landingSrc.includes('<Logo variant="monogram" size="sm" />'), 'Mobile menu trigger must render MilJor Logo');
  assert.equal(landingSrc.includes('<Menu size={19} />'), false, 'Three-line hamburger icon button must be removed');
});
