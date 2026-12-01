'use strict';

const AGENT_FILES = ['core', 'snapshot', 'ledger', 'rules', 'ai', 'fixer', 'overlay', 'main'].map((f) => `agent/${f}.js`);
const $ = (id) => document.getElementById(id);
const PROFILE_KEY = 'dpb:traveller';
const PROFILE_LABELS = {
  en: { open: 'Traveller Profile', configured: 'Profile configured', empty: 'Profile not configured', unavailable: 'Profile status unavailable', openFailed: 'Could not open Traveller Profile.' },
  hi: { open: 'यात्री प्रोफ़ाइल', configured: 'प्रोफ़ाइल सहेजी गई है', empty: 'प्रोफ़ाइल अभी सहेजी नहीं गई है', unavailable: 'प्रोफ़ाइल की स्थिति उपलब्ध नहीं है', openFailed: 'यात्री प्रोफ़ाइल नहीं खुल सकी।' }
};

function show(el, text, cls) {
  el.textContent = text;
  el.className = cls || '';
}

async function load() {
  const { settings } = await chrome.storage.local.get('settings');
  const s = settings || {};
  $('backend').value = s.backendUrl || 'http://localhost:8000';
  $('lang').value = s.lang || 'en';
  checkHealth();
}

async function loadProfileStatus() {
  const button = $('open-profile');
  const status = $('profile-status');
  try {
    const stored = await chrome.storage.local.get(['settings', PROFILE_KEY]);
    const lang = stored.settings?.lang === 'hi' ? 'hi' : 'en';
    const labels = PROFILE_LABELS[lang];
    const profile = stored[PROFILE_KEY];
    const configured = typeof profile?.consentAt === 'string' && profile.consentAt.trim() &&
      Array.isArray(profile.travellers) && profile.travellers.length >= 1 && profile.travellers.length <= 4;
    button.lang = status.lang = lang;
    button.textContent = labels.open;
    show(status, configured ? labels.configured : labels.empty, configured ? 'ok' : '');
  } catch {
    show(status, PROFILE_LABELS[button.lang || 'en'].unavailable, 'warn');
  }
}

$('open-profile').addEventListener('click', async () => {
  try {
    await chrome.tabs.create({ url: chrome.runtime.getURL('profile.html') });
  } catch {
    const status = $('profile-status');
    show(status, PROFILE_LABELS[status.lang || 'en'].openFailed, 'warn');
  }
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && (changes[PROFILE_KEY] || changes.settings)) loadProfileStatus();
});

async function checkHealth() {
  const base = ($('backend').value.trim() || 'http://localhost:8000').replace(/\/$/, '');
  try {
    const res = await fetch(base + '/health', { signal: AbortSignal.timeout(3000) });
    const h = await res.json();
    show($('health'), `Backend connected. AI: ${h.ai === 'claude-api' ? 'Claude' : h.ai === 'bedrock' ? 'Claude on Amazon Bedrock' : 'local fallback'} · Voice: ${h.voice ? 'ElevenLabs' : "browser's voice"}`, 'ok');
  } catch (e) {
    show($('health'), 'Backend not reachable: rules still work, AI checks show as "couldn\'t check".', 'warn');
  }
}

$('save').addEventListener('click', async () => {
  const { settings } = await chrome.storage.local.get('settings');
  const next = Object.assign({}, settings, { backendUrl: $('backend').value.trim(), lang: $('lang').value });
  await chrome.storage.local.set({ settings: next });
  show($('status'), 'Saved.', 'ok');
  checkHealth();
});

// Read-only check on any page. activeTab gives access to this tab only, and only because the user clicked.
$('check').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https?:/.test(tab.url || '')) {
    show($('status'), 'Open a checkout page first.', 'warn');
    return;
  }
  try {
    const [{ result: running }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => document.documentElement.hasAttribute('data-dpb')
    });
    if (running) {
      show($('status'), 'Already running on this page.', 'ok');
      return;
    }
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => { window.DPB_READ_ONLY = true; } });
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: AGENT_FILES });
    show($('status'), 'Checking this page (read-only). See the panel on the right.', 'ok');
  } catch (e) {
    show($('status'), "Chrome doesn't allow extensions on this page.", 'warn');
  }
});

load();
loadProfileStatus();
