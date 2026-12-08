"use client";

import { useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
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
 * Compact cover-image picker for create-market dialogs. Optional, one
 * image: upload a file (Cloudinary unsigned preset "Betify", cloud
 * q62ygkna) or paste an image link. Reports the chosen URL via
 * onChange; null clears it.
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
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  const linkOk = isProbablyImageUrl(linkInput);

  return (
    <div className="grid gap-1.5">
      <Label className="text-sm font-medium text-foreground">
        <HugeIcon icon={Image01Icon} size={15} />
        Cover image <span className="font-normal text-muted-foreground">(optional)</span>
      </Label>

      {value ? (
        <div className="flex items-center gap-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={value}
            alt="Market cover preview"
            draggable={false}
            className="size-10 shrink-0 rounded-md border object-cover"
          />
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            Image added
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 shrink-0 px-2 text-xs"
            disabled={disabled}
            onClick={() => {
              onChange(null);
              setLinkInput("");
            }}
          >
            <HugeIcon icon={Cancel01Icon} size={13} />
            Remove
          </Button>
        </div>
      ) : mode === "link" ? (
        <div className="flex items-center gap-2">
          <Input
            value={linkInput}
            onChange={(e) => setLinkInput(e.target.value)}
            placeholder="https://…/image.jpg"
            className="h-8 text-xs placeholder:text-muted-foreground/60"
            inputMode="url"
            disabled={disabled}
            maxLength={500}
          />
          <Button
            type="button"
            size="sm"
            className="h-8 shrink-0"
            disabled={disabled || !linkOk}
            onClick={() => {
              const url = normalizeImageUrl(linkInput);
              if (url) onChange(url);
            }}
          >
            Add
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 shrink-0 px-2"
            disabled={disabled}
            onClick={() => setMode("upload")}
          >
            Cancel
          </Button>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <Input
            ref={fileRef}
            id="market-image-file"
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif"
            className="sr-only"
            disabled={disabled || uploading}
            onChange={(e) => void onFilePicked(e.target.files?.[0])}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8"
            disabled={disabled || uploading}
            onClick={() => fileRef.current?.click()}
          >
            {uploading ? (
              <Loader2Icon className="size-3.5 animate-spin" />
            ) : (
              <HugeIcon icon={Upload01Icon} size={14} />
            )}
            {uploading ? "Uploading…" : "Upload"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-muted-foreground"
            disabled={disabled || uploading}
            onClick={() => setMode("link")}
          >
            <HugeIcon icon={Link01Icon} size={14} />
            Paste link
          </Button>
        </div>
      )}

      {uploadError ? (
        <Alert variant="destructive" className="py-2">
          <AlertDescription>{uploadError}</AlertDescription>
        </Alert>
      ) : null}
      {mode === "link" && !value && !linkOk && linkInput.trim() ? (
        <p className="text-xs text-muted-foreground">
          Use a .jpg, .png, .webp, or Cloudinary link.
        </p>
      ) : null}
    </div>
  );
}
