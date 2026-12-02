-- Aleppo Search — seed data (EDITABLE SEED).
-- Cities and areas are reference data. The Aleppo neighbourhood names below
-- are well-known Aleppo districts only; review and edit this list freely
-- before first deployment — it is a starting seed, not an official census.
-- Idempotent: safe to re-run.

INSERT INTO cities (name) VALUES
  ('حلب'),
  ('دمشق'),
  ('حمص'),
  ('حماة'),
  ('اللاذقية'),
  ('إدلب'),
  ('دير الزور'),
  ('الرقة'),
  ('الحسكة'),
  ('درعا')
ON CONFLICT (name) DO NOTHING;

-- Aleppo neighbourhoods (well-known districts; editable seed).
INSERT INTO areas (city_id, name)
SELECT c.id, a.name
FROM cities c
JOIN (VALUES
  ('سيف الدولة'),
  ('الشيخ مقصود'),
  ('الأشرفية'),
  ('الجميلية'),
  ('العزيزية'),
  ('السليمانية'),
  ('الفرقان'),
  ('الشهباء'),
  ('الحمدانية'),
  ('صلاح الدين'),
  ('الأنصاري'),
  ('المشهد'),
  ('بستان القصر'),
  ('الكلاسة'),
  ('الجابرية'),
  ('الميدان'),
  ('السريان'),
  ('الموكامبو'),
  ('شارع النيل'),
  ('الزبدية'),
  ('حلب الجديدة'),
  ('جمعية الزهراء'),
  ('الأعظمية'),
  ('الإذاعة'),
  ('الفيض'),
  ('القاطرجي'),
  ('مساكن هنانو'),
  ('الصاخور'),
  ('الشعار'),
  ('قاضي عسكر'),
  ('باب النيرب'),
  ('الجديدة'),
  ('التلل'),
  ('العقبة'),
  ('باب الفرج'),
  ('السبع بحرات'),
  ('الراموسة'),
  ('الشيخ سعيد'),
  ('السكري'),
  ('الفردوس'),
  ('الميسر')
) AS a (name) ON TRUE
WHERE c.name = 'حلب'
ON CONFLICT (city_id, name) DO NOTHING;

-- No default admin user is seeded. Create the first admin by registering
-- normally, then run:
--   UPDATE users SET is_admin = TRUE WHERE email = 'owner@example.com';
-- Replace the email with the real owner address at deployment time.
