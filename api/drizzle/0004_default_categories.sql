-- The body types a listing can be filed under. Administrators can add, rename and
-- remove categories afterwards; this only makes sure a new database is not empty.
INSERT INTO categories (name, slug, description) VALUES
  ('Sedan', 'sedan', ''),
  ('SUV', 'suv', ''),
  ('Truck', 'truck', ''),
  ('Coupe', 'coupe', ''),
  ('Convertible', 'convertible', ''),
  ('Sport', 'sport', ''),
  ('Hatchback', 'hatchback', ''),
  ('Wagon', 'wagon', ''),
  ('Van', 'van', ''),
  ('Motorcycle', 'motorcycle', ''),
  ('Electric', 'electric', ''),
  ('Hybrid', 'hybrid', ''),
  ('Luxury', 'luxury', ''),
  ('Off-road', 'off-road', ''),
  ('Other', 'other', '')
ON CONFLICT (slug) DO NOTHING;
