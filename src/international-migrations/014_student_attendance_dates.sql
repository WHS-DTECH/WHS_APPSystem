ALTER TABLE international_students
  ADD COLUMN arrival_date date,
  ADD COLUMN leaving_date date,
  ADD CONSTRAINT international_students_attendance_dates_order
    CHECK (arrival_date IS NULL OR leaving_date IS NULL OR arrival_date <= leaving_date);
