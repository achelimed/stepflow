import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { minify } from 'terser';
import CleanCSS from 'clean-css';

const SRC = {
  html: 'index.html',
  css: 'style.css',
  js: ['crypto.js', 'script.js'],
  favicon: 'favicon.svg',
};

const OUT = 'dist/stepflow.html';

// --- Read sources ---
let html = readFileSync(SRC.html, 'utf8');
const css = readFileSync(SRC.css, 'utf8');
const favicon = readFileSync(SRC.favicon, 'utf8');
const jsFiles = SRC.js.map(f => ({ name: f, code: readFileSync(f, 'utf8') }));

// --- Minify CSS (level 2) ---
const minCss = new CleanCSS({ level: 2 }).minify(css);
if (minCss.errors.length) {
  console.error('CSS minification errors:', minCss.errors);
  process.exit(1);
}

// --- Minify JS (no toplevel to preserve onclick globals) ---
async function minifyJs(name, code) {
  const result = await minify(code, {
    compress: true,
    mangle: { toplevel: false },
  });
  if (result.code === undefined) throw new Error(`Terser failed for ${name}`);
  // Escape </script> inside inlined JS
  return result.code.replace(/<\/script>/gi, '<\\/script>');
}

const minJs = {};
for (const { name, code } of jsFiles) {
  minJs[name] = await minifyJs(name, code);
}

// --- Favicon to base64 data URI ---
const faviconB64 = Buffer.from(favicon).toString('base64');
const faviconDataUri = `data:image/svg+xml;base64,${faviconB64}`;

// --- Replace in HTML ---
html = html.replace(
  '<link rel="icon" type="image/svg+xml" href="favicon.svg">',
  `<link rel="icon" type="image/svg+xml" href="${faviconDataUri}">`,
);

html = html.replace(
  '<link rel="stylesheet" href="style.css">',
  `<style>${minCss.styles}</style>`,
);

html = html.replace(
  '<script src="crypto.js"></script>',
  `<script>${minJs['crypto.js']}</script>`,
);

html = html.replace(
  '<script src="script.js"></script>',
  `<script>${minJs['script.js']}</script>`,
);

// --- Write output ---
if (!existsSync('dist')) mkdirSync('dist');
writeFileSync(OUT, html, 'utf8');

// --- Verify no external references remain ---
const externalRefs = ['href="style.css"', 'href="favicon.svg"', 'src="crypto.js"', 'src="script.js"'];
const remaining = externalRefs.filter(ref => html.includes(ref));
if (remaining.length) {
  console.error('ERROR: External references still present:', remaining);
  process.exit(1);
}

// --- Stats ---
const sizeKB = (Buffer.byteLength(html, 'utf8') / 1024).toFixed(1);
console.log(`Build OK → ${OUT} (${sizeKB} KB)`);
console.log(`  CSS: ${(minCss.styles.length / 1024).toFixed(1)} KB`);
for (const name of SRC.js) {
  console.log(`  ${name}: ${(minJs[name].length / 1024).toFixed(1)} KB`);
}
