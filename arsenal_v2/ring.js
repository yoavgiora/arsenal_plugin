// The offscreen document of the extension. The service worker opens it with
// the ring's name in the address (ring.html?ring=win); it plays that ring and
// closes itself when the last note has ended.

// The three rings, told apart by ear: a quick rising chime when the tickets
// are in the basket, a slow falling buzz when the session ends without
// tickets, and a fast high trill, like a phone, when the waiting room's bot
// check needs your click on "Join waiting Room".
// The notes, in hertz, play one after the other; the phrase plays `rounds`
// times with a gap between rounds.
const RINGS = {
  win: {
    wave: "triangle",
    notes: [523.25, 659.25, 783.99, 1046.5],
    noteSeconds: 0.16,
    gapSeconds: 0.25,
    rounds: 3,
    volume: 0.6,
  },
  ended: {
    wave: "sawtooth",
    notes: [392.0, 311.13, 233.08],
    noteSeconds: 0.4,
    gapSeconds: 0.4,
    rounds: 2,
    volume: 0.3,
  },
  rejoin: {
    wave: "square",
    notes: [1318.51, 987.77, 1318.51, 987.77, 1318.51, 987.77],
    noteSeconds: 0.08,
    gapSeconds: 0.35,
    rounds: 4,
    volume: 0.25,
  },
};

playRing(new URLSearchParams(location.search).get("ring"));

function playRing(kind) {
  const ring = RINGS[kind];
  if (!ring) {
    console.error(`Arsenal extension: there is no ring named "${kind}"`);
    window.close();
    return;
  }

  const audio = new AudioContext();
  const roundSeconds = ring.notes.length * ring.noteSeconds + ring.gapSeconds;
  let lastNote = null;
  for (let round = 0; round < ring.rounds; round += 1) {
    ring.notes.forEach((hertz, index) => {
      const start = audio.currentTime + round * roundSeconds + index * ring.noteSeconds;
      const end = start + ring.noteSeconds;
      const oscillator = audio.createOscillator();
      const volume = audio.createGain();
      oscillator.type = ring.wave;
      oscillator.frequency.value = hertz;
      // Each note fades out, so the notes are heard apart and do not click.
      volume.gain.setValueAtTime(ring.volume, start);
      volume.gain.exponentialRampToValueAtTime(0.001, end);
      oscillator.connect(volume).connect(audio.destination);
      oscillator.start(start);
      oscillator.stop(end);
      lastNote = oscillator;
    });
  }
  lastNote.onended = () => window.close();
}
