/**
 * Fast (~30 ms) partial SHA-256 local media file fingerprinting for Mode A Zero-Upload Hash-Match.
 * Hashes: first 2 MB + middle 2 MB + last 2 MB + exact 64-bit byte length via Web Crypto API.
 */
import type { LocalFileFingerprint } from '../types';

export const FINGERPRINT_SLICE_BYTES = 2 * 1024 * 1024; // 2 MiB per sample window

function bufferToHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

async function readBlobSlice(blob: Blob, start: number, end: number): Promise<Uint8Array> {
  const clampedStart = Math.max(0, Math.min(start, blob.size));
  const clampedEnd = Math.max(clampedStart, Math.min(end, blob.size));
  if (clampedEnd <= clampedStart) {
    return new Uint8Array(0);
  }
  const slice = blob.slice(clampedStart, clampedEnd);
  if (typeof slice.arrayBuffer === 'function') {
    const buffer = await slice.arrayBuffer();
    return new Uint8Array(buffer);
  }
  const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(reader.result);
      } else {
        reject(new Error('FileReader did not produce an ArrayBuffer.'));
      }
    };
    reader.onerror = () => {
      reject(reader.error ?? new Error('Failed to read blob slice via FileReader.'));
    };
    reader.readAsArrayBuffer(slice);
  });
  return new Uint8Array(buffer);
}

/**
 * Compute a fast deterministic partial SHA-256 fingerprint of a local File/Blob without reading the entire file.
 */
export async function computeFileFingerprint(
  file: File | Blob,
  fileName?: string,
  sampleBytesPerSlice = FINGERPRINT_SLICE_BYTES,
): Promise<LocalFileFingerprint> {
  const size = file.size;

  const firstEnd = Math.min(size, sampleBytesPerSlice);
  const midStart = Math.max(0, Math.floor(size / 2) - Math.floor(sampleBytesPerSlice / 2));
  const midEnd = Math.min(size, midStart + sampleBytesPerSlice);
  const lastStart = Math.max(0, size - sampleBytesPerSlice);

  const [firstChunk, midChunk, lastChunk] = await Promise.all([
    readBlobSlice(file, 0, firstEnd),
    size > sampleBytesPerSlice
      ? readBlobSlice(file, midStart, midEnd)
      : Promise.resolve(new Uint8Array(0)),
    size > sampleBytesPerSlice
      ? readBlobSlice(file, lastStart, size)
      : Promise.resolve(new Uint8Array(0)),
  ]);

  // 8-byte little-endian byte length header
  const sizeBytes = new Uint8Array(8);
  const sizeView = new DataView(sizeBytes.buffer);
  const low = size >>> 0;
  const high = Math.floor(size / 0x1_0000_0000) >>> 0;
  sizeView.setUint32(0, low, true);
  sizeView.setUint32(4, high, true);

  const totalLength = sizeBytes.length + firstChunk.length + midChunk.length + lastChunk.length;
  const combined = new Uint8Array(totalLength);
  let offset = 0;
  combined.set(sizeBytes, offset);
  offset += sizeBytes.length;
  combined.set(firstChunk, offset);
  offset += firstChunk.length;
  combined.set(midChunk, offset);
  offset += midChunk.length;
  combined.set(lastChunk, offset);

  const digest = await crypto.subtle.digest('SHA-256', combined.buffer);

  return {
    fileName: fileName ?? ('name' in file ? file.name : 'local-media'),
    byteLength: size,
    mimeType: file.type || 'video/mp4',
    partialSha256Hex: bufferToHex(digest),
    sampleBytesPerSlice,
  };
}

/**
 * Verify whether a local File matches an expected `LocalFileFingerprint` (fast byte-length rejection first).
 */
export async function verifyFileFingerprint(
  file: File | Blob,
  expected: Pick<LocalFileFingerprint, 'partialSha256Hex'> & {
    byteLength?: number;
    sampleBytesPerSlice?: number;
  },
): Promise<boolean> {
  if (typeof expected.byteLength === 'number' && file.size !== expected.byteLength) {
    return false;
  }
  const actual = await computeFileFingerprint(
    file,
    undefined,
    expected.sampleBytesPerSlice ?? FINGERPRINT_SLICE_BYTES,
  );
  return actual.partialSha256Hex.toLowerCase() === expected.partialSha256Hex.trim().toLowerCase();
}
