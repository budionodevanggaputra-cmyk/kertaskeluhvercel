// FILE: js/modules/notes.js
import { loadCachedNotes, saveCachedNotes, loadAuth, DEFAULT_NOTES } from './storage.js';
import { generateId, randomBetween } from './utils.js';
import { sanitizeHtml } from './sanitizer.js';
import { showToast } from './toast.js';
import {
  isRemoteEnabled,
  fetchNotes,
  fetchNotesSignature,
  publishNote,
  updateNoteRemote,
  deleteNoteRemote,
  describeApiError
} from './api.js';

const SYNC_INTERVAL_MS = 15000;

let activeNotes = [];
let remoteNotes = [];
let tickerElement = null;
let syncTimer = null;
let lastSignature = '';
let hasSynced = false;
let isSyncing = false;
let offlineWarned = false;
let setupWarned = false;
let lastSyncWarning = '';
const changeListeners = [];

function notifyChange() {
  updateTicker();
  changeListeners.forEach((fn) => {
    try {
      fn(activeNotes);
    } catch (_) {}
  });
}

function updateTicker() {
  if (!tickerElement) {
    tickerElement = document.querySelector('[data-js="ticker-count"]');
  }
  if (tickerElement) {
    tickerElement.textContent = `${activeNotes.length} cerita sudah ditempel di papan ini.`;
  }
}

function dispatch(eventName, detail) {
  window.dispatchEvent(new CustomEvent(eventName, { detail }));
}

function getSessionToken() {
  const session = loadAuth();
  return session && session.token ? session.token : '';
}

// Cerita pembuka hanya penambah suasana; selalu diletakkan paling belakang
// agar tidak menutupi cerita baru dari pengunjung.
function buildActiveNotes(remote) {
  const remoteIds = new Set(remote.map((n) => n.id));
  const starters = DEFAULT_NOTES.filter((n) => !remoteIds.has(n.id));
  return [...remote, ...starters];
}

function applyRemoteNotes(remote) {
  remoteNotes = remote;
  activeNotes = buildActiveNotes(remote);
  notifyChange();
}

export function onNotesChange(fn) {
  if (typeof fn === 'function') {
    changeListeners.push(fn);
  }
}

export function getAllNotes() {
  return activeNotes;
}

export function getNotesCount() {
  return activeNotes.length;
}

export function getNoteById(id) {
  return activeNotes.find((n) => n.id === id) || null;
}

export function getUserNotes(authorId) {
  if (!authorId || authorId === 'anonymous') return [];
  return activeNotes.filter((n) => n.authorId === authorId);
}

// Ambil perubahan terbaru dari database. Diam-diam gagal bila offline:
// papan tetap memakai cache lokal supaya pengunjung tidak melihat layar kosong.
export async function syncNotes() {
  if (!isRemoteEnabled() || isSyncing) return;
  isSyncing = true;

  try {
    const signature = await fetchNotesSignature();

    if (hasSynced && signature === lastSignature) {
      return;
    }

    const remote = await fetchNotes();
    lastSignature = signature;
    hasSynced = true;
    offlineWarned = false;
    lastSyncWarning = '';

    saveCachedNotes(remote);
    applyRemoteNotes(remote);
  } catch (error) {
    // Jangan sampai papan kosong saat jaringan bermasalah: cache tetap dipakai.
    const warning = error && error.message ? error.message : String(error);

    if (typeof console !== 'undefined' && console.warn && warning !== lastSyncWarning) {
      lastSyncWarning = warning;
      console.warn('[Kertas Keluh] gagal sinkronisasi:', warning);
    }

    const raw = (error && error.code) || '';
    const looksLikeSetup =
      /could not find the (function|table)|PGRST20\d/i.test(raw) ||
      (error && (error.status === 401 || error.status === 403));

    if (looksLikeSetup && !setupWarned) {
      setupWarned = true;
      showToast(
        'Database belum siap. Jalankan supabase/kertaskeluh.sql di Supabase, lalu muat ulang.',
        true
      );
    } else if (!offlineWarned && remoteNotes.length > 0) {
      offlineWarned = true;
      showToast('Papan sedang tidak terhubung. Menampilkan salinan terakhir.', true);
    }
  } finally {
    isSyncing = false;
  }
}

function startAutoSync() {
  if (syncTimer) clearInterval(syncTimer);

  syncTimer = setInterval(() => {
    if (!document.hidden) syncNotes();
  }, SYNC_INTERVAL_MS);

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) syncNotes();
  });

  window.addEventListener('online', () => syncNotes());
}

export async function updateNote(id, { html, image, color }) {
  const note = activeNotes.find((n) => n.id === id);
  if (!note) return null;

  const cleanHtml = typeof html === 'string' ? sanitizeHtml(html) : note.html;
  const nextColor = color || note.color || 'butter';
  const nextImage = image === undefined ? note.image : image;

  if (isRemoteEnabled()) {
    const updated = await updateNoteRemote({
      id,
      html: cleanHtml,
      image: nextImage,
      color: nextColor,
      token: getSessionToken()
    });

    const target = activeNotes.find((n) => n.id === id);
    if (target) Object.assign(target, updated);

    const remoteTarget = remoteNotes.find((n) => n.id === id);
    if (remoteTarget) Object.assign(remoteTarget, updated);

    saveCachedNotes(remoteNotes);
    lastSignature = '';
    notifyChange();
    dispatch('kertaskeluh:noteupdated', { note: target });
    return target;
  }

  note.html = cleanHtml;
  note.image = nextImage;
  note.color = nextColor;
  note.updatedAt = Date.now();

  saveCachedNotes(remoteNotes);
  notifyChange();
  dispatch('kertaskeluh:noteupdated', { note });

  return note;
}

export async function deleteNote(id) {
  const idx = activeNotes.findIndex((n) => n.id === id);
  if (idx === -1) return false;

  if (isRemoteEnabled()) {
    await deleteNoteRemote({ id, token: getSessionToken() });
  }

  const deleted = activeNotes.splice(idx, 1)[0];
  const remoteIdx = remoteNotes.findIndex((n) => n.id === id);
  if (remoteIdx !== -1) remoteNotes.splice(remoteIdx, 1);

  saveCachedNotes(remoteNotes);
  lastSignature = '';
  notifyChange();
  dispatch('kertaskeluh:notedeleted', { note: deleted, index: idx });

  return true;
}

export async function addAndPublishNote({ html, image, color, authorId, authorName }) {
  const seed = Math.floor(Math.random() * 1000000);
  const rotation = Math.round(randomBetween(-3, 3) * 10) / 10;
  const cleanHtml = sanitizeHtml(html || '');
  const noteColor = color || 'butter';

  if (isRemoteEnabled()) {
    const note = await publishNote({
      html: cleanHtml,
      image: image || null,
      color: noteColor,
      rotation,
      seed,
      token: getSessionToken()
    });

    remoteNotes.unshift(note);
    activeNotes.unshift(note);
    saveCachedNotes(remoteNotes);
    lastSignature = '';
    notifyChange();
    dispatch('kertaskeluh:notepublished', { note, index: 0 });

    return note;
  }

  // Mode lokal (database belum diisi di config.js): hanya tersimpan di
  // perangkat ini. Tetap berfungsi supaya situs tidak rusak saat dikembangkan.
  const newNote = {
    id: generateId(),
    html: cleanHtml,
    image: image || null,
    color: noteColor,
    rotation,
    seed,
    createdAt: Date.now(),
    updatedAt: null,
    paid: true,
    authorId: authorId || 'anonymous',
    authorName: authorName || 'Anonim'
  };

  activeNotes.unshift(newNote);
  remoteNotes.unshift(newNote);
  saveCachedNotes(remoteNotes);
  notifyChange();
  dispatch('kertaskeluh:notepublished', { note: newNote, index: 0 });

  return newNote;
}

export { describeApiError };

export async function initNotes() {
  tickerElement = document.querySelector('[data-js="ticker-count"]');

  // Tampilkan cache lebih dulu agar papan langsung terisi.
  activeNotes = buildActiveNotes(loadCachedNotes());
  updateTicker();

  if (!isRemoteEnabled()) return;

  await syncNotes();
  startAutoSync();
}

export function stopNotesSync() {
  if (syncTimer) {
    clearInterval(syncTimer);
    syncTimer = null;
  }
}
