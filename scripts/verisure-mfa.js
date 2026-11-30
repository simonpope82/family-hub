#!/usr/bin/env node
// Run the Verisure MFA handshake on this machine (not on Render).
// Read-only: login, request/validate MFA, trust. Never arm, disarm, lock, unlock, or switch plugs.
// Never prints passwords, codes, cookies, or the session value.
//
//   node scripts/verisure-mfa.js start
//     Uses VERISURE_EMAIL and VERISURE_PASSWORD from the environment.
//
//   node scripts/verisure-mfa.js verify
//     Reads the 6-character code from VERISURE_MFA_CODE or VERISURE_MFA_CODE2
//     in a fresh process. Writes the trusted session to
//     VERISURE_SESSION_OUT or /home/box/agent-data/secrets/verisure_session
//     (mode 600) and prints only length and sha256_16.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const verisure = require('../verisure');

function outPath() {
  if (process.env.VERISURE_SESSION_OUT) return process.env.VERISURE_SESSION_OUT;
  const secret = '/home/box/agent-data/secrets/verisure_session';
  if (fs.existsSync(path.dirname(secret))) return secret;
  return path.join(__dirname, '..', 'data', 'verisure-session.env');
}

function writeSession(session) {
  const p = outPath();
  fs.mkdirSync(path.dirname(p), { recursive: true, mode: 0o700 });
  const tmp = p + '.tmp';
  fs.writeFileSync(tmp, String(session), { mode: 0o600 });
  fs.renameSync(tmp, p);
  fs.chmodSync(p, 0o600);
  const h = crypto.createHash('sha256').update(String(session)).digest('hex').slice(0, 16);
  return { path: p, len: String(session).length, sha256_16: h };
}

function redact(err) {
  return String(err && err.message || err)
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/ig, '[email]')
    .slice(0, 240);
}

async function main() {
  const cmd = process.argv[2];
  if (cmd === 'start') {
    if (!verisure.isConfigured()) {
      console.log(JSON.stringify({ ok: false, error: 'VERISURE_EMAIL or VERISURE_PASSWORD is not set' }));
      process.exit(1);
    }
    try {
      const r = await verisure.startMfa();
      console.log(JSON.stringify({
        ok: !!r.ok,
        already: !!r.already,
        host: r.host || null,
        via: r.via || null,
        message: r.message || null,
      }));
      process.exit(r.ok ? 0 : 2);
    } catch (err) {
      console.log(JSON.stringify({ ok: false, error: redact(err) }));
      process.exit(2);
    }
  }

  if (cmd === 'verify') {
    const code = String(process.env.VERISURE_MFA_CODE || process.env.VERISURE_MFA_CODE2 || '').trim();
    if (!/^[A-Za-z0-9]{6}$/.test(code)) {
      console.log(JSON.stringify({
        ok: false,
        error: 'Code missing or not 6 characters (set VERISURE_MFA_CODE in a fresh process)',
      }));
      process.exit(1);
    }
    try {
      const r = await verisure.verifyMfa(code);
      if (!r || !r.persist || !r.persist.session) {
        console.log(JSON.stringify({ ok: false, error: 'Verify returned no session' }));
        process.exit(2);
      }
      const saved = writeSession(r.persist.session);
      console.log(JSON.stringify({
        ok: true,
        installation: r.installation || null,
        session_file: saved.path,
        session_len: saved.len,
        session_sha256_16: saved.sha256_16,
      }));
      process.exit(0);
    } catch (err) {
      console.log(JSON.stringify({
        ok: false,
        error: redact(err),
        hint: 'See preceding verisure: http lines for status, header names and a redacted body prefix',
      }));
      process.exit(2);
    }
  }

  console.log('Usage: node scripts/verisure-mfa.js start|verify');
  process.exit(1);
}

main();
