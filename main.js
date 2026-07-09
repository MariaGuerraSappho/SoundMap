import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { AudioProcessor } from './audio-processor.js';
import { SUPABASE_URL, SUPABASE_ANON_KEY, BUCKET } from './config.js';

const TAGS = [
  'talk / speech', 'applause', 'chatter', 'music', 'footsteps',
  'mechanical / AV', 'outdoor', 'quiet', 'coffee break', 'crowd',
];

const isConfigured = SUPABASE_URL && SUPABASE_ANON_KEY && !SUPABASE_URL.startsWith('YOUR_');
const supabase = isConfigured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const MAX_RECORD_MS = 15000;

class App {
  constructor() {
    this.processor = null;
    this.isRecording = false;
    this.recordTimeout = null;
    this.recordStart = 0;
    this.timerInterval = null;

    this.recordedBlob = null;
    this.sonogramBlob = null;
    this.selectedTags = new Set();

    this.map = null;
    this.mapMounted = false;
    this.markersLayer = null;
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

    this.renderTagPicker();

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
      btn.textContent = 'Tap to stop';
      btn.classList.add('recording');
      document.getElementById('recordTimer').classList.remove('hidden');
      this.timerInterval = setInterval(() => this.updateTimer(), 200);
      this.recordTimeout = setTimeout(() => this.stopRecording(), MAX_RECORD_MS);
    } catch (err) {
      console.error(err);
      document.getElementById('recordHint').textContent = 'Could not access the microphone — check permissions.';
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
    btn.textContent = 'Tap to record';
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

  resetRecordUI() {
    this.recordedBlob = null;
    this.sonogramBlob = null;
    this.selectedTags.clear();
    document.querySelectorAll('.tag-chip.selected').forEach((c) => c.classList.remove('selected'));
    document.getElementById('customTag').value = '';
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

    const customTag = document.getElementById('customTag').value.trim();
    const tags = [...this.selectedTags];
    if (customTag) tags.push(customTag);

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

      const [audioUpload, sonogramUpload] = await Promise.all([
        supabase.storage.from(BUCKET).upload(audioPath, this.recordedBlob, { contentType: this.recordedBlob.type }),
        supabase.storage.from(BUCKET).upload(sonogramPath, this.sonogramBlob, { contentType: 'image/png' }),
      ]);
      if (audioUpload.error) throw audioUpload.error;
      if (sonogramUpload.error) throw sonogramUpload.error;

      const audioUrl = supabase.storage.from(BUCKET).getPublicUrl(audioPath).data.publicUrl;
      const sonogramUrl = supabase.storage.from(BUCKET).getPublicUrl(sonogramPath).data.publicUrl;

      const { error: insertError } = await supabase.from('sounds').insert({
        id, tags, lat: position.lat, lng: position.lng,
        audio_url: audioUrl, sonogram_url: sonogramUrl,
      });
      if (insertError) throw insertError;

      statusEl.textContent = 'Added! Opening the map…';
      setTimeout(() => {
        this.resetRecordUI();
        this.switchTab('map');
        if (this.map) this.map.setView([position.lat, position.lng], Math.max(this.map.getZoom(), 15));
      }, 700);
    } catch (err) {
      console.error(err);
      statusEl.textContent = 'Upload failed — check your connection and try again.';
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

  async loadSounds() {
    const { data, error } = await supabase.from('sounds').select('*').order('created_at', { ascending: true });
    if (error) { console.error(error); return; }
    data.forEach((row) => this.addMarker(row));
  }

  subscribeToNewSounds() {
    supabase
      .channel('sounds-inserts')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'sounds' }, (payload) => {
        this.addMarker(payload.new);
      })
      .subscribe();
  }

  addMarker(row) {
    const icon = L.divIcon({ className: '', html: '<div class="sound-dot"></div>', iconSize: [18, 18] });
    const marker = L.marker([row.lat, row.lng], { icon }).addTo(this.markersLayer);
    const tagsHtml = (row.tags || []).map((t) => `<span>${t}</span>`).join('');
    marker.bindPopup(`
      <div class="pin-popup">
        <img src="${row.sonogram_url}" alt="sonogram">
        <div class="pin-tags">${tagsHtml}</div>
        <audio controls src="${row.audio_url}"></audio>
      </div>
    `);
  }
}

const app = new App();
app.init();
