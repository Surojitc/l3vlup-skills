import { inflateRawSync } from 'node:zlib';

/**
 * The zip files hold one text member. Node ships an inflater but no zip reader,
 * so this walks the central directory rather than adding a dependency for one
 * archive shape: find the end-of-central-directory record, take the first
 * entry, and inflate it where it sits.
 */
export function unzipFirst(buf) {
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (eocd < 0) throw new Error('not a zip');
  const cd = buf.readUInt32LE(eocd + 16);
  if (buf.readUInt32LE(cd) !== 0x02014b50) throw new Error('no central directory');
  const method = buf.readUInt16LE(cd + 10);
  const compressed = buf.readUInt32LE(cd + 20);
  const local = buf.readUInt32LE(cd + 42);
  if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error('no local header');
  const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  const body = buf.subarray(start, start + compressed);
  if (method === 0) return body.toString('latin1');
  if (method === 8) return inflateRawSync(body).toString('latin1');
  throw new Error(`compression method ${method}`);
}
