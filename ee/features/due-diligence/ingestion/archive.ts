import { inflateRawSync } from "node:zlib";

/** Bounded, in-memory OOXML reader. Never extracts paths or evaluates macros. */
export function readOfficeArchive(bytes: Uint8Array): Map<string, Buffer> {
  const input = Buffer.from(bytes);
  if (input.length < 22) throw new Error("Invalid Office archive");
  let end = -1;
  for (
    let i = input.length - 22;
    i >= Math.max(0, input.length - 65_557);
    i--
  ) {
    if (
      input.readUInt32LE(i) === 0x06054b50 &&
      i + 22 + input.readUInt16LE(i + 20) === input.length
    ) {
      end = i;
      break;
    }
  }
  if (end < 0 || input.readUInt16LE(end + 4) || input.readUInt16LE(end + 6)) {
    throw new Error("Unsupported multipart Office archive");
  }
  const count = input.readUInt16LE(end + 10);
  const directorySize = input.readUInt32LE(end + 12);
  const directoryStart = input.readUInt32LE(end + 16);
  let offset = directoryStart;
  if (
    count > 5000 ||
    count !== input.readUInt16LE(end + 8) ||
    directoryStart + directorySize !== end
  ) {
    throw new Error("Office archive exceeds safe limits");
  }
  const entries = new Map<string, Buffer>();
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > end || input.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error("Invalid Office archive directory");
    }
    const flags = input.readUInt16LE(offset + 8);
    const method = input.readUInt16LE(offset + 10);
    const crc = input.readUInt32LE(offset + 16);
    const packed = input.readUInt32LE(offset + 20);
    const unpacked = input.readUInt32LE(offset + 24);
    const nameSize = input.readUInt16LE(offset + 28);
    const extraSize = input.readUInt16LE(offset + 30);
    const commentSize = input.readUInt16LE(offset + 32);
    const local = input.readUInt32LE(offset + 42);
    const nameEnd = offset + 46 + nameSize;
    if (nameEnd + extraSize + commentSize > end)
      throw new Error("Invalid Office entry");
    const name = input.subarray(offset + 46, nameEnd).toString("utf8");
    offset = nameEnd + extraSize + commentSize;
    if (flags & 1 || ![0, 8].includes(method))
      throw new Error("Encrypted/unsupported Office entry");
    if (
      !name ||
      name.startsWith("/") ||
      name.includes("\\") ||
      name.includes("\0") ||
      name.includes("\ufffd") ||
      name.split("/").some((segment) => segment === ".." || segment === ".") ||
      entries.has(name)
    ) {
      throw new Error("Unsafe or duplicate Office entry");
    }
    total += unpacked;
    if (
      unpacked > 16_000_000 ||
      total > 50_000_000 ||
      unpacked / Math.max(1, packed) > 200
    ) {
      throw new Error("Office archive decompression limit exceeded");
    }
    if (
      local + 30 > directoryStart ||
      input.readUInt32LE(local) !== 0x04034b50
    ) {
      throw new Error("Invalid Office local entry");
    }
    const start =
      local +
      30 +
      input.readUInt16LE(local + 26) +
      input.readUInt16LE(local + 28);
    if (
      start > directoryStart ||
      input
        .subarray(local + 30, local + 30 + input.readUInt16LE(local + 26))
        .toString("utf8") !== name ||
      input.readUInt16LE(local + 8) !== method ||
      input.readUInt16LE(local + 6) !== flags
    )
      throw new Error("Office entry metadata mismatch");
    if (start + packed > directoryStart)
      throw new Error("Truncated Office entry");
    const compressed = input.subarray(start, start + packed);
    const data =
      method === 0
        ? Buffer.from(compressed)
        : inflateRawSync(compressed, { maxOutputLength: 16_000_000 });
    if (data.length !== unpacked || crc32(data) !== crc)
      throw new Error("Office entry integrity check failed");
    if (/vbaProject\.bin$|activeX\//i.test(name))
      throw new Error("Active Office content is not supported");
    if (
      /\.(?:xml|rels)$/i.test(name) &&
      /<!DOCTYPE|<!ENTITY/i.test(data.toString("utf8"))
    )
      throw new Error("Office XML entities are not supported");
    entries.set(name, data);
  }
  if (offset !== end)
    throw new Error("Office archive directory length mismatch");
  return entries;
}

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
