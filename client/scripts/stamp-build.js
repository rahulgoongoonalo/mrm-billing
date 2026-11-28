// Runs after `react-scripts build` (see "build" in package.json).
//
// Stamps the build, so a tab left open can tell that a newer one has gone up
// (src/utils/appUpdate.js shows "New update available - Reload"): the stamp
// goes into build/index.html as <meta name="app-build"> and into
// build/version.json beside it. It is worked out from what was built, so
// building the same code twice gives the same stamp and nobody is asked to
// reload for nothing.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// CRA's BUILD_PATH, when set, moves the output; the default is client/build.
const BUILD = path.resolve(__dirname, '..', process.env.BUILD_PATH || 'build');
const page = path.join(BUILD, 'index.html');

// Every built file, relative to build/ (CRA names its JS/CSS by content hash).
function files(dir, base = dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const full = path.join(dir, d.name);
    return d.isDirectory() ? files(full, base) : [path.relative(base, full)];
  });
}

const { version } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
let html = fs.readFileSync(page, 'utf8');
if (!html.includes('</head>')) throw new Error('stamp-build: build/index.html has no </head>');
// Built again over an earlier stamp: take the old one out first.
html = html.replace(/<meta name="app-build" content="[^"]*"\s*\/?>/g, '');

const hash = crypto.createHash('sha256').update(version).update(html);
for (const f of files(BUILD).filter((f) => /\.(js|css)$/.test(f)).sort()) hash.update(`\n${f}`);
const build = hash.digest('hex').slice(0, 16);

fs.writeFileSync(page, html.replace('</head>', `<meta name="app-build" content="${build}"/></head>`));
fs.writeFileSync(path.join(BUILD, 'version.json'), `${JSON.stringify({ version, build })}\n`);
console.log(`Build stamped ${build} (version ${version}).`);
