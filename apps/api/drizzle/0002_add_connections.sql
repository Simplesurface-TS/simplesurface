ALTER TABLE "canvas_states" ADD COLUMN "connections" jsonb DEFAULT '[]'::jsonb NOT NULL;
