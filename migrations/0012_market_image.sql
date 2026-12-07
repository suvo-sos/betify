-- Market images: an optional cover image per market, shown as the
-- card banner. Stored as a URL only (Cloudinary secure URL or a
-- pasted image link) — never as bytes, D1 is not a file store.
-- NULL means no image: the card falls back to the coin logo.
ALTER TABLE prediction_markets ADD COLUMN image_url TEXT;
