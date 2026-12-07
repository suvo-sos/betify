"use client";

import { useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
 *
 * Built from shadcn/ui primitives: Label, a ButtonGroup for the
 * Upload / Paste-link switch, a dashed drop zone wrapping the file
 * Input, and an Alert when the upload fails.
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
    <div className="grid gap-1.5">
      <Label
        htmlFor="market-image-file"
        className="text-sm font-medium text-muted-foreground"
      >
        <HugeIcon icon={Image01Icon} size={15} />
        Cover image (optional)
      </Label>

      {value ? (
        <div className="grid gap-1.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={value}
            alt="Market cover preview"
            draggable={false}
            className="h-20 w-full rounded-lg object-cover"
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 justify-self-start px-2 text-xs"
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

      <ButtonGroup className="w-full">
        <Button
          type="button"
          variant={mode === "upload" ? "default" : "outline"}
          size="sm"
          className="h-8 flex-1 rounded-l-full text-xs"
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
          className="h-8 flex-1 rounded-r-full text-xs"
          disabled={disabled}
          onClick={() => setMode("link")}
        >
          <HugeIcon icon={Link01Icon} size={13} />
          Paste link
        </Button>
      </ButtonGroup>

      {mode === "upload" ? (
        <>
          <Input
            ref={fileRef}
            id="market-image-file"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            className="sr-only"
            disabled={disabled || uploading}
            onChange={(e) => void onFilePicked(e.target.files?.[0])}
          />
          <label
            htmlFor="market-image-file"
            aria-disabled={disabled || uploading}
            className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-input bg-muted/30 px-3 py-2 text-center transition-colors hover:bg-muted/60 aria-disabled:pointer-events-none aria-disabled:opacity-50"
          >
            {uploading ? (
              <Loader2Icon className="size-4 animate-spin text-muted-foreground" />
            ) : (
              <HugeIcon
                icon={Upload01Icon}
                size={15}
                className="shrink-0 text-muted-foreground"
              />
            )}
            <span className="text-xs font-medium">
              {uploading ? "Uploading…" : "Choose an image"}
            </span>
            <span className="truncate text-[11px] text-muted-foreground">
              JPG, PNG, WebP or GIF, under 5 MB
            </span>
          </label>
          {uploadError ? (
            <Alert variant="destructive">
              <AlertTitle>Upload failed</AlertTitle>
              <AlertDescription>{uploadError}</AlertDescription>
            </Alert>
          ) : null}
        </>
      ) : (
        <>
          <div className="flex gap-2">
            <Input
              value={linkInput}
              onChange={(e) => setLinkInput(e.target.value)}
              placeholder="https://…/image.jpg"
              className="placeholder:text-muted-foreground/60"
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
            <Alert className="border-amber-500/40 bg-amber-500/5 text-amber-700 dark:text-amber-400">
              <AlertTitle>That doesn&apos;t look like an image link</AlertTitle>
              <AlertDescription className="text-amber-700/90 dark:text-amber-400/90">
                Use a URL ending in .jpg, .png or .webp. Cloudinary links
                always work.
              </AlertDescription>
            </Alert>
          ) : null}
        </>
      )}
    </div>
  );
}
