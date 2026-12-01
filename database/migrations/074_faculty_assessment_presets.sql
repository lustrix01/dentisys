-- GRD-005 (12.16): Personal faculty assessment presets stored in PostgreSQL. Additive only.
CREATE TABLE IF NOT EXISTS faculty_assessment_presets (
    preset_id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    instructor_user_id INTEGER NOT NULL REFERENCES user_accounts(user_id) ON DELETE CASCADE,
    preset_name VARCHAR(80) NOT NULL CHECK (char_length(btrim(preset_name)) BETWEEN 1 AND 80),
    title_template VARCHAR(255) NULL,
    grading_period VARCHAR(16) NULL CHECK (grading_period IS NULL OR grading_period IN ('Midterm', 'Final')),
    category_component VARCHAR(16) NULL CHECK (category_component IS NULL OR category_component IN ('Lecture', 'Laboratory')),
    category_name VARCHAR(100) NULL CHECK (category_name IS NULL OR char_length(btrim(category_name)) BETWEEN 1 AND 100),
    max_score INTEGER NULL CHECK (max_score IS NULL OR (max_score >= 1 AND max_score <= 9999)),
    transmutation_enabled BOOLEAN NULL,
    instructions TEXT NULL CHECK (instructions IS NULL OR char_length(instructions) <= 2000),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT ck_faculty_assessment_presets_category_pair CHECK ((category_component IS NULL) = (category_name IS NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_faculty_assessment_presets_name
    ON faculty_assessment_presets (instructor_user_id, lower(btrim(preset_name)));

CREATE INDEX IF NOT EXISTS idx_faculty_assessment_presets_owner
    ON faculty_assessment_presets (instructor_user_id, updated_at DESC, preset_id DESC);
