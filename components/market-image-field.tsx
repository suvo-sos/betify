"use client";

import { useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Cancel01Icon,
  Image01Icon,
  Link01Icon,
  Upload01Icon,
} from "@hugeicons/core-free-icons";
import { HugeIcon } from "@/components/huge-icon";
import {
  isProbablyImageUrl,
  normalizeImageUrl,
  uploadMarketImage,
} from "@/lib/market-image";

/**
 * The image picker in the create-market dialogs (Predictions + Belief).
 * Optional, at most one image per market, two ways to add it:
 * (a) upload a file from the phone → stored on Cloudinary (unsigned
 * preset "Betify" on cloud q62ygkna; until the preset exists in the
 * Cloudinary dashboard the dialog says so instead of failing
 * silently),
 * (b) paste an image link → previewed, then used as-is.
 * The chosen URL is reported via onChange; null clears it.
 */
export function MarketImageField({
  value,
  onChange,
  disabled,
}: {
  value: string | null;
  onChange: (url: string | null) => void;
  disabled?: boolean;
}) {
  const [mode, setMode] = useState<"upload" | "link">("upload");
  const [linkInput, setLinkInput] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  async function onFilePicked(file: File | undefined) {
    if (!file) return;
    setUploadError(null);
    setUploading(true);
    try {
      const res = await uploadMarketImage(file);
      if (res.ok) {
        onChange(res.url);
      } else {
        setUploadError(res.error);
      }
    } finally {
      setUploading(false);
      // Reset the input so picking the same file again still fires.
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  const linkOk = isProbablyImageUrl(linkInput);

  return (
    <div>
      <label className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <HugeIcon icon={Image01Icon} size={12} />
        Cover image (optional)
      </label>
      {value ? (
        <div className="mb-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={value}
            alt="Market cover preview"
            draggable={false}
            className="h-28 w-full rounded-lg object-cover"
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mt-1 h-7 px-2 text-xs"
            disabled={disabled}
            onClick={() => {
              onChange(null);
              setLinkInput("");
            }}
          >
            <HugeIcon icon={Cancel01Icon} size={13} />
            Remove image
          </Button>
        </div>
      ) : null}
      <div className="mb-2 flex gap-1.5">
        <Button
          type="button"
          variant={mode === "upload" ? "default" : "outline"}
          size="sm"
          className="h-7 flex-1 text-xs"
          disabled={disabled}
          onClick={() => setMode("upload")}
        >
          <HugeIcon icon={Upload01Icon} size={13} />
          Upload
        </Button>
        <Button
          type="button"
          variant={mode === "link" ? "default" : "outline"}
          size="sm"
          className="h-7 flex-1 text-xs"
          disabled={disabled}
          onClick={() => setMode("link")}
        >
          <HugeIcon icon={Link01Icon} size={13} />
          Paste link
        </Button>
      </div>
      {mode === "upload" ? (
        <>
          <input
            ref={fileRef}
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            className="hidden"
            disabled={disabled || uploading}
            onChange={(e) => void onFilePicked(e.target.files?.[0])}
          />
          <Button
            type="button"
            variant="outline"
            className="h-9 w-full text-sm"
            disabled={disabled || uploading}
            onClick={() => fileRef.current?.click()}
          >
            {uploading ? (
              <Loader2Icon className="size-4 animate-spin" />
            ) : (
              <HugeIcon icon={Upload01Icon} size={15} />
            )}
            {uploading ? "Uploading…" : "Choose an image from your phone"}
          </Button>
          {uploadError ? (
            <p className="mt-1 text-sm text-destructive">{uploadError}</p>
          ) : null}
          <p className="mt-1 text-xs text-muted-foreground">
            JPG, PNG, WebP or GIF, under 5 MB. Stored on Cloudinary.
          </p>
        </>
      ) : (
        <>
          <div className="flex gap-2">
            <Input
              value={linkInput}
              onChange={(e) => setLinkInput(e.target.value)}
              placeholder="https://…/image.jpg"
              inputMode="url"
              disabled={disabled}
              maxLength={500}
            />
            <Button
              type="button"
              variant="outline"
              className="shrink-0"
              disabled={disabled || !linkOk}
              onClick={() => {
                const url = normalizeImageUrl(linkInput);
                if (url) onChange(url);
              }}
            >
              Use image
            </Button>
          </div>
          {!linkOk && linkInput.trim() ? (
            <p className="mt-1 text-xs text-muted-foreground">
              That doesn&apos;t look like an image link — use a URL ending
              in .jpg, .png or .webp (Cloudinary links always work).
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
