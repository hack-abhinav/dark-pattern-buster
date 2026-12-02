'use strict';

const byId = (id) => document.getElementById(id);
const number = new Intl.NumberFormat();
const milliseconds = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });
const timeAt = (seconds) => clock.format(seconds * 1000);

function showLatency(id, value) {
  const metric = byId(id);
  metric.textContent = value === null ? '—' : milliseconds.format(value);
  if (value !== null) {
    const unit = document.createElement('span');
    unit.className = 'unit';
    unit.textContent = 'ms';
    metric.append(unit);
  }
}

function showTraffic(traffic) {
  const max = Math.max(2, Math.ceil(Math.max(...traffic) / 2) * 2);
  byId('chart-max').textContent = number.format(max);
  byId('chart-mid').textContent = number.format(max / 2);
  byId('traffic-chart').setAttribute(
    'aria-label', 'Requests per minute, oldest to newest: ' + traffic.join(', ')
  );
  byId('traffic-bars').replaceChildren(...traffic.map((count, index) => {
    const bar = document.createElement('div');
    const end = traffic.length - index - 1;
    bar.className = 'chart-bar';
    bar.style.setProperty('--bar-height', (100 * count / max) + '%');
    bar.title = (end ? `${end + 1}–${end} min ago` : 'Last 60 sec') + ` · ${count} requests`;
    return bar;
  }));
}

function showActivity(requests) {
  const rows = requests.map((request) => {
    const row = document.createElement('tr');
    row.insertCell().textContent = timeAt(request.received_at);
    row.insertCell().textContent = request.action;
    const route = row.insertCell();
    route.className = 'request';
    route.textContent = `${request.method} ${request.route || '…'}`;
    const status = document.createElement('span');
    status.className = 'http';
    status.dataset.state = request.status >= 400 ? 'error' : request.status < 300 && request.status !== null ? 'ok' : '';
    status.textContent = request.status ?? 'Pending';
    row.insertCell().append(status);
    row.insertCell().textContent = request.latency_ms === null ? '—' : milliseconds.format(request.latency_ms) + ' ms';
    return row;
  });
  if (!rows.length) {
    const row = document.createElement('tr');
    const message = row.insertCell();
    message.colSpan = 5;
    message.className = 'empty';
    message.textContent = 'Open FlyCheapo to see checkout and API requests here.';
    rows.push(row);
  }
  byId('activity').replaceChildren(...rows);
}

async function refresh() {
  const connection = byId('connection');
  try {
    const response = await fetch('observability/metrics', {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error('Metrics request failed');
    const data = await response.json();
    byId('requests').textContent = number.format(data.requests_per_minute);
    byId('failed').textContent = number.format(data.failed_requests);
    byId('errors').textContent = data.error_rate === null
      ? 'HTTP 4xx and 5xx · Last 60 sec'
      : `${number.format(data.error_rate)}% error rate · Last 60 sec`;
    showLatency('average', data.average_latency_ms);
    showLatency('p95', data.p95_latency_ms);
    byId('devices').textContent = number.format(data.active_devices);
    showTraffic(data.traffic);
    showActivity(data.recent);
    byId('updated').textContent = 'Updated ' + timeAt(data.as_of);
    if (connection.dataset.state !== 'live') {
      connection.dataset.state = 'live';
      connection.textContent = 'Live';
    }
  } catch {
    if (connection.dataset.state !== 'disconnected') {
      connection.dataset.state = 'disconnected';
      connection.textContent = 'Disconnected';
    }
  } finally {
    setTimeout(refresh, 2000);
  }
}

refresh();
