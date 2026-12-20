// Ce processeur ne reçoit que le micro local. La sortie reste muette.
// L'accumulateur conserve la phase entre blocs, y compris à 44,1 kHz.
class RecordingMicrophone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.phase = this.sum = this.count = this.used = 0;
    this.frame = new Int16Array(3200);
    this.port.onmessage = () => { this.done = true; };
  }
  process(inputs, outputs) {
    if (this.done) return false;
    // Certains moteurs omettent l’entrée d’une piste désactivée. Le canal
    // de sortie, initialisé à zéro, garde alors l'horloge du micro coupé.
    const channel = inputs[0]?.[0] ?? outputs[0]?.[0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i++) {
      this.sum += channel[i];
      this.count++;
      this.phase += 16000;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      this.frame[this.used++] = Math.round(Math.max(-1, Math.min(1, this.sum / this.count)) * 32767);
      this.sum = this.count = 0;
      if (this.used === this.frame.length) {
        this.port.postMessage(this.frame, [this.frame.buffer]);
        this.frame = new Int16Array(3200);
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor('recording-microphone', RecordingMicrophone);
