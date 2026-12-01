'use strict';

const $ = (id) => document.getElementById(id);
const PROFILE = 'dpb:traveller';
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 });
const send = (type, data = {}) => chrome.runtime.sendMessage({ type: 'group:' + type, ...data });
let profileVersion = '';
let last = '';
let pending = false;

async function profiles() {
  const profile = (await chrome.storage.local.get(PROFILE))[PROFILE];
  profileVersion = profile?.consentAt || '';
  $('consent').checked = false;
  const travellers = profileVersion && Array.isArray(profile.travellers) ? profile.travellers.slice(0, 4) : [];
  $('travellers').replaceChildren(...travellers.map((person, i) => {
    const label = document.createElement('label');
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.value = String(i);
    label.append(box, ' ' + [person.firstName, person.middleName, person.lastName].filter(Boolean).join(' '));
    return label;
  }));
  $('start').disabled = travellers.length < 2;
}

async function refresh() {
  const state = await send('status');
  if (!state?.phase) {
    $('status').textContent = 'Open the comparison again from the flight card in Yatra.';
    $('setup').hidden = true;
    return;
  }
  const signature = JSON.stringify(state);
  if (signature === last) return;
  last = signature;
  const { phase, results, count, reason, current, flight, date } = state;
  $('flight').textContent = flight.flightNo + ' · departs ' + flight.departTime + (date ? ' · ' + date : '');
  $('setup').hidden = phase !== 'draft';
  if (date) {
    $('date').value = date;
    $('date').readOnly = true;
  }
  $('resume').hidden = !['needs_user', 'between'].includes(phase);
  $('resume').textContent = phase === 'between' ? 'Start next fresh quote' : 'Resume quote';
  $('focus').hidden = phase !== 'needs_user';
  $('cancel').hidden = !['running', 'needs_user', 'between'].includes(phase);
  const label = results.length === 0 ? 'Together' : 'Solo ' + results.length;
  const statuses = {
    draft: 'Choose the travellers, then start the check.',
    running: 'Checking ' + label + ' (' + (results.length + 1) + ' of ' + (count + 1) + ') · ' + current,
    needs_user: label + ' needs your help. ' + reason,
    between: reason,
    incomplete: 'Incomplete · ' + label + '. ' + reason,
    done: 'All quotes captured from Yatra’s You Pay screen.'
  };
  $('status').textContent = statuses[phase];
  $('quotes').replaceChildren(...results.map((r, i) => {
    const row = document.createElement('li');
    row.textContent = (i === 0 ? 'Together · ' + r.count + ' adults' : 'Solo ' + i) +
      ' · ' + money.format(r.total) + ' · checked ' + new Date(r.at).toLocaleTimeString();
    return row;
  }));
  $('estimate').hidden = phase !== 'done';
  $('inventory').hidden = phase !== 'done';
  if (phase === 'done') {
    const split = results.slice(1).reduce((sum, quote) => sum + Math.round(quote.total * 100), 0);
    const difference = split - Math.round(results[0].total * 100);
    const comparison = difference === 0 ? 'Same quoted total' :
      (difference > 0 ? 'Together is cheaper by ' : 'Split estimate is lower by ') + money.format(Math.abs(difference) / 100);
    $('estimate').textContent = 'Split estimate · ' + money.format(split / 100) + ' · ' + comparison;
  }
}

async function act(type, data) {
  if (pending) return;
  pending = true;
  try {
    const result = await send(type, data);
    if (result?.error) $('status').textContent = result.error;
    else await refresh();
  } catch (_) {
    $('status').textContent = 'Could not reach the comparison. Reopen it from Yatra.';
  } finally {
    pending = false;
  }
}

$('setup').addEventListener('submit', (event) => {
  event.preventDefault();
  act('start', {
    date: $('date').value, approved: $('consent').checked, profileVersion,
    travellers: Array.from($('travellers').querySelectorAll(':checked'), (input) => Number(input.value))
  });
});
$('resume').addEventListener('click', () => act('resume'));
$('focus').addEventListener('click', () => act('focus'));
$('cancel').addEventListener('click', () => act('cancel'));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes[PROFILE] && !$('setup').hidden) profiles().catch(() => {});
});
profiles().catch(() => {});
refresh().catch(() => {});
setInterval(() => refresh().catch(() => {}), 1000);
