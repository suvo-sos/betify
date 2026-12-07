/**
 * Market images: upload to Cloudinary + pasted-link helpers.
 *
 * Uploads go straight from the browser to Cloudinary's unsigned upload
 * endpoint (cloud q62ygkna, preset "Betify") — no Worker
 * route, no API key in the app. The preset must exist in the Cloudinary
 * dashboard (Settings → Upload → Upload presets, Unsigned, folder
 * betify/markets); until it does, Cloudinary answers "Upload preset
 * not found" and the dialog says so plainly instead of failing
 * silently. (Cloudflare's own storage was tried first and dropped:
 * enabling it demands a credit card on the account.)
 */

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const ALLOWED_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
const CLOUDINARY_UPLOAD_URL =
  "https://api.cloudinary.com/v1_1/q62ygkna/image/upload";
const CLOUDINARY_PRESET = "Betify";

/** Upload a file to Cloudinary (unsigned preset). Returns the secure
 * URL, or a human-readable error (never throws). */
export async function uploadMarketImage(
  file: File,
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  if (!ALLOWED_TYPES.includes(file.type)) {
    return { ok: false, error: "Use a JPG, PNG, WebP or GIF image." };
  }
  if (file.size > MAX_IMAGE_BYTES) {
    return { ok: false, error: "Image must be under 5 MB." };
  }
  const form = new FormData();
  form.append("file", file);
  form.append("upload_preset", CLOUDINARY_PRESET);
  let res: Response;
  try {
    res = await fetch(CLOUDINARY_UPLOAD_URL, { method: "POST", body: form });
  } catch {
    return { ok: false, error: "Upload failed — check your connection and try again." };
  }
  const data = (await res.json().catch(() => null)) as {
    secure_url?: string;
    error?: { message?: string };
  } | null;
  if (!res.ok || !data?.secure_url) {
    const message = data?.error?.message ?? "";
    if (/preset/i.test(message)) {
      return {
        ok: false,
        error: "Image uploads are not set up yet — the Cloudinary upload preset is missing.",
      };
    }
    return { ok: false, error: message || "Upload failed — try again." };
  }
  return { ok: true, url: data.secure_url };
}

/** True when the string looks like a usable image URL: http(s), and
 * either a Cloudinary URL (always OK) or a common image extension. */
export function isProbablyImageUrl(raw: string): boolean {
  const url = raw.trim();
  if (!/^https?:\/\//i.test(url)) return false;
  if (/res\.cloudinary\.com/i.test(url)) return true;
  return /\.(jpe?g|png|webp|gif|avif|svg)(\?|#|$)/i.test(url);
}

/** Trim + cap a pasted URL; null when it is not an http(s) URL. */
export function normalizeImageUrl(raw: string): string | null {
  const url = raw.trim().slice(0, 500);
  if (!/^https?:\/\//i.test(url)) return null;
  return url;
}
