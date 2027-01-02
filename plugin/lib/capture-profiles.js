export const CAPTURE_PROFILES = {
  codex: {
    tags: ['#codex', '#auto-capture'],
    factType: 'experience',
    mode: 'verbatim',
    metadata: { harness: 'codex', capture: 'codex-turn-v1' },
  },
  dsh: {
    tags: ['#dsh', '#auto-capture'],
    factType: 'experience',
    mode: 'verbatim',
    metadata: { harness: 'dsh', capture: 'dsh-turn-v1' },
  },
};

// Keep client, writer and HTTP protections in sync as more sources are added.
export function captureSource(metadata) {
  return Object.keys(CAPTURE_PROFILES).find(
    (name) => CAPTURE_PROFILES[name].metadata.capture === metadata?.capture,
  );
}
