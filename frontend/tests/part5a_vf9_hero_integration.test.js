// =============================================================================
// frontend/tests/part5a_vf9_hero_integration.test.js
// MilJor Part 5A-VF9: Cinematic Hero Image Integration & Dual-Theme Atmosphere
// =============================================================================

import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDir = path.resolve(__dirname, '..');

let passedCount = 0;
function pass(msg) {
  passedCount++;
  console.log(`  [PASS] Assertion ${passedCount}: ${msg}`);
}

export async function runVF9Tests() {
  console.log('================================================================================');
  console.log('🌾 MILJOR PART 5A-VF9: CINEMATIC HERO IMAGE & DUAL-THEME ATMOSPHERE TEST');
  console.log('================================================================================\n');

  // 1. Dark Hero Asset Exists and has high fidelity
  const darkAssetPath = path.join(frontendDir, 'src', 'assets', 'hero', 'miljor-rice-hero-dark.png');
  assert.ok(fs.existsSync(darkAssetPath), 'miljor-rice-hero-dark.png must exist in src/assets/hero/');
  const darkStat = fs.statSync(darkAssetPath);
  assert.ok(darkStat.size > 500000, `Dark hero asset must be high-res (>500KB), got ${darkStat.size} bytes`);
  pass(`Dark hero image asset exists and is high fidelity (${(darkStat.size / 1024).toFixed(1)} KB)`);

  // 2. Light Hero Asset Exists and has high fidelity
  const lightAssetPath = path.join(frontendDir, 'src', 'assets', 'hero', 'miljor-rice-hero-light.png');
  assert.ok(fs.existsSync(lightAssetPath), 'miljor-rice-hero-light.png must exist in src/assets/hero/');
  const lightStat = fs.statSync(lightAssetPath);
  assert.ok(lightStat.size > 500000, `Light hero asset must be high-res (>500KB), got ${lightStat.size} bytes`);
  pass(`Light hero image asset exists and is high fidelity (${(lightStat.size / 1024).toFixed(1)} KB)`);

  // 3. LandingPage imports unified hero asset and commodity visuals; AuthHeroPanel retains dual-theme assets
  const landingPath = path.join(frontendDir, 'src', 'pages', 'LandingPage.jsx');
  assert.ok(fs.existsSync(landingPath), 'LandingPage.jsx must exist');
  const landingCode = fs.readFileSync(landingPath, 'utf8');
  assert.ok(
    landingCode.includes("import riceHero from '../assets/hero/miljor-rice-hero-light.png'"),
    'LandingPage imports unified hero asset'
  );
  const authHeroPath = path.join(frontendDir, 'src', 'components', 'auth', 'AuthHeroPanel.jsx');
  const authHeroCode = fs.readFileSync(authHeroPath, 'utf8');
  assert.ok(
    authHeroCode.includes("import signInHeroDark from '../../assets/hero/miljor-rice-hero-dark.png'") &&
    authHeroCode.includes("import signInHeroLight from '../../assets/hero/miljor-rice-hero-light.png'"),
    'AuthHeroPanel imports dedicated dark and light hero assets'
  );
  pass('LandingPage unified hero asset and AuthHeroPanel dual-theme hero assets verified');

  // 4. Theme integration across LandingPage and AuthHeroPanel
  assert.ok(landingCode.includes('useTheme()'), 'LandingPage consumes useTheme');
  assert.ok(authHeroCode.includes('isDark ? signInHeroDark : signInHeroLight'), 'AuthHeroPanel selects hero image dynamically via isDark');
  pass('Dynamic theme integration verified across LandingPage and AuthHeroPanel');

  // 5. Fallback image resilience on LandingPage commodity cards
  assert.ok(landingCode.includes('event.currentTarget.src = riceHero'), 'LandingPage commodity imagery falls back safely to riceHero');
  pass('Fallback hero asset handling verified');

  // 6. Accessible alt text on LandingPage imagery
  assert.ok(
    landingCode.includes('alt={item.alt}') &&
    landingCode.includes('Premium Basmati rice packaged for wholesale food supply'),
    'Accessible alt text provided on landing imagery'
  );
  pass('Accessible alt text configured on landing showcase imagery');

  // 7. Strictly ZERO period after "Together"
  assert.ok(landingCode.includes('Buy Better') && landingCode.includes('Together'), 'Editorial headline structure present');
  assert.ok(!landingCode.includes('Together.') && !landingCode.includes('Together .'), 'Strictly ZERO period after "Together"');
  pass('Editorial headline preserved: "Buy Better" + "Together" with NO period');

  // 8. Brand tagline preserved
  assert.ok(landingCode.includes('Mil Kar Khareedo, Behtar Pao'), 'Brand tagline present');
  pass('Brand tagline "Mil Kar Khareedo, Behtar Pao" intact');

  // 9. Gradient and atmospheric glow tokens in index.css
  const cssPath = path.join(frontendDir, 'src', 'index.css');
  assert.ok(fs.existsSync(cssPath), 'index.css must exist');
  const cssCode = fs.readFileSync(cssPath, 'utf8');
  assert.ok(cssCode.includes('--glow-hero: radial-gradient'), 'Light theme --glow-hero established');
  assert.ok(cssCode.includes('--bg-sidebar: #e3d7c4'), 'Light theme sidebar #e3d7c4');
  assert.ok(cssCode.includes('--bg-page: #eee6d8'), 'Light theme canvas #eee6d8');
  assert.ok(cssCode.includes('--bg-sidebar: #05251d'), 'Dark theme sidebar #05251d');
  assert.ok(cssCode.includes('--bg-page: #072a21'), 'Dark theme canvas #072a21');
  pass('Dual-theme atmospheric gradients and surface separation verified in index.css');

  // 10. Approved Ribbon-M Logo Invariants Preserved
  const logoPath = path.join(frontendDir, 'src', 'components', 'ui', 'Logo.jsx');
  assert.ok(fs.existsSync(logoPath), 'Logo.jsx must exist');
  const logoCode = fs.readFileSync(logoPath, 'utf8');
  assert.ok(logoCode.includes('flowing-gold-ribbon-m'), 'Flowing ribbon-m id verified');
  assert.ok(!logoCode.includes('MilJor<') && !logoCode.includes('>MilJor<'), 'Monogram only (no adjacent wordmark)');
  pass('Approved VF-1 Champagne-Gold Ribbon-M monogram preserved with strict invariance');

  // 11. Sole sidebar toggle & appearance menu in AppShell
  const shellPath = path.join(frontendDir, 'src', 'components', 'layout', 'AppShell.jsx');
  assert.ok(fs.existsSync(shellPath), 'AppShell.jsx must exist');
  const shellCode = fs.readFileSync(shellPath, 'utf8');
  assert.ok(shellCode.includes('setCollapsed(!collapsed)') || shellCode.includes('setCollapsed(next)'), 'Logo is the sole sidebar expand/collapse toggle');
  assert.ok(!shellCode.includes('lucide-menu') && !shellCode.includes('MenuIcon'), 'Zero hamburger icons on desktop');
  assert.ok(shellCode.includes('sidebar-appearance-options'), 'Nested Appearance controls under Support');
  pass('Sidebar architecture preserved: Sole Ribbon-M toggle and nested Appearance options');

  console.log('\n================================================================================');
  console.log(`🎉 ALL ${passedCount} PART 5A-VF9 TESTS PASSED SUCCESSFULLY!`);
  console.log('================================================================================\n');
}

runVF9Tests();
