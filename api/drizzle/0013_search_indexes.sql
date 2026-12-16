-- The search box matches words anywhere inside the make, model, trade name, plate and
-- description (ILIKE '%word%'), which no ordinary index can serve: every search read
-- every car. Trigram indexes serve exactly that kind of match.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS cars_make_trgm_idx ON cars USING gin (make gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS cars_model_trgm_idx ON cars USING gin (model gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS cars_kinuy_mishari_trgm_idx ON cars USING gin (kinuy_mishari gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS cars_plate_number_trgm_idx ON cars USING gin (plate_number gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS cars_description_trgm_idx ON cars USING gin (description gin_trgm_ops);
