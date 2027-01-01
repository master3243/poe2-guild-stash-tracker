const byId = id => document.getElementById(id);
const status = byId('status');
const form = byId('unlock');
const keyInput = byId('key');
const refresh = byId('refresh');
const storageKeyName = 'poe2-guild-stash-tracker:key';
const keyStores = ['localStorage', 'sessionStorage'];
let currentKey;
let loadVersion = 0;

function csvRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  text = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = !quoted;
      }
    } else if (!quoted && (c === ',' || c === '\n')) {
      row.push(c === '\n' ? field.replace(/\r$/, '') : field);
      field = '';
      if (c === '\n') {
        rows.push(row);
        row = [];
      }
    } else {
      field += c;
    }
  }
  if (quoted) throw new Error('Invalid CSV.');
  if (field || row.length) rows.push([...row, field]);
  return rows;
}

async function decrypt(bytes, encoded) {
  if (!/^[A-Za-z\d_-]{43}$/.test(encoded)) throw new Error('Invalid dashboard key.');
  const keyBytes = Uint8Array.from(atob(encoded.replace(/-/g, '+').replace(/_/g, '/') + '='), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
  let gzip;
  try {
    gzip = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, key, bytes.slice(12));
  } catch {
    throw new Error('Unable to unlock the upload. Check the key.');
  }
  return new Response(new Blob([gzip]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

function render(text) {
  const [head, ...rows] = csvRows(text);
  const columns = ['Date', 'Account', 'Action', 'Stash', 'Item'].map(name => head?.indexOf(name) ?? -1);
  if (columns.includes(-1)) throw new Error('The upload is missing stash columns.');
  const totals = { added: 0, removed: 0, modified: 0 };
  for (const row of rows) {
    const action = row[columns[2]];
    if (Object.hasOwn(totals, action)) totals[action]++;
  }
  byId('count').textContent = rows.length.toLocaleString();
  for (const action of Object.keys(totals)) byId(action).textContent = totals[action].toLocaleString();

  const table = byId('movements');
  table.replaceChildren();
  for (const row of rows.slice(0, 50)) {
    const tr = table.insertRow();
    for (const index of columns) {
      const value = row[index] ?? '';
      tr.insertCell().textContent = index === columns[0] && value ? new Date(value).toLocaleString() : value;
    }
  }
}

async function load(key) {
  const versionForRequest = ++loadVersion;
  status.textContent = 'Loading encrypted data…';
  refresh.disabled = true;
  form.querySelector('button').disabled = true;
  try {
    const response = await fetch('stash.csv.gz.enc', { cache: 'no-store' });
    if (!response.ok) throw new Error('No data has been published yet.');
    const bytes = new Uint8Array(await response.arrayBuffer());
    const text = await decrypt(bytes, key);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    if (versionForRequest !== loadVersion) return;
    render(text);
    const version = Array.from(digest.slice(0, 6), n => n.toString(16).padStart(2, '0')).join('');
    const updated = response.headers.get('Last-Modified');
    status.textContent = `Upload ${version}${updated ? ` · Published ${new Date(updated).toLocaleString()}` : ''}`;
    currentKey = key;
    for (const store of keyStores) {
      try {
        window[store].setItem(storageKeyName, key);
      } catch {
        // Keep the key in memory if this storage is unavailable.
      }
    }
    keyInput.value = '';
    form.hidden = true;
    byId('dashboard').hidden = false;
  } catch (error) {
    if (versionForRequest === loadVersion) status.textContent = error.message;
  } finally {
    if (versionForRequest === loadVersion) {
      refresh.disabled = false;
      form.querySelector('button').disabled = false;
    }
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  void load(keyInput.value.trim());
});
refresh.addEventListener('click', () => void load(currentKey));
function savedKey() {
  for (const store of keyStores) {
    try {
      const key = window[store].getItem(storageKeyName);
      if (key) return key;
    } catch {
      // Try the next storage if this one is unavailable.
    }
  }
  return null;
}

function unlockFromLink() {
  const sharedKey = new URLSearchParams(location.hash.slice(1)).get('key');
  const key = sharedKey || currentKey || savedKey();
  if (key) void load(key);
}

window.addEventListener('hashchange', unlockFromLink);
unlockFromLink();
