// Records a short clip and draws a live scrolling spectrogram to a canvas,
// which doubles as the "sonogram" thumbnail once recording stops.
// Adapted from the Listening Playground app's recording engine.
export class AudioProcessor {
  constructor(canvas) {
    this.audioContext = null;
    this.analyser = null;
    this.microphone = null;
    this.mediaRecorder = null;
    this.recordedChunks = [];
    this.animationId = null;
    this.isVisualizing = false;

    this.fftCanvas = canvas;
    this.fftCtx = canvas.getContext('2d');

    this.fftSize = 2048;
    this.bufferLength = this.fftSize / 2;
    this.dataArray = null;
  }

  async init() {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    });

    this.audioContext = new (window.AudioContext || window.webkitAudioContext)();
    this.microphone = this.audioContext.createMediaStreamSource(stream);

    this.analyser = this.audioContext.createAnalyser();
    this.analyser.fftSize = this.fftSize;
    this.analyser.smoothingTimeConstant = 0.8;
    this.bufferLength = this.analyser.frequencyBinCount;
    this.dataArray = new Uint8Array(this.bufferLength);

    this.microphone.connect(this.analyser);

    const mimeType = this._pickSupportedMimeType();
    this.mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.recordedChunks.push(e.data);
    };

    this._resizeCanvas();
  }

  _resizeCanvas() {
    const parent = this.fftCanvas.parentElement || this.fftCanvas;
    this.fftCanvas.width = parent.clientWidth || 300;
    this.fftCanvas.height = parent.clientHeight || 160;
  }

  startVisualization() {
    if (this.isVisualizing) return;
    this.isVisualizing = true;
    this._resizeCanvas();
    // Leave the canvas transparent (showing the stage's own background)
    // rather than painting it solid — a hard-filled canvas made the
    // sonogram look like it was slowly "unfilling" from black as the
    // scroll caught up, instead of just appearing.
    this.fftCtx.clearRect(0, 0, this.fftCanvas.width, this.fftCanvas.height);
    this._visualize();
  }

  stopVisualization() {
    this.isVisualizing = false;
    if (this.animationId) {
      cancelAnimationFrame(this.animationId);
      this.animationId = null;
    }
  }

  _visualize() {
    if (!this.isVisualizing) return;
    this.animationId = requestAnimationFrame(() => this._visualize());
    this.analyser.getByteFrequencyData(this.dataArray);
    this._drawSpectrogramColumn();
  }

  _drawSpectrogramColumn() {
    const ctx = this.fftCtx;
    const canvas = this.fftCanvas;
    const width = canvas.width;
    const height = canvas.height;
    if (width <= 1 || height <= 1) return;

    // Move several pixels per frame (not just 1) so the sonogram fills
    // the stage in a couple of seconds instead of slowly creeping across
    // it over 10+ seconds.
    const shift = Math.min(4, width - 1);
    const imageData = ctx.getImageData(shift, 0, width - shift, height);
    ctx.putImageData(imageData, 0, 0);

    const barHeight = height / this.bufferLength;
    for (let i = 0; i < this.bufferLength; i++) {
      const value = this.dataArray[i];
      const percent = value / 255;
      const hue = percent * 300;
      ctx.fillStyle = `hsl(${hue}, 90%, 70%)`;
      ctx.fillRect(width - shift, height - (i + 1) * barHeight, shift, barHeight + 1);
    }
  }

  async startRecording() {
    this.recordedChunks = [];
    if (this.audioContext.state !== 'running') await this.audioContext.resume();
    if (this.mediaRecorder.state !== 'recording') this.mediaRecorder.start();
  }

  async stopRecording() {
    return new Promise((resolve) => {
      this.mediaRecorder.onstop = () => {
        const type = this.mediaRecorder.mimeType || 'audio/webm';
        resolve(new Blob(this.recordedChunks, { type }));
      };
      if (this.mediaRecorder.state === 'recording') {
        this.mediaRecorder.stop();
      } else {
        resolve(new Blob(this.recordedChunks, { type: this.mediaRecorder.mimeType || 'audio/webm' }));
      }
    });
  }

  _pickSupportedMimeType() {
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/ogg;codecs=opus',
      'audio/mp4',
    ];
    for (const t of candidates) {
      if (window.MediaRecorder && MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(t)) return t;
    }
    return '';
  }

  getSonogramBlob() {
    return new Promise((resolve) => this.fftCanvas.toBlob(resolve, 'image/png'));
  }

  suggestTag() {
    if (!this.dataArray) return null;
    const low = this.dataArray.slice(0, 50).reduce((a, b) => a + b, 0) / 50;
    const mid = this.dataArray.slice(50, 200).reduce((a, b) => a + b, 0) / 150;
    const high = this.dataArray.slice(200, 512).reduce((a, b) => a + b, 0) / 312;
    const max = Math.max(low, mid, high);
    if (max === low) return 'low-rumble';
    if (max === mid) return 'buzzing';
    return 'high-chirp';
  }

  destroy() {
    this.stopVisualization();
    if (this.mediaRecorder && this.mediaRecorder.stream) {
      this.mediaRecorder.stream.getTracks().forEach((t) => t.stop());
    }
    if (this.audioContext) this.audioContext.close();
  }
}
