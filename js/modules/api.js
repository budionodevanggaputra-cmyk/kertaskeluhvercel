// FILE: js/modules/api.js
// Klien tipis untuk Supabase (PostgREST + RPC). Tanpa dependensi, cukup fetch.

import { SUPABASE } from './config.js';

const REST_URL = String(SUPABASE.url || '').replace(/\/+$/, '') + '/rest/v1';
const NOTE_FIELDS =
  'id,html,image,color,rotation,seed,paid,author_id,author_name,created_at,updated_at';
const MAX_NOTES = 150;
const REQUEST_TIMEOUT_MS = 15000;

const ERROR_TEXT = {
  NAMA_TIDAK_VALID: 'Nama harus 2–24 karakter.',
  PIN_SALAH: 'PIN tidak sesuai untuk nama ini. Masukkan PIN yang benar.',
  TOKEN_TIDAK_VALID: 'Sesi tidak valid. Coba masuk lagi.',
  PERLU_MASUK: 'Kamu perlu masuk dulu untuk mengubah cerita ini.',
  BUKAN_MILIKMU: 'Cerita ini bukan milikmu, jadi tidak bisa diubah.',
  TIDAK_DITEMUKAN: 'Cerita ini sudah tidak ada di papan.',
  TERLALU_SERING: 'Terlalu banyak cerita dalam satu jam. Coba lagi nanti ya.',
  WARNA_TIDAK_VALID: 'Warna kertas tidak dikenal.'
};

export function isRemoteEnabled() {
  return Boolean(SUPABASE.url && SUPABASE.anonKey);
}

function authHeaders() {
  return {
    apikey: SUPABASE.anonKey,
    Authorization: `Bearer ${SUPABASE.anonKey}`,
    'Content-Type': 'application/json'
  };
}

function readErrorMessage(data) {
  if (!data) return '';
  if (typeof data === 'string') return data.trim();
  if (data.message) return String(data.message).trim();
  if (data.error_description) return String(data.error_description).trim();
  if (data.hint) return String(data.hint).trim();
  return '';
}

async function rest(path, { method = 'GET', body, headers } = {}) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS) : null;

  let response;
  try {
    response = await fetch(REST_URL + path, {
      method,
      headers: { ...authHeaders(), ...(headers || {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller ? controller.signal : undefined,
      cache: 'no-store'
    });
  } finally {
    if (timer) clearTimeout(timer);
  }

  const raw = await response.text();
  let data = null;
  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch (_) {
      data = raw;
    }
  }

  if (!response.ok) {
    const message = readErrorMessage(data);
    const error = new Error(message || `Permintaan gagal (${response.status}).`);
    error.code = message;
    error.status = response.status;
    throw error;
  }

  return data;
}

function rpc(fn, args) {
  return rest(`/rpc/${fn}`, { method: 'POST', body: args || {} });
}

function rowToNote(row) {
  return {
    id: row.id,
    html: row.html || '',
    image: row.image || null,
    color: row.color || 'butter',
    rotation: Number(row.rotation) || 0,
    seed: Number(row.seed) || 0,
    paid: row.paid !== false,
    createdAt: row.created_at ? new Date(row.created_at).getTime() : Date.now(),
    updatedAt: row.updated_at ? new Date(row.updated_at).getTime() : null,
    authorId: row.author_id || 'anonymous',
    authorName: row.author_name || 'Anonim'
  };
}

// Sidik jari ringkas: dipakai untuk tahu apakah papan berubah tanpa
// harus mengunduh semua gambar setiap kali.
export async function fetchNotesSignature() {
  const rows = await rest(
    `/kk_notes?select=id,created_at,updated_at&order=created_at.desc&limit=${MAX_NOTES}`
  );
  if (!Array.isArray(rows)) return '';
  return rows.map((r) => `${r.id}.${r.updated_at || r.created_at}`).join('|');
}

export async function fetchNotes() {
  const rows = await rest(
    `/kk_notes?select=${NOTE_FIELDS}&order=created_at.desc&limit=${MAX_NOTES}`
  );
  return Array.isArray(rows) ? rows.map(rowToNote) : [];
}

// Mengembalikan { id, name }.
export function loginUser(name, pin, token) {
  return rpc('kk_login', { p_name: name, p_pin: pin || '', p_token: token });
}

export async function publishNote({ html, image, color, rotation, seed, token }) {
  const row = await rpc('kk_publish_note', {
    p_token: token || '',
    p_html: html || '',
    p_image: image || null,
    p_color: color || 'butter',
    p_rotation: rotation,
    p_seed: seed
  });
  return rowToNote(row);
}

export async function updateNoteRemote({ id, html, image, color, token }) {
  const row = await rpc('kk_update_note', {
    p_token: token || '',
    p_id: id,
    p_html: html || '',
    p_image: image || null,
    p_color: color || 'butter'
  });
  return rowToNote(row);
}

export function deleteNoteRemote({ id, token }) {
  return rpc('kk_delete_note', { p_token: token || '', p_id: id });
}

export function describeApiError(error, fallback) {
  const raw = (error && (error.code || '')) || '';
  const code = raw
    .replace(/^.*?P0001:\s*/i, '')
    .trim();

  if (code && ERROR_TEXT[code]) return ERROR_TEXT[code];

  if (/could not find the (function|table)|PGRST20\d/i.test(raw)) {
    return 'Database belum disiapkan. Jalankan file supabase/kertaskeluh.sql di Supabase.';
  }

  const name = error && error.name;
  if (name === 'AbortError' || (error && error.status === 0)) {
    return 'Koneksi terlalu lama. Cek internetmu lalu coba lagi.';
  }
  if (name === 'TypeError') {
    return 'Tidak bisa menghubungi papan cerita. Periksa koneksi internetmu.';
  }

  return fallback || 'Terjadi kesalahan. Coba lagi ya.';
}
