import { createHmac, timingSafeEqual } from "node:crypto";

function getRequiredEnv(name: string): string {
  const value = process.env[name];

  if (!value) {
    throw new Error(`Missing environment variable: ${name}`);
  }

  return value;
}

function getCompactFragmentId(fragmentId: string): string {
  const compactId = fragmentId.replace(/-/g, "").toLowerCase();

  if (!/^[0-9a-f]{32}$/.test(compactId)) {
    throw new Error("Invalid fragment ID");
  }

  return compactId;
}

function createSignature(compactId: string): string {
  const secret = getRequiredEnv("PREVIEW_SIGNING_SECRET");

  return createHmac("sha256", secret)
    .update(compactId)
    .digest("hex")
    .slice(0, 24);
}

/**
 * Creates a signed preview URL on Nova0's isolated preview hostname.
 */
export function createPreviewUrl(fragmentId: string): string {
  const compactId = getCompactFragmentId(fragmentId);
  const signature = createSignature(compactId);

  const baseUrl = new URL(getRequiredEnv("PREVIEW_BASE_URL"));

  if (!["http:", "https:"].includes(baseUrl.protocol)) {
    throw new Error("PREVIEW_BASE_URL must use HTTP or HTTPS");
  }

  // One DNS label: 32-character ID + hyphen + 24-character signature.
  baseUrl.hostname = `${compactId}-${signature}.${baseUrl.hostname}`;

  baseUrl.pathname = "/";
  baseUrl.search = "";
  baseUrl.hash = "";

  return baseUrl.toString();
}

/**
 * Converts the compact UUID in the preview hostname back to a UUID.
 */
export function decodePreviewFragmentId(
  compactId: string
): string | null {
  if (!/^[0-9a-f]{32}$/i.test(compactId)) {
    return null;
  }

  const id = compactId.toLowerCase();

  return [
    id.slice(0, 8),
    id.slice(8, 12),
    id.slice(12, 16),
    id.slice(16, 20),
    id.slice(20, 32),
  ].join("-");
}

/**
 * Verifies that the preview URL was signed by Nova0.
 */
export function verifyPreviewSignature(
  compactId: string,
  signature: string
): boolean {
  if (!/^[0-9a-f]{32}$/i.test(compactId)) {
    return false;
  }

  if (!/^[0-9a-f]{24}$/i.test(signature)) {
    return false;
  }

  try {
    const expected = Buffer.from(
      createSignature(compactId.toLowerCase()),
      "hex"
    );

    const actual = Buffer.from(signature.toLowerCase(), "hex");

    if (expected.length !== actual.length) {
      return false;
    }

    return timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}
