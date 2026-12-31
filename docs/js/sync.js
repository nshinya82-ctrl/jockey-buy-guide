/**
 * PC ⇔ Android ユーザーデータ同期モジュール
 * - localStorage 永続化 (お気に入り騎手 / 騎手メモ / 注目レースリスト)
 * - GitHub プライベートGist 双方向同期 (トークン・Gist IDは端末のlocalStorageのみ保存)
 * - 設定不要の圧縮同期コード (コピー/貼り付け) & JSONファイル入出力
 */

const STORE_KEY = 'jbg_user_data_v1';
const GIST_CFG_KEY = 'jbg_gist_cfg_v1';
const GIST_FILENAME = 'jockey-buy-guide-user-data.json';

function emptyData() {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    favorites: ['05339'], // 初期お気に入り: C.ルメール
    jockeyNotes: {},      // { [code]: { text, updatedAt } }
    raceMemos: [],        // [{ id, title, date, venue, jockeyCode, jockeyName, memo, createdAt }]
  };
}

export function loadUserData() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return emptyData();
    const parsed = JSON.parse(raw);
    return {
      ...emptyData(),
      ...parsed,
      favorites: Array.isArray(parsed.favorites) ? parsed.favorites : ['05339'],
      jockeyNotes: parsed.jockeyNotes && typeof parsed.jockeyNotes === 'object' ? parsed.jockeyNotes : {},
      raceMemos: Array.isArray(parsed.raceMemos) ? parsed.raceMemos : [],
    };
  } catch {
    return emptyData();
  }
}

export function saveUserData(data) {
  data.updatedAt = new Date().toISOString();
  localStorage.setItem(STORE_KEY, JSON.stringify(data));
  return data;
}

export function mergeUserData(local, remote) {
  const favSet = new Set([...(local.favorites || []), ...(remote.favorites || [])]);

  const notes = { ...(local.jockeyNotes || {}) };
  for (const [code, rNote] of Object.entries(remote.jockeyNotes || {})) {
    const lNote = notes[code];
    if (!lNote || (rNote.updatedAt || '') > (lNote.updatedAt || '')) {
      notes[code] = rNote;
    }
  }

  const memoMap = new Map();
  for (const m of [...(local.raceMemos || []), ...(remote.raceMemos || [])]) {
    if (!m || !m.id) continue;
    const prev = memoMap.get(m.id);
    if (!prev || (m.createdAt || '') >= (prev.createdAt || '')) memoMap.set(m.id, m);
  }
  const raceMemos = Array.from(memoMap.values()).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));

  return saveUserData({
    version: 1,
    updatedAt: new Date().toISOString(),
    favorites: Array.from(favSet),
    jockeyNotes: notes,
    raceMemos,
  });
}

// ===== GitHub Private Gist 同期設定 =====
export function loadGistConfig() {
  try {
    const raw = localStorage.getItem(GIST_CFG_KEY);
    if (!raw) return { token: '', gistId: '', lastSyncAt: '' };
    return { token: '', gistId: '', lastSyncAt: '', ...JSON.parse(raw) };
  } catch {
    return { token: '', gistId: '', lastSyncAt: '' };
  }
}

export function saveGistConfig(cfg) {
  localStorage.setItem(GIST_CFG_KEY, JSON.stringify(cfg));
  return cfg;
}

export function clearGistConfig() {
  localStorage.removeItem(GIST_CFG_KEY);
}

async function gistFetch(url, options, token) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Accept': 'application/vnd.github+json',
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`GitHub APIエラー (${res.status}): ${txt.slice(0, 120)}`);
  }
  return res.json();
}

export async function pushToGist(userData, cfg) {
  if (!cfg.token) throw new Error('GitHubトークン(gist権限)を入力してください。');
  const payload = JSON.stringify(userData, null, 2);

  if (!cfg.gistId) {
    const created = await gistFetch('https://api.github.com/gists', {
      method: 'POST',
      body: JSON.stringify({
        description: 'JRA騎手買い条件図鑑 同期データ（自動作成・非公開）',
        public: false,
        files: { [GIST_FILENAME]: { content: payload } },
      }),
    }, cfg.token);
    const nextCfg = saveGistConfig({ ...cfg, gistId: created.id, lastSyncAt: new Date().toISOString() });
    return { gistId: created.id, url: created.html_url, cfg: nextCfg };
  }

  const updated = await gistFetch(`https://api.github.com/gists/${cfg.gistId.trim()}`, {
    method: 'PATCH',
    body: JSON.stringify({
      files: { [GIST_FILENAME]: { content: payload } },
    }),
  }, cfg.token);
  const nextCfg = saveGistConfig({ ...cfg, lastSyncAt: new Date().toISOString() });
  return { gistId: updated.id, url: updated.html_url, cfg: nextCfg };
}

export async function pullFromGist(cfg) {
  if (!cfg.token || !cfg.gistId) throw new Error('トークンとGist IDの両方を入力してください。');
  const data = await gistFetch(`https://api.github.com/gists/${cfg.gistId.trim()}`, { method: 'GET' }, cfg.token);
  const file = data.files?.[GIST_FILENAME] || Object.values(data.files || {})[0];
  if (!file || !file.content) throw new Error('Gist内に同期データファイルが見つかりませんでした。');
  const remote = JSON.parse(file.content);
  const nextCfg = saveGistConfig({ ...cfg, lastSyncAt: new Date().toISOString() });
  return { remote, cfg: nextCfg };
}

// ===== 同期コード (Base64 UTF-8) & JSONファイル入出力 =====
function bytesToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(b64u) {
  const b64 = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64 + '==='.slice((b64.length + 3) % 4);
  const bin = atob(pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function exportSyncCode(userData) {
  const json = JSON.stringify(userData);
  const bytes = new TextEncoder().encode(json);
  return 'JBG1:' + bytesToBase64Url(bytes);
}

export function importSyncCode(code) {
  const cleaned = String(code || '').trim();
  if (!cleaned.startsWith('JBG1:')) throw new Error('同期コードの形式が正しくありません（JBG1: で始まります）。');
  const bytes = base64UrlToBytes(cleaned.slice(5));
  const json = new TextDecoder().decode(bytes);
  return JSON.parse(json);
}

export function downloadUserJson(userData) {
  const blob = new Blob([JSON.stringify(userData, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `jockey-buy-guide-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
