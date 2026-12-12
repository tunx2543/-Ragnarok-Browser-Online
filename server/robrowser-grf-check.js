const REQUIRED_ARCHIVES = ["data.grf", "official_data.grf"];
const GRF_SIGNATURE = "Master of Magic";
const SUPPORTED_VERSIONS = new Set([0x200, 0x300]);

async function readBody(body) {
  if (body && typeof body.transformToByteArray === "function") {
    return Buffer.from(await body.transformToByteArray());
  }
  if (Buffer.isBuffer(body)) return body;
  if (body instanceof Uint8Array) return Buffer.from(body);
  if (body && typeof body[Symbol.asyncIterator] === "function") {
    const chunks = [];
    for await (const chunk of body) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  }
  throw new Error("Unsupported Tigris response body");
}

export function inspectGrfHeader(buffer) {
  const header = Buffer.from(buffer);
  if (header.length < 46) {
    return { readable: false, compatible: false, reason: "header_too_small", bytesRead: header.length };
  }
  const zero = header.subarray(0, 16).indexOf(0);
  const signature = header.subarray(0, zero < 0 ? 16 : zero).toString("ascii");
  if (signature !== GRF_SIGNATURE) {
    return { readable: true, compatible: false, reason: "invalid_signature", signature };
  }
  const version = header.readUInt32LE(42);
  return {
    readable: true,
    compatible: SUPPORTED_VERSIONS.has(version),
    reason: SUPPORTED_VERSIONS.has(version) ? null : "unsupported_version",
    signature,
    version,
    versionHex: `0x${version.toString(16).toUpperCase()}`,
    encryption: "not_verified"
  };
}

/**
 * Read only the first 46 bytes of each known archive. This verifies object access and
 * the GRF header without downloading multi-gigabyte files or exposing storage credentials.
 */
export async function checkTigrisGrfArchives(tigris) {
  const results = [];
  let bucket = tigris.config?.bucket || null;
  for (const key of REQUIRED_ARCHIVES) {
    const listing = await tigris.listObjects({ prefix: key });
    bucket = listing.bucket || bucket;
    const object = (listing.objects || []).find(item => item.key === key);
    if (!object) {
      results.push({ key, found: false, readable: false, compatible: false, reason: "object_not_found" });
      continue;
    }
    try {
      const range = await tigris.getObjectRange({ key, start: 0, end: 45 });
      const bytes = await readBody(range.body);
      const header = inspectGrfHeader(bytes);
      results.push({
        key,
        found: true,
        sizeBytes: object.size,
        etag: object.etag || null,
        ...header
      });
    } catch (error) {
      results.push({
        key,
        found: true,
        sizeBytes: object.size,
        readable: false,
        compatible: false,
        reason: "range_read_failed",
        error: error?.name || "Error"
      });
    }
  }
  return {
    bucket,
    checkedBytesPerArchive: 46,
    archives: results,
    allFound: results.every(item => item.found),
    allReadable: results.every(item => item.readable),
    allHeaderCompatible: results.every(item => item.compatible),
    encryptionVerified: false
  };
}
