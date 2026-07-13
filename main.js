import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { AudioProcessor } from './audio-processor.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY, BUCKET } from './config.js';

const TAGS = [
  'talk / speech', 'applause', 'chatter', 'music', 'footsteps',
  'mechanical / AV', 'outdoor', 'quiet', 'coffee break', 'crowd',
];

const isConfigured = SUPABASE_URL && SUPABASE_ANON_KEY && !SUPABASE_URL.startsWith('YOUR_');
const supabase = isConfigured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

// Not a UI-facing limit — just a safety net in case someone forgets a mic open.
const SAFETY_MAX_RECORD_MS = 5 * 60 * 1000;

class App {
  constructor() {
    this.processor = null;
    this.isRecording = false;
    this.recordTimeout = null;
    this.recordStart = 0;
    this.timerInterval = null;

    this.recordedBlob = null;
    this.sonogramBlob = null;
    this.photoBlob = null;
    this.selectedTags = new Set();
    this.customTags = [];

    this.activePathId = null;
    this.pathSeq = 0;

    this.map = null;
    this.mapMounted = false;
    this.markersLayer = null;
    this.pathLines = new Map();
    this.pathPoints = new Map();
  }

  init() {
    if (!isConfigured) {
      document.getElementById('notConfigured').classList.remove('hidden');
    }

    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => this.switchTab(btn.dataset.tab));
    });

    document.getElementById('recordBtn').addEventListener('click', () => this.toggleRecording());
    document.getElementById('discardBtn').addEventListener('click', () => this.resetRecordUI());
    document.getElementById('addToMapBtn').addEventListener('click', () => this.addToMap());
    document.getElementById('photoInput').addEventListener('change', (e) => this.onPhotoChosen(e));
    document.getElementById('areaSearchForm').addEventListener('submit', (e) => this.onAreaSearch(e));

    document.getElementById('customTagAdd').addEventListener('click', () => this.addCustomTag());
    document.getElementById('customTag').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); this.addCustomTag(); }
    });

    document.getElementById('lightbox').addEventListener('click', () => this.closeLightbox());

    document.getElementById('pathStartBtn').addEventListener('click', () => this.startPath());
    document.getElementById('pathEndBtn').addEventListener('click', () => this.endPath());

    this.renderTagPicker();
    this.restorePathState();

    const initialTab = location.hash.slice(1);
    if (initialTab === 'map') this.switchTab('map');
  }

  renderTagPicker() {
    const el = document.getElementById('tagPicker');
    el.innerHTML = TAGS.map((t) => `<button type="button" class="tag-chip" data-tag="${t}">${t}</button>`).join('');
    el.querySelectorAll('.tag-chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        const tag = chip.dataset.tag;
        if (this.selectedTags.has(tag)) {
          this.selectedTags.delete(tag);
          chip.classList.remove('selected');
        } else {
          this.selectedTags.add(tag);
          chip.classList.add('selected');
        }
      });
    });
  }

  addCustomTag() {
    const input = document.getElementById('customTag');
    const value = input.value.trim();
    if (!value || this.customTags.includes(value)) { input.value = ''; return; }
    this.customTags.push(value);
    input.value = '';
    this.renderCustomTagChips();
  }

  renderCustomTagChips() {
    const el = document.getElementById('customTagsPicker');
    el.innerHTML = this.customTags.map((t, i) => `
      <span class="tag-chip custom">${t}<button type="button" class="tag-chip-remove" data-index="${i}" aria-label="Remove tag ${t}">×</button></span>
    `).join('');
    el.querySelectorAll('.tag-chip-remove').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.customTags.splice(Number(btn.dataset.index), 1);
        this.renderCustomTagChips();
      });
    });
  }

  startPath() {
    this.activePathId = crypto.randomUUID();
    this.pathSeq = 0;
    this.savePathState();
    document.getElementById('pathIdle').classList.add('hidden');
    document.getElementById('pathActive').classList.remove('hidden');
    document.getElementById('pathCount').textContent = '0';
  }

  endPath() {
    this.activePathId = null;
    this.pathSeq = 0;
    localStorage.removeItem('soundmap_active_path');
    document.getElementById('pathIdle').classList.remove('hidden');
    document.getElementById('pathActive').classList.add('hidden');
  }

  // Path state lives in memory only by default, which loses it if the
  // phone locks, the browser backgrounds the tab, or the page reloads
  // mid-walk. Persist it so a listening path survives all of that.
  savePathState() {
    localStorage.setItem('soundmap_active_path', JSON.stringify({ id: this.activePathId, seq: this.pathSeq }));
  }

  restorePathState() {
    const raw = localStorage.getItem('soundmap_active_path');
    if (!raw) return;
    try {
      const { id, seq } = JSON.parse(raw);
      if (!id) return;
      this.activePathId = id;
      this.pathSeq = seq || 0;
      document.getElementById('pathIdle').classList.add('hidden');
      document.getElementById('pathActive').classList.remove('hidden');
      document.getElementById('pathCount').textContent = String(this.pathSeq);
    } catch (err) {
      localStorage.removeItem('soundmap_active_path');
    }
  }

  openLightbox(src) {
    document.getElementById('lightboxImg').src = src;
    document.getElementById('lightbox').classList.remove('hidden');
  }

  closeLightbox() {
    document.getElementById('lightbox').classList.add('hidden');
  }

  switchTab(tab) {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.querySelectorAll('.tab-content').forEach((c) => c.classList.toggle('active', c.id === `${tab}Tab`));
    history.replaceState(null, '', '#' + tab);

    if (tab === 'map' && !this.mapMounted) {
      this.mapMounted = true;
      this.initMap();
    }
  }

  async toggleRecording() {
    if (this.isRecording) {
      await this.stopRecording();
      return;
    }

    const btn = document.getElementById('recordBtn');
    const label = document.getElementById('recordBtnLabel');
    try {
      if (!this.processor) {
        this.processor = new AudioProcessor(document.getElementById('fftCanvas'));
        await this.processor.init();
      }
      this.resetRecordUI();
      await this.processor.startRecording();
      this.processor.startVisualization();
      this.isRecording = true;
      this.recordStart = Date.now();
      label.textContent = 'Recording — tap to stop';
      btn.classList.add('recording');
      document.getElementById('recordTimer').classList.remove('hidden');
      this.timerInterval = setInterval(() => this.updateTimer(), 200);
      this.recordTimeout = setTimeout(() => this.stopRecording(), SAFETY_MAX_RECORD_MS);
    } catch (err) {
      console.error(err);
      label.textContent = 'Tap to record';
      alert('Could not access the microphone — check your browser/site permissions and try again.');
    }
  }

  updateTimer() {
    const seconds = Math.floor((Date.now() - this.recordStart) / 1000);
    document.getElementById('recordTimer').textContent = `${seconds}s`;
  }

  async stopRecording() {
    if (!this.isRecording) return;
    clearTimeout(this.recordTimeout);
    clearInterval(this.timerInterval);
    this.isRecording = false;

    const btn = document.getElementById('recordBtn');
    document.getElementById('recordBtnLabel').textContent = 'Tap to record';
    btn.classList.remove('recording');
    document.getElementById('recordTimer').classList.add('hidden');

    this.recordedBlob = await this.processor.stopRecording();
    this.processor.stopVisualization();
    this.sonogramBlob = await this.processor.getSonogramBlob();

    const suggested = this.processor.suggestTag();
    if (suggested) {
      document.getElementById('customTag').placeholder = `Add your own tag (e.g. "${suggested}")`;
    }

    document.getElementById('reviewAudio').src = URL.createObjectURL(this.recordedBlob);
    document.getElementById('reviewPanel').classList.remove('hidden');
  }

  onPhotoChosen(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    this.photoBlob = file;
    const preview = document.getElementById('photoPreview');
    preview.src = URL.createObjectURL(file);
    preview.classList.remove('hidden');
    document.getElementById('photoLabel').textContent = 'Change photo';
  }

  resetRecordUI() {
    this.recordedBlob = null;
    this.sonogramBlob = null;
    this.photoBlob = null;
    this.selectedTags.clear();
    this.customTags = [];
    document.querySelectorAll('.tag-chip.selected').forEach((c) => c.classList.remove('selected'));
    document.getElementById('customTagsPicker').innerHTML = '';
    document.getElementById('customTag').value = '';
    document.getElementById('photoInput').value = '';
    document.getElementById('photoPreview').classList.add('hidden');
    document.getElementById('photoLabel').textContent = 'Add a photo (optional)';
    document.getElementById('uploadStatus').textContent = '';
    document.getElementById('uploadStatus').classList.remove('error');
    document.getElementById('reviewPanel').classList.add('hidden');
  }

  async addToMap() {
    const statusEl = document.getElementById('uploadStatus');
    if (!this.recordedBlob || !this.sonogramBlob) return;

    if (!isConfigured) {
      statusEl.textContent = "Can't upload yet — Supabase isn't configured (see config.js).";
      statusEl.classList.add('error');
      return;
    }

    this.addCustomTag(); // catch anything left un-added in the input
    const tags = [...this.selectedTags, ...this.customTags];

    statusEl.classList.remove('error');
    statusEl.textContent = 'Finding your location…';

    let position;
    try {
      position = await this.getPosition();
    } catch (err) {
      statusEl.textContent = "Couldn't get your location — check location permissions and try again.";
      statusEl.classList.add('error');
      return;
    }

    statusEl.textContent = 'Uploading…';
    const btn = document.getElementById('addToMapBtn');
    btn.disabled = true;

    try {
      const id = crypto.randomUUID();
      const audioExt = this.recordedBlob.type.includes('mp4') ? 'm4a' : (this.recordedBlob.type.includes('ogg') ? 'ogg' : 'webm');

      const audioPath = `audio/${id}.${audioExt}`;
      const sonogramPath = `sonograms/${id}.png`;
      const photoPath = this.photoBlob ? `photos/${id}.${(this.photoBlob.type.split('/')[1] || 'jpg')}` : null;

      const uploads = [
        supabase.storage.from(BUCKET).upload(audioPath, this.recordedBlob, { contentType: this.recordedBlob.type }),
        supabase.storage.from(BUCKET).upload(sonogramPath, this.sonogramBlob, { contentType: 'image/png' }),
      ];
      if (photoPath) {
        uploads.push(supabase.storage.from(BUCKET).upload(photoPath, this.photoBlob, { contentType: this.photoBlob.type }));
      }

      const results = await Promise.all(uploads);
      results.forEach((r) => { if (r.error) throw r.error; });

      const audioUrl = supabase.storage.from(BUCKET).getPublicUrl(audioPath).data.publicUrl;
      const sonogramUrl = supabase.storage.from(BUCKET).getPublicUrl(sonogramPath).data.publicUrl;
      const photoUrl = photoPath ? supabase.storage.from(BUCKET).getPublicUrl(photoPath).data.publicUrl : null;

      const pathSeq = this.activePathId ? this.pathSeq : null;
      const { error: insertError } = await supabase.from('sounds').insert({
        id, tags, lat: position.lat, lng: position.lng,
        audio_url: audioUrl, sonogram_url: sonogramUrl, photo_url: photoUrl,
        path_id: this.activePathId, path_seq: pathSeq,
      });
      if (insertError) throw insertError;

      if (this.activePathId) {
        this.pathSeq += 1;
        this.savePathState();
        document.getElementById('pathCount').textContent = String(this.pathSeq);
        statusEl.textContent = 'Added to your path — ready for the next sound.';
        setTimeout(() => this.resetRecordUI(), 900);
      } else {
        statusEl.textContent = 'Added! Opening the map…';
        setTimeout(() => {
          this.resetRecordUI();
          this.switchTab('map');
          if (this.map) this.map.setView([position.lat, position.lng], Math.max(this.map.getZoom(), 15));
        }, 700);
      }
    } catch (err) {
      console.error(err);
      const detail = (err && (err.message || err.error_description)) || 'unknown error';
      statusEl.textContent = `Upload failed: ${detail}`;
      statusEl.classList.add('error');
    } finally {
      btn.disabled = false;
    }
  }

  getPosition() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) { reject(new Error('no geolocation')); return; }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
        reject,
        { enableHighAccuracy: true, timeout: 10000 }
      );
    });
  }

  initMap() {
    this.map = L.map('leafletMap').setView([20, 0], 2);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(this.map);
    this.markersLayer = L.layerGroup().addTo(this.map);

    this.getPosition().then((pos) => {
      this.map.setView([pos.lat, pos.lng], 16);
    }).catch(() => {});

    if (isConfigured) {
      this.loadSounds();
      this.subscribeToNewSounds();
    }
  }

  async onAreaSearch(e) {
    e.preventDefault();
    const input = document.getElementById('areaSearchInput');
    const statusEl = document.getElementById('areaSearchStatus');
    const query = input.value.trim();
    if (!query) return;

    statusEl.classList.remove('hidden', 'error');
    statusEl.textContent = 'Searching…';

    try {
      const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(query)}`;
      const res = await fetch(url, { headers: { Accept: 'application/json' } });
      const results = await res.json();
      if (!results.length) {
        statusEl.textContent = `Couldn't find "${query}".`;
        statusEl.classList.add('error');
        return;
      }
      const { lat, lon } = results[0];
      this.map.setView([parseFloat(lat), parseFloat(lon)], 13);
      statusEl.classList.add('hidden');
    } catch (err) {
      console.error(err);
      statusEl.textContent = 'Search failed — check your connection and try again.';
      statusEl.classList.add('error');
    }
  }

  async loadSounds() {
    const { data, error } = await supabase.from('sounds').select('*').order('created_at', { ascending: true });
    if (error) { console.error(error); return; }
    data.forEach((row) => this.addSound(row));
  }

  subscribeToNewSounds() {
    supabase
      .channel('sounds-inserts')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'sounds' }, (payload) => {
        this.addSound(payload.new);
      })
      .subscribe();
  }

  addSound(row) {
    this.addMarker(row);
    if (row.path_id) this.addToPathLine(row);
  }

  // Deterministic color per path, so the same journey is always the same
  // color and different contributors' paths read as distinct crossing lines.
  colorForPath(pathId) {
    let hash = 0;
    for (let i = 0; i < pathId.length; i++) hash = (hash * 31 + pathId.charCodeAt(i)) | 0;
    const hue = Math.abs(hash) % 360;
    return `hsl(${hue}, 55%, 40%)`;
  }

  addToPathLine(row) {
    if (!this.pathPoints.has(row.path_id)) this.pathPoints.set(row.path_id, []);
    const points = this.pathPoints.get(row.path_id);
    points.push({ seq: row.path_seq || 0, lat: row.lat, lng: row.lng });
    points.sort((a, b) => a.seq - b.seq);

    const latlngs = points.map((p) => [p.lat, p.lng]);
    const color = this.colorForPath(row.path_id);

    if (this.pathLines.has(row.path_id)) {
      this.pathLines.get(row.path_id).setLatLngs(latlngs);
    } else if (latlngs.length > 1) {
      const line = L.polyline(latlngs, { color, weight: 3, opacity: 0.75 }).addTo(this.markersLayer);
      this.pathLines.set(row.path_id, line);
    }
  }

  addMarker(row) {
    const color = row.path_id ? this.colorForPath(row.path_id) : null;
    const dotStyle = color ? ` style="background:${color}"` : '';
    const icon = L.divIcon({ className: '', html: `<div class="sound-dot"${dotStyle}></div>`, iconSize: [18, 18] });
    const marker = L.marker([row.lat, row.lng], { icon }).addTo(this.markersLayer);
    const tagsHtml = (row.tags || []).map((t) => `<span>${t}</span>`).join('');
    const photoHtml = row.photo_url ? `<img src="${row.photo_url}" alt="photo" data-full="${row.photo_url}">` : '';
    const pathBadge = row.path_id ? '<div class="pin-path-badge">🧵 Part of a listening path</div>' : '';
    marker.bindPopup(`
      <div class="pin-popup">
        ${photoHtml}
        <img src="${row.sonogram_url}" alt="sonogram" data-full="${row.sonogram_url}">
        <div class="pin-tags">${tagsHtml}</div>
        ${pathBadge}
        <audio controls src="${row.audio_url}"></audio>
      </div>
    `, { maxWidth: 260 });

    marker.on('popupopen', (e) => {
      e.popup.getElement().querySelectorAll('img[data-full]').forEach((img) => {
        img.addEventListener('click', () => this.openLightbox(img.dataset.full));
      });
    });
  }
}

const app = new App();
app.init();
