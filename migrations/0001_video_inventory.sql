-- Video Inventory Tracking Migration
-- This migration adds video inventory management features

-- Create video_categories table
CREATE TABLE IF NOT EXISTS video_categories (
  id SERIAL PRIMARY KEY,
  user_id VARCHAR NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  color TEXT DEFAULT '#6366f1',
  is_default BOOLEAN DEFAULT false,
  created_at TIMESTAMP DEFAULT NOW()
);

-- Add new columns to videos table for inventory tracking
ALTER TABLE videos ADD COLUMN IF NOT EXISTS processing_stage TEXT DEFAULT 'in_queue';
ALTER TABLE videos ADD COLUMN IF NOT EXISTS company_id TEXT DEFAULT 'patching';
ALTER TABLE videos ADD COLUMN IF NOT EXISTS category_id INTEGER REFERENCES video_categories(id);
ALTER TABLE videos ADD COLUMN IF NOT EXISTS source_url TEXT;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS source_provider TEXT DEFAULT 'local';
ALTER TABLE videos ADD COLUMN IF NOT EXISTS video_hashtags TEXT;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS clips_generated_count INTEGER DEFAULT 0;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS captions_extracted_at TIMESTAMP;
ALTER TABLE videos ADD COLUMN IF NOT EXISTS published_at TIMESTAMP;

-- Create indexes for common queries
CREATE INDEX IF NOT EXISTS idx_videos_processing_stage ON videos(processing_stage);
CREATE INDEX IF NOT EXISTS idx_videos_user_processing_stage ON videos(user_id, processing_stage);
CREATE INDEX IF NOT EXISTS idx_videos_company_id ON videos(company_id);
CREATE INDEX IF NOT EXISTS idx_videos_company_stage ON videos(company_id, processing_stage);
CREATE INDEX IF NOT EXISTS idx_video_categories_user ON video_categories(user_id);

-- Add constraint to ensure processing_stage has valid values
-- (This is enforced by the application, but we document the expected values)
COMMENT ON COLUMN videos.processing_stage IS 'Valid values: in_queue, uploaded, ready_to_publish, published, ready_for_clips';
COMMENT ON COLUMN videos.source_provider IS 'Valid values: local, dropbox, google_drive, onedrive, s3, url';
